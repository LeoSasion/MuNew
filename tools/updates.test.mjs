import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, dirname } from 'node:path';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';
import { attachUpdates, detachIcons } from '../client/tools/downloadCatalog.ts';
import { BLOCK } from '../client/src/common/assetUpdates.ts';
import { downloadPlan } from '../client/src/common/downloadPlan.ts';
import { expandIcons, warmDownloads } from '../client/src/common/warmDownloads.ts';

const tile = './game-assets/World1/Tile.OZJ';
const other = './Data/Local/Chi/name.bmd';
const icon = './items/1.png';
const index = './assets-index.json';

function fixture(t) {
  const root = mkdtempSync('./update-test-');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const path = url => join(root, url);
  const read = url => readFileSync(path(url));
  function write(url, body) {
    mkdirSync(dirname(path(url)), { recursive: true });
    writeFileSync(path(url), body);
  }
  const stored = new Map(), calls = [];
  const cache = {
    match: async url => stored.has(url) ? new Response(stored.get(url)) : undefined,
    put: async (url, response) => {
      assert.equal(response.status, 200);
      assert.equal(response.headers.has('content-range'), false);
      assert.equal(response.headers.has('content-encoding'), false);
      stored.set(url, Buffer.from(await response.arrayBuffer()));
    },
    delete: async url => stored.delete(url),
  };
  function group(files, kind = 'core') {
    const dirs = files.map(([url, body, gz, id]) => {
      write(url, body);
      if (gz) write(url + '.gz', gz);
      const split = url.lastIndexOf('/') + 1;
      return [url.slice(0, split), [[url.slice(split), body.length, gz?.length ?? 0, id]]];
    });
    const transfer = files.reduce((n, [, body, gz]) => n + (gz ?? body).length, 0);
    const g = { id: kind, kind, dirs, transfer, files: files.length };
    attachUpdates(root, path(index), g);
    if (kind === 'icons') detachIcons(path(index), g);
    return g;
  }
  async function warm(groups, { signal = new AbortController().signal, variants = [], ...prefs } = {}) {
    const catalog = { groups, variants };
    const rules = { gzip: true, ...prefs };
    const estimate = downloadPlan(catalog, groups, rules, () => false, { estimate: true });
    const selected = await expandIcons(groups, index, cache, signal);
    const plan = downloadPlan(catalog, selected, rules, () => false);
    assert.equal(plan.total, estimate.total);
    let done = 0;
    const result = await warmDownloads(plan, cache, signal, 6, n => { done += n; });
    if (!signal.aborted && !result.failed.size) assert.equal(done, plan.total);
    return { ...result, done, plan };
  }
  const net = { response: null };
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    const range = opts.headers?.Range;
    calls.push([url, range]);
    if (!url.startsWith('./items-index-')) assert.equal(opts.cache, 'reload');
    if (net.response) return net.response(url, range, opts);
    const data = read(url);
    if (!range) return new Response(data);
    const [a, b] = range.slice(6).split('-').map(Number);
    return new Response(data.subarray(a, b + 1), { status: 206,
      headers: { 'Content-Range': `bytes ${a}-${b}/${data.length}` } });
  });
  return { group, warm, net, stored, calls, read, write };
}

test('reuses v100 bytes, detects same-size edits, verifies hits and only reads selected groups', async t => {
  const { group, warm, stored, calls } = fixture(t);
  stored.set(tile, Buffer.from('aaaa'));
  stored.set(other, Buffer.from('old!'));
  group([[icon, Buffer.from('unused')]], 'icons');
  const groups = [group([[tile, Buffer.from('aaaa')], [other, Buffer.from('new!')]])];
  const { plan, done } = await warm(groups);
  assert.deepEqual(calls.map(([url]) => url), [...plan.updates.keys(), other]);
  assert.equal(done, 32 + 8);
  assert.equal(stored.get(other).toString(), 'new!');
  await warm(groups);
  assert.equal(calls.length, 2);
  stored.get(tile)[0]++;
  await warm(groups);
  assert.deepEqual(calls.slice(2), [[tile, undefined]]);
  assert.equal(stored.get(tile).toString(), 'aaaa');
});

test('same revision bytes share a list, including detached icons and empty files', async t => {
  const { group, warm, stored, calls } = fixture(t);
  const data = Buffer.alloc(0);
  const groups = [group([[tile, data]]), group([[icon, data]], 'icons')];
  const { plan } = await warm(groups);
  assert.equal(plan.updates.size, 1);
  assert.equal(calls.length, 4);
  assert.ok(stored.has(tile) && stored.has(icon));
  await warm(groups);
  assert.equal(calls.length, 4);
});

test('a later range uses its own digest after a plain file and a gzip sidecar', async t => {
  const { group, warm, stored, calls } = fixture(t);
  const first = Buffer.from('first');
  const old = Buffer.alloc(3 * BLOCK, 3);
  const edited = Buffer.from(old);
  edited[BLOCK + 7]++;
  stored.set(other + '.gz', gzipSync(first));
  stored.set(tile, old);
  const result = await warm([group([[other, first, gzipSync(first)], [tile, edited]])]);
  assert.equal(result.failed.size, 0);
  assert.deepEqual(calls.slice(1), [[tile, `bytes=${BLOCK}-${2 * BLOCK - 1}`]]);
  assert.deepEqual(stored.get(tile), edited);
});

test('only shared jobs allocate alias tables and report all owners of a failed request', async t => {
  const row = id => ({ id, dirs: [['./', [['missing', 15, 7]]]] });
  const groups = [row('one'), row('two'), row('three'), { id: 'ok', dirs: [['./', [['solo', 4]]]] }];
  const make = estimate => downloadPlan({}, groups, { gzip: true }, () => false, { estimate });
  const plan = make(false);
  assert.equal(plan.total, 11);
  assert.deepEqual(plan.costs, make(true).costs);
  assert.ok(!Object.values(plan.jobs.get('./solo')).some(x => x instanceof Set || x instanceof Map));
  const calls = [], progress = [];
  t.mock.method(globalThis, 'fetch', async url => {
    calls.push(url);
    return url === './solo' ? new Response('solo') : new Response(null, { status: 404 });
  });
  const cache = { match: async () => undefined, put: async () => {} };
  const run = await warmDownloads(plan, cache, new AbortController().signal, 3, n => progress.push(n));
  assert.deepEqual(calls.sort(), ['./missing', './missing.gz', './solo']);
  assert.deepEqual(run.incomplete, new Set(['one', 'two', 'three']));
  assert.deepEqual(run.failed, new Set(['./missing.gz']));
  assert.deepEqual(progress, [4]);
});

test('fetches only merged changed ranges, including a short last block, over HTTP', async t => {
  const http = globalThis.fetch;
  const { group, warm, stored, read, calls, net } = fixture(t);
  const old = Buffer.alloc(BLOCK * 10 + 301, 42);
  const next = Buffer.from(old);
  next[BLOCK + 1]++;
  next[2 * BLOCK + 5]++;
  next[next.length - 1]++;
  stored.set(tile, old);
  let bytes = 0;
  const server = createServer((req, res) => {
    const body = read('.' + req.url);
    if (!req.headers.range) { res.end(body); return; }
    const [a, b] = req.headers.range.slice(6).split('-').map(Number);
    res.writeHead(206, { 'Content-Range': `bytes ${a}-${b}/${body.length}` });
    bytes += b - a + 1;
    res.end(body.subarray(a, b + 1));
  });
  server.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  net.response = (url, _, opts) => http(new URL(url, 'http://127.0.0.1:' + server.address().port), opts);
  const groups = [group([[tile, next]])];
  assert.equal((await warm(groups)).failed.size, 0);
  assert.equal(bytes, 2 * BLOCK + 301);
  assert.deepEqual(calls.slice(1), [[tile, `bytes=${BLOCK}-${3 * BLOCK - 1}`],
    [tile, `bytes=${10 * BLOCK}-${next.length - 1}`]]);
  assert.ok(stored.get(tile).equals(next));
  await warm(groups);
  assert.equal(calls.length, 3);
});

test('truncation reuses the old prefix and appending a block needs just the suffix', async t => {
  const { group, warm, stored, calls } = fixture(t);
  const old = Buffer.alloc(6 * BLOCK, 101);
  stored.set(tile, old);
  await warm([group([[tile, old.subarray(0, 4 * BLOCK)]])]);
  assert.equal(stored.get(tile).length, 4 * BLOCK);
  assert.equal(calls.length, 1);
  await warm([group([[tile, old]])]);
  assert.deepEqual(calls.slice(2), [[tile, `bytes=${4 * BLOCK}-${6 * BLOCK - 1}`]]);
  assert.ok(stored.get(tile).equals(old));
});

for (const mode of ['ignored', 'wrong range', 'corrupt', 'encoded', 'http error', 'truncated', 'offline']) {
  test('Range fallback: ' + mode, async t => {
    const { group, warm, stored, calls, net, read } = fixture(t);
    const old = Buffer.alloc(8 * BLOCK, 41);
    const data = Buffer.from(old);
    data[1]++;
    stored.set(tile, old);
    net.response = (url, range) => {
      if (!range || mode === 'ignored') return new Response(read(url));
      if (mode === 'offline') throw Error('network');
      if (mode === 'http error') return new Response(null, { status: 416 });
      const headers = { 'Content-Range': mode === 'wrong range' ? 'bytes 0-1/2' : `bytes 0-${BLOCK-1}/${data.length}` };
      if (mode === 'encoded') headers['Content-Encoding'] = 'gzip';
      const body = (mode === 'corrupt' ? old : data).subarray(0, mode === 'truncated' ? 1 : BLOCK);
      return new Response(body, { status: 206, headers });
    };
    const { failed } = await warm([group([[tile, data]])]);
    assert.equal(failed.size, 0);
    assert.equal(calls.length, mode === 'ignored' ? 2 : 3);
    assert.ok(stored.get(tile).equals(data));
  });
}

test('falls back to one full request when most blocks differ or edits are fragmented', async t => {
  const { group, warm, stored, calls } = fixture(t);
  const old = Buffer.alloc(14 * BLOCK);
  for (const every of [1, 2]) {
    const data = Buffer.from(old);
    for (let i = 0; i < 14; i += every) data[i * BLOCK]++;
    stored.set(tile, old);
    await warm([group([[tile, data]])]);
    assert.deepEqual(calls.splice(0).slice(1), [[tile, undefined]]);
    assert.ok(stored.get(tile).equals(data));
  }
});

test('failed verification never replaces a previous valid file or earns its progress', async t => {
  const { group, warm, stored, write } = fixture(t);
  const old = Buffer.alloc(7 * BLOCK, 8);
  const data = Buffer.from(old);
  data[5]++;
  stored.set(tile, old);
  const groups = [group([[tile, data]])];
  write(tile, old);
  const { failed, incomplete, done } = await warm(groups);
  assert.deepEqual([...failed], [tile]);
  assert.deepEqual([...incomplete], ['core']);
  assert.equal(done, groups[0].updates[1]);
  assert.ok(stored.get(tile).equals(old));
});

test('cancelling after a partial range never commits an incomplete file or starts a retry', async t => {
  const { group, warm, stored, calls, net, read } = fixture(t);
  const old = Buffer.alloc(8 * BLOCK);
  const data = Buffer.from(old);
  data[4]++;
  data[6 * BLOCK]++;
  stored.set(tile, old);
  const c = new AbortController();
  net.response = (url, range) => {
    if (!range) return new Response(read(url));
    c.abort();
    throw Error('cancelled');
  };
  const groups = [group([[tile, data]])];
  const { done } = await warm(groups, { signal: c.signal });
  assert.equal(done, groups[0].updates[1]);
  assert.equal(calls.length, 2);
  assert.ok(stored.get(tile).equals(old));
});

test('bad revision lists stop before payloads, cached damage is repairable', async t => {
  const { group, warm, stored, calls, write, read } = fixture(t);
  const groups = [group([[tile, Buffer.from('test')]])];
  const path = './updates-' + groups[0].updates[0] + '.bin';
  const good = read(path);
  write(path, Buffer.alloc(good.length));
  await assert.rejects(warm(groups), /Corrupt/);
  assert.equal(stored.size, 0);
  write(path, good);
  const slot = index + '?mu-updates=core';
  stored.set(slot, Buffer.alloc(2));
  await warm(groups);
  assert.ok(stored.get(slot).equals(good));
  assert.deepEqual(calls.map(([url]) => url), [path, path, tile]);
  groups[0].dirs[0][1][0][1] = 4 * BLOCK;
  await assert.rejects(warm(groups), /Truncated/);
  groups[0].updates[0] = '../local';
  await assert.rejects(warm(groups), /Invalid/);
});

test('full downloads reject partial responses and mixed-case HTML even with matching bytes', async t => {
  const { group, net, stored, read, warm } = fixture(t);
  const groups = [group([[tile, Buffer.from('data')]])];
  for (const init of [{ status: 206 }, { headers: { 'Content-Type': 'Text/HTML; charset=UTF-8' } }]) {
    stored.clear();
    net.response = url => new Response(read(url), init);
    await assert.rejects(warm(groups), /Missing asset update index/);
    assert.equal(stored.size, 0);
    net.response = url => new Response(read(url), url === tile ? init : {});
    assert.deepEqual([...(await warm(groups)).failed], [tile]);
    assert.equal(stored.has(tile), false);
    net.response = null;
    assert.equal((await warm(groups)).failed.size, 0);
  }
});

test('accepts automatic gzip decoding and removes stale aliases only after success', async t => {
  const { group, warm, stored, calls, write } = fixture(t);
  const old = Buffer.from('old');
  const data = Buffer.from('new');
  const packed = gzipSync(data);
  const gz = other + '.gz';
  stored.set(other, old);
  stored.set(gz, gzipSync(old));
  const groups = [group([[other, data, packed]])];
  write(gz, data);
  await warm(groups);
  assert.ok(!stored.has(other) && stored.get(gz).equals(data));
  await warm(groups);
  assert.equal(calls.length, 2);
  stored.set(gz, gzipSync(old));
  write(gz, gzipSync(old));
  await warm(groups);
  assert.ok(!stored.has(gz) && stored.get(other).equals(data));
  assert.deepEqual(calls.slice(2).map(([url]) => url), [gz, other]);
});

test('a stale uncompressed tile cannot override the updated shared variant', async t => {
  const { group, warm, stored, write } = fixture(t);
  const data = Buffer.from('terrain');
  const key = createHash('sha256').update(data).digest('hex').slice(0, 32);
  const path = './munew-terrain/' + key + '.bin';
  write(path, data);
  stored.set(tile, Buffer.from('old'));
  const groups = [group([[tile, Buffer.from('new'), undefined, 0]])];
  await warm(groups, { terrain: true, variants: [[path, data.length]] });
  assert.ok(!stored.has(tile) && stored.get(path).equals(data));
});

test('successive builds replace one local group index without accumulating stale versions', async t => {
  const { group, warm, stored } = fixture(t);
  for (let i = 0; i < 6; i++) {
    const groups = [group([[tile, Buffer.from([i])]])];
    await warm(groups);
    assert.equal(stored.size, 2);
    assert.equal(stored.get(tile)[0], i);
  }
});

test('a falsy index rejection drains in-flight writes and stops the payload queue', async () => {
  const groups = [0,1,2].map(i => ({id:'g'+i,kind:'map',updates:[String(i).repeat(64),16],
    dirs:[['./', [['payload'+i, 1]]]]}));
  const plan = downloadPlan({}, groups, {}, () => false);
  const seen = [];
  let settled = false, rejected = false;
  const cache = { async match(path) {
    seen.push(path);
    if (path.endsWith('g0')) throw null;
    await new Promise(resolve => setTimeout(resolve, 15));
    settled = true;
    throw undefined;
  }};
  try { await warmDownloads(plan, cache, new AbortController().signal, 2, () => {}); }
  catch { rejected = true; }
  assert.ok(rejected && settled);
  assert.equal(seen.length, 2);
});

test('deferred cleanup probes only present cache variants, including encoded names', async t => {
  const {group, read} = fixture(t);
  const plain = './game-assets/Item/old sword.glb';
  const gz = './game-assets/Item/mask.glb';
  const groups = [group([[plain, Buffer.from('a')],[gz,Buffer.from('b'),gzipSync('b')]])];
  const plan = downloadPlan({},groups,{},()=>false,{includeCore:()=>false});
  const baseURI = 'http://localhost/sub/';
  globalThis.document = {baseURI};
  t.after(()=>{delete globalThis.document;});
  const seen = [], deleted = [];
  const keys = [plain,gz+'.gz','./others'];
  const cache = {
    keys: async()=>keys.map(k=>new URL(k,baseURI)).map(u=>({url:u.href})),
    match: async p=>{
      if (p.includes('?mu-updates')) return new Response(read([...plan.updates.keys()][0]));
      seen.push(p);
      if (keys.includes(p)) return new Response('stale');
    },
    delete: async p=>deleted.push(p)
  };
  await warmDownloads(plan,cache,new AbortController().signal,3,()=>{});
  assert.deepEqual(seen.sort(),[plain,gz+'.gz'].sort());
  assert.deepEqual(deleted.sort(),seen);
});
