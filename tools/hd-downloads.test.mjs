import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { downloadPlan } from '../client/src/common/downloadPlan.ts';
import { warmDownloads } from '../client/src/common/warmDownloads.ts';
import { hdPlan, hdUrls, loadHDUrls, warmHD } from '../client/src/common/hdDownloads.ts';

const base = './packs/upscaled-512/';
const sha = data => createHash('sha256').update(data).digest('hex');
const files = ['a.webp', 'items/B 2.webp', 'C.webp', 'd.webp'];
const textures = { helm: files[0], armor: files[1], boot: files[2], glove: files[3] };
const full = files.map(name => base + name);
const grey = Buffer.alloc(8192, 0x55);
const red = Buffer.alloc(8192, 0x88);

function fixture(t, keep = []) {
  const root = mkdtempSync('./hd-download-');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  function write(path, data) {
    const target = join(root, path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, data);
  }
  const script = join(root, 'tools/trimDist.mjs');
  mkdirSync(dirname(script));
  copyFileSync(new URL('../client/tools/trimDist.mjs', import.meta.url), script);
  const info = { id: 'upscaled-512', name: 'Upscaled 512', textures: 4, bytes: 4 * grey.length };
  write('.git/munew.json', JSON.stringify({ isolate_assets: true, keep_hd_files: keep.map(x => base.slice(2) + x) }));
  write('dist/index.html', 'test');
  write('dist/packs/index.json', JSON.stringify({ packs: [info] }));
  write('dist/' + base + 'pack.json', JSON.stringify({ id: info.id, name: info.name, textures }));
  const set = (name, data) => write('dist/' + base + name, data);
  for (const name of files) set(name, grey);
  const read = url => readFileSync(join(root, 'dist', url));
  function build() {
    execFileSync(process.execPath, [script], {
      stdio: 'pipe',
      env: { ...process.env, MU_FULL_DIST: '', MU_SPLIT_PACKS: '', MU_PRUNE_PACKS: '' },
    });
    const pack = JSON.parse(read(base + 'pack.json'));
    const index = JSON.parse(read('packs/index.json')).packs[0];
    const table = pack.muHD ? read(base + 'mu-hd-' + pack.muHD[1] + '.bin') : undefined;
    if (table) assert.deepEqual(pack.muHD, [2, sha(table), table.length]);
    const urls = hdUrls(base, { textures: pack.textures, muHD: table && JSON.parse(table) });
    return { pack, index, urls, plan: hdPlan(urls) };
  }
  return { set, read, build };
}

function storage() {
  const entries = new Map();
  const puts = [];
  const cache = {
    async match(url) {
      const hit = entries.get(url);
      if (hit) return new Response(hit.data, { headers: hit.headers });
    },
    async put(url, response) {
      puts.push(url);
      entries.set(url, { data: Buffer.from(await response.arrayBuffer()), headers: response.headers });
    },
  };
  return { cache, entries, puts };
}

function persistent(t) {
  const state = storage();
  const original = Object.getOwnPropertyDescriptor(globalThis, 'caches');
  const lookup = { match: (url, options) =>
    options.cacheName === 'mu-assets-v1' ? state.cache.match(url) : undefined };
  Object.defineProperty(globalThis, 'caches', { value: lookup, configurable: true });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'caches', original);
    else delete globalThis.caches;
  });
  return { ...state, lookup };
}

const jobsFor = extras => downloadPlan({ groups: [] }, [], {}, () => false, { extras });

test('one verified index per tier survives an unavailable server and repairs only changed images', async t => {
  const { build, read, set } = fixture(t);
  const { cache, entries, puts } = persistent(t);
  const high = base.replace('512', '1024');
  const calls = [];
  let missing = false;
  t.mock.method(globalThis, 'fetch', async url => {
    calls.push(url);
    if (missing) return new Response(null, { status: 404 });
    return new Response(read(url.replace(high, base)));
  });
  const signal = new AbortController().signal;
  async function run(tier, pack) {
    const urls = await loadHDUrls(tier, pack, signal);
    const plan = jobsFor(urls);
    for (const [url, job] of plan.jobs) {
      assert.equal(job, hdPlan(urls).groups.get(url));
      assert.ok(!('originals' in job || 'groups' in job || 'catalogs' in job));
    }
    let progress = 0;
    const result = await warmDownloads(plan, cache, signal, 3, n => { progress += n; });
    assert.equal(result.failed.size, 0);
    assert.equal(progress, plan.total);
  }
  const first = build().pack;
  await run(base, first);
  await run(high, first);
  assert.equal(entries.size, 10);
  assert.equal(calls.length, 4);
  calls.length = puts.length = 0;
  missing = true;
  await run(base, first);
  await run(high, first);
  assert.deepEqual(calls, []);
  assert.deepEqual(puts, []);

  // Even exact cached bytes must agree with the current manifest's names.
  const renamed = { ...first, textures: { ...textures, helm: 'new.webp' } };
  assert.equal(hdPlan(await loadHDUrls(base, renamed, signal)), undefined);
  set(files[0], red);
  const next = build().pack;
  assert.deepEqual(await loadHDUrls(base, next, signal), full);
  assert.equal(calls.length, 1);
  assert.deepEqual(puts, []);
  missing = false;
  await run(base, next);
  assert.equal(calls.length, 3);
  assert.equal(calls[2], full[0]);
  assert.equal(entries.size, 10);
  assert.deepEqual(entries.get(full[0]).data, red);
  calls.length = puts.length = 0;
  await run(high, first);
  assert.deepEqual(calls, []);
  assert.deepEqual(puts, []);
});

test('bad local index bytes are repaired and metadata storage failures leave verified jobs usable', async t => {
  const { build, read } = fixture(t);
  const { cache, entries, lookup, puts } = persistent(t);
  const { pack } = build();
  const signal = new AbortController().signal;
  const fetch = t.mock.method(globalThis, 'fetch', async url => new Response(read(url)));
  const plan = async () => jobsFor(await loadHDUrls(base, pack, signal));
  const first = await plan();
  const { slot } = first.hdIndex;
  assert.equal(entries.size, 0); // loading URLs must be read-only
  await warmDownloads(first, cache, signal, 2, () => {});
  entries.get(slot).data[0] ^= 1;
  puts.length = 0;
  await warmDownloads(await plan(), cache, signal, 2, () => {});
  assert.deepEqual(puts, [slot]);
  assert.equal(fetch.mock.callCount(), 3);
  assert.equal((await plan()).hdIndex, undefined);
  lookup.match = async () => { throw Error('unavailable'); };
  const save = cache.put;
  cache.put = async (key, response) => {
    if (key === slot) throw Error('quota');
    await save(key, response);
  };
  entries.clear();
  const result = await warmDownloads(await plan(), cache, signal, 2, () => {});
  assert.equal(result.failed.size, 0);
  assert.equal(entries.size, full.length);
  assert.ok(!entries.has(slot));
  assert.equal(fetch.mock.callCount(), 5);
});

test('abandoned lookups cannot write and clearing drains an outstanding index save', async t => {
  const { build, read } = fixture(t);
  const { cache, lookup, entries, puts } = persistent(t);
  const { pack } = build();
  const fetch = t.mock.method(globalThis, 'fetch', async url => new Response(read(url)));
  const a = new AbortController();
  const lookupDone = Promise.withResolvers();
  lookup.match = () => lookupDone.promise;
  const pending = loadHDUrls(base, pack, a.signal);
  a.abort();
  lookupDone.resolve();
  assert.deepEqual(await pending, full);
  assert.equal(fetch.mock.callCount(), 0);
  const b = new AbortController();
  const plan = jobsFor(await loadHDUrls(base, pack, b.signal));
  const writing = Promise.withResolvers(), finish = Promise.withResolvers();
  const save = cache.put;
  cache.put = async (url, response) => {
    writing.resolve();
    await finish.promise;
    await save(url, response);
  };
  const active = warmDownloads(plan, cache, b.signal, 2, () => assert.fail('unexpected progress'));
  await writing.promise;
  b.abort();
  const clearing = active.then(() => entries.clear());
  finish.resolve();
  await clearing;
  assert.deepEqual(puts, [plan.hdIndex.slot]);
  assert.equal(entries.size, 0);
  assert.equal(fetch.mock.callCount(), 1);
});

test('HD planning preserves every URL, independent exceptions, and restores split aliases', async t => {
  const { set, read, build } = fixture(t, [files[3]]);
  const first = build();
  assert.deepEqual(first.pack.textures, textures);
  assert.deepEqual(build().pack, first.pack);
  assert.equal(first.index.bytes, 4 * grey.length);
  assert.equal(first.index.muTransfer, 2 * grey.length);
  assert.equal(first.plan.bytes, first.index.muTransfer);
  assert.equal(first.urls.length, 2);
  assert.deepEqual(first.plan.groups.get(full[3]).urls, [full[3]]);
  const { cache, entries, puts } = storage();
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    assert.equal(opts.cache, 'reload');
    calls.push(url);
    return new Response(read(url));
  });
  async function warm(plan) {
    for (const group of plan.groups.values())
      assert.equal(await warmHD(group, cache, new AbortController().signal), true);
    for (const url of full) {
      assert.deepEqual(entries.get(url).data, read(url));
      assert.equal(entries.get(url).headers.get('X-Mu-HD'), sha(read(url)));
    }
  }
  await warm(first.plan);
  assert.equal(calls.length, 2);
  assert.equal(puts.length, 4);
  await warm(first.plan);
  assert.equal(calls.length, 2);
  assert.equal(puts.length, 4);
  set(files[0], red);
  const next = build();
  assert.equal(next.index.muTransfer, 3 * grey.length);
  assert.deepEqual(next.pack.textures, textures);
  assert.throws(() => read(base + 'mu-hd-' + first.pack.muHD[1] + '.bin'), { code: 'ENOENT' });
  await warm(next.plan);
  assert.deepEqual(calls.slice(2), [full[0]]);
  assert.deepEqual(puts.slice(4), [full[0]]);
  assert.deepEqual(entries.get(full[0]).data, red);
  assert.deepEqual(entries.get(full[1]).data, grey);
  // Rebuild below the gate. Both manifests must retire previous hints.
  set(files[1], Buffer.alloc(grey.length, 1));
  const plain = build();
  assert.equal(plain.pack.muHD, undefined);
  assert.equal(plain.index.muTransfer, undefined);
  assert.equal(plain.plan, undefined);
  assert.deepEqual(plain.urls, full);
  assert.throws(() => read(base + 'mu-hd-' + next.pack.muHD[1] + '.bin'), { code: 'ENOENT' });
});

test('include manifest overhead in the 10% gate and leave unprofitable packs intact', t => {
  const { set, build } = fixture(t);
  for (const file of files) set(file, 'tiny');
  const { plan, index, pack } = build();
  assert.equal(plan, undefined);
  assert.equal(index.bytes, 16);
  assert.equal(index.muTransfer, undefined);
  assert.deepEqual(pack.textures, textures);
});

test('external, incomplete, oversized and foreign metadata falls back to declared files only', () => {
  const row = [sha(grey), grey.length, ...files];
  for (const muHD of [null, [2, [row]], [1, []], [1, [row.slice(0, -1)]],
    [1, [[row[0], 2 ** 25, ...files]]], [1, [[row[0], 1, ...files.slice(1), '../secret.webp']]],
    [1, [[row[0], 1, ...files.slice(1), files[3]]]], [1, [['bad', 5, ...files]]]]) {
    const urls = hdUrls(base, { textures, muHD });
    assert.equal(hdPlan(urls), undefined);
    assert.deepEqual(urls, full);
  }
  assert.equal(hdPlan(hdUrls('https://cdn.example/pack/', { textures, muHD: [1, [row]] })), undefined);
});

const group = { urls: full.slice(0, 2), hash: sha(grey), bytes: grey.length };
test('a verified legacy secondary hit repairs a stale primary without any network', async t => {
  const { cache, entries, puts } = storage();
  entries.set(full[0], { data: red, headers: { 'X-Mu-HD': group.hash } });
  entries.set(full[1], { data: grey });
  const fetch = t.mock.method(globalThis, 'fetch', async () => { throw Error('offline'); });
  assert.equal(await warmHD(group, cache, new AbortController().signal), true);
  assert.equal(fetch.mock.callCount(), 0);
  assert.deepEqual(puts, group.urls);
  for (const url of group.urls) {
    assert.deepEqual(entries.get(url).data, grey);
    assert.equal(entries.get(url).headers.get('X-Mu-HD'), group.hash);
  }
});

test('failed and corrupt responses only retry declared siblings, never propagate bad bytes', async t => {
  const { cache, entries } = storage();
  const fetch = t.mock.method(globalThis, 'fetch', async url =>
    new Response(url === full[1] ? grey : red));
  const signal = new AbortController().signal;
  assert.ok(await warmHD(group, cache, signal));
  assert.deepEqual(fetch.mock.calls.map(call => call.arguments[0]), group.urls);
  for (const url of group.urls) assert.deepEqual(entries.get(url).data, grey);
  entries.clear();
  fetch.mock.mockImplementation(async url => url === full[1] ? new Response(grey.subarray(1)) :
    new Response(grey, { headers: { 'Content-Type': 'text/html' } }));
  assert.equal(await warmHD(group, cache, signal), false);
  assert.equal(entries.size, 0);
});

test('cache write errors or cancellation never grant success to a partially stored group', async t => {
  t.mock.method(globalThis, 'fetch', async () => new Response(grey));
  for (const abort of [false, true]) {
    const { cache, puts } = storage();
    const controller = new AbortController();
    const save = cache.put;
    cache.put = async (url, response) => {
      if (!abort && url === full[0]) throw Error('quota');
      await save(url, response);
      if (abort) controller.abort();
    };
    assert.equal(await warmHD(group, cache, controller.signal), false);
    assert.deepEqual(puts, [full[abort ? 0 : 1]]);
  }
});

test('picker progress counts each transfer once and legacy fallback refreshes earlier aliases', async t => {
  const { cache, entries } = storage();
  const { set, read, build } = fixture(t);
  const calls = [];
  const fetch = t.mock.method(globalThis, 'fetch', async (url, opts) => {
    if (url.endsWith('.webp')) calls.push([url, opts.cache]);
    return new Response(read(url), { headers: { 'content-type': 'image/webp' } });
  });
  async function run() {
    const { index, pack } = build();
    const urls = await loadHDUrls(base, pack, new AbortController().signal);
    const plan = downloadPlan({ groups: [] }, [], {}, () => false, { extras: urls, extraBytes: index.bytes });
    assert.equal(plan.total, index.muTransfer ?? index.bytes);
    let bytes = 0;
    const { failed } = await warmDownloads(plan, cache, new AbortController().signal, 4, n => { bytes += n; });
    assert.equal(bytes, plan.total);
    assert.equal(failed.size, 0);
    for (const url of full) assert.deepEqual(entries.get(url).data, read(url));
  }
  await run();
  await run();
  assert.equal(calls.length, 1);
  for (const [i, name] of files.entries()) set(name, Buffer.alloc(grey.length, i));
  await run();
  assert.deepEqual(calls.slice(1), full.map(url => [url, 'reload']));
  await run();
  assert.equal(fetch.mock.callCount(), 7); // five WebPs and two optional map reads
});

test('only explicit local downloads fetch a supported, bounded copy map', async t => {
  const { read, build } = fixture(t);
  const { pack } = build();
  const map = base + 'mu-hd-' + pack.muHD[1] + '.bin';
  const fetch = t.mock.method(globalThis, 'fetch', async url => {
    assert.equal(url, map);
    return new Response(read(url));
  });
  const controller = new AbortController();
  assert.deepEqual(hdUrls(base, pack), full);
  for (const hint of [undefined, [2, 'bad', 10], [2, sha(grey), 0], [2, sha(grey), 2 ** 21 + 1],
    [2, sha(grey), 1.5], [3, sha(grey), 10], [2, sha(grey), 1, 'extra']]) {
    assert.deepEqual(await loadHDUrls(base, { textures, muHD: hint }, controller.signal), full);
  }
  const remote = 'https://cdn.example/packs/upscaled-512/';
  assert.deepEqual(await loadHDUrls(remote, pack, controller.signal), files.map(name => remote + name));
  assert.equal(fetch.mock.callCount(), 0);
  const selected = await loadHDUrls(base, pack, controller.signal);
  assert.equal(hdPlan(selected).bytes, grey.length);
  assert.equal(fetch.mock.callCount(), 1);
  controller.abort();
  assert.deepEqual(await loadHDUrls(base, pack, controller.signal), full);
  assert.equal(fetch.mock.callCount(), 1);
});

test('corrupt, incomplete, offline and invalid detached maps keep the original path list', async t => {
  const { read, build } = fixture(t);
  const { pack } = build();
  const data = read(base + 'mu-hd-' + pack.muHD[1] + '.bin');
  const fetch = t.mock.method(globalThis, 'fetch');
  async function check(manifest) {
    const urls = await loadHDUrls(base, manifest, new AbortController().signal);
    assert.deepEqual(urls, full);
    assert.equal(hdPlan(urls), undefined);
  }
  for (const response of [new Response(null, { status: 404 }), new Response(data.subarray(1)),
    new Response(Buffer.concat([data, grey])), new Response(Buffer.alloc(data.length)),
    new Response(data, { status: 206 }), new Response(data, { headers: { 'content-type': 'Text/HTML' } })]) {
    fetch.mock.mockImplementation(async () => response);
    await check(pack);
  }
  fetch.mock.mockImplementation(async () => { throw Error('offline'); });
  await check(pack);
  for (const text of ['{', '[]', JSON.stringify([1, [[sha(grey), 8192, ...files.slice(1), 'other.webp']]])]) {
    fetch.mock.mockImplementation(async () => new Response(text));
    await check({ textures, muHD: [2, sha(text), text.length] });
  }
});

test('a conflicting file cannot be overwritten or retired with the generated HD hint', t => {
  const { set, read, build } = fixture(t);
  const { pack } = build();
  const file = 'mu-hd-' + pack.muHD[1] + '.bin';
  set(file, 'custom file');
  assert.throws(build, /Conflicting HD transfer index/);
  assert.equal(read(base + file).toString(), 'custom file');
  set(files[0], red);
  const next = build();
  assert.notEqual(next.pack.muHD[1], pack.muHD[1]);
  assert.equal(read(base + file).toString(), 'custom file');
});
