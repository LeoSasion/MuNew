import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';

const root = './game-assets/Player/';
const paths = ['Helm', 'Armor', 'Pant'].map(slot => root + slot + 'Class01.glb');
const sha = data => createHash('sha256').update(data).digest('hex');
const misses = [undefined, undefined, undefined];

function fixture(count, relative) {
  // Include repeated rows, a shared section and a different prefix per slot.
  const stride = 32, unique = Buffer.alloc(count * stride);
  for (let i = 0; i < unique.length; i++) unique[i] = (i * 3 + (i >> 5)) % 251;
  for (let i = 0; i < count; i++) unique.writeUInt16LE(i, i * stride);
  const rows = Buffer.concat([unique, unique]);
  const width = count > (relative ? 255 : 256) ? 2 : 1;
  const indices = Buffer.alloc(count * 2 * width);
  for (let id = 0; id < count * 2; id++) {
    if (!relative) indices.writeUIntLE(id % count, id * width, width);
    else if (id >= count) {
      const distance = count * 2 - id;
      indices[id] = distance & 255;
      if (width === 2) indices[id + count * 2] = distance >> 8;
    }
  }
  const payload = [Buffer.from('abc'), indices];
  const tail = relative ? 23 : 24;
  for (const [a, b] of [[0, 12], [12, 16], [16, tail], [tail, 32]]) {
    for (let i = 0; i < count; i++) payload.push(unique.subarray(i * stride + a, i * stride + b));
  }
  const originals = paths.map((_, i) => Buffer.concat([payload[0].subarray(i, i + 1), rows]));
  const files = Object.fromEntries(paths.map((path, i) =>
    [path.slice(root.length), [originals[i].length, sha(originals[i]), [i, 3]]]));
  const layout = [1, 1, 1, [rows.length, stride, count]];
  if (relative) layout[3].push(1);
  const head = Buffer.from(JSON.stringify([layout, files]));
  const size = Buffer.alloc(4);
  size.writeUInt32LE(head.length);
  const raw = Buffer.concat([size, head, ...payload]);
  const packed = gzipSync(raw);
  const entry = [sha(packed).slice(0, 32), raw.length, packed.length, [5000, 5000, 5000, 0, 0]];
  return { entry, raw, originals, start: 4 + head.length };
}

async function setup(t, count = 256, search = '?sharedGear=1', relative = false) {
  const data = fixture(count, relative);
  const calls = [];
  globalThis.location = { search };
  t.after(() => { delete globalThis.location; });
  t.mock.method(globalThis, 'fetch', async url => {
    calls.push(url);
    if (url === './munew-gear/Class.json') return new Response(JSON.stringify({ '01': data.entry }));
    if (url === './munew-gear/' + data.entry[0] + '.bin') return new Response(gzipSync(data.raw));
    throw Error('unexpected URL');
  });
  const { sharedGear } = await import('../client/src/common/sharedGear.ts?' + encodeURIComponent(t.name));
  return { data, calls, sharedGear, load: () => Promise.all(paths.map(sharedGear)) };
}

for (const [n, relative] of [[256, false], [257, false], [255, true], [256, true], [257, true]]) {
  test('restores private GLBs with ' + n + (relative ? ' relative' : ' legacy') + ' rows', async t => {
    const { data, calls, sharedGear } = await setup(t, n, '?sharedGear=1', relative);
    const results = await Promise.all([...paths, paths[0]].map(sharedGear));
    for (let i = 0; i < 3; i++) assert.ok(data.originals[i].equals(results[i]));
    results[0].fill(0);
    assert.ok(data.originals[0].equals(results[3]));
    assert.equal(calls.length, 2);
  });
}
for (const search of ['', '?sharedGear=1&nogz']) {
  test('no network when disabled ' + search, async t => {
    const { calls, load } = await setup(t, 256, search);
    assert.deepEqual(await load(), misses);
    assert.deepEqual(calls, []);
  });
}
test('single swaps, unrelated sets and alternate paths never load an index', async t => {
  const { calls, sharedGear } = await setup(t);
  const others = [paths[0], paths[0], paths[1].replace('01', '02'), paths[2].replace('./', '/'),
    paths[2].replace('Class', 'Male'), root + 'player.glb', paths[2] + '?x', root + '../ArmorClass01.glb'];
  assert.ok((await Promise.all(others.map(sharedGear))).every(x => !x));
  assert.equal(await sharedGear(paths[1]), undefined);
  assert.deepEqual(calls, []);
});
test('do not load an expensive pack for a partial set', async t => {
  const { calls, data, sharedGear } = await setup(t);
  data.entry[2] = 12000;
  assert.deepEqual(await Promise.all(paths.slice(0, 2).map(sharedGear)), misses.slice(0, 2));
  assert.deepEqual(calls, ['./munew-gear/Class.json']);
});
test('preserve predownloaded gzip and plain hits', async t => {
  const { calls, load } = await setup(t);
  const nav = globalThis.navigator;
  Object.defineProperty(nav, 'serviceWorker', { configurable: true, value: { controller: {} } });
  globalThis.caches = { match: async (path, opts) => opts.cacheName === 'mu-assets-v1' &&
      [paths[0] + '.gz', paths[1]].includes(path) };
  t.after(() => { delete nav.serviceWorker; delete globalThis.caches; });
  assert.deepEqual(await load(), misses);
  assert.deepEqual(calls, []);
});
for (const [label, corrupt, relative] of [
  ['unsafe key', d => { d.entry[0] = '../other'; }],
  ['mismatched pack digest', d => { d.entry[0] = 'e'.repeat(32); }],
  ['oversized output', d => { d.entry[1] = 1024 * 1024 + 1; }],
  ['invalid slot cost', d => { d.entry[3][0] = -1; }],
  ['truncated payload', d => { d.entry[1]++; }],
  ['extra data', d => { d.entry[1]--; }],
  ['invalid header', d => { d.raw.writeUInt32LE(0xffffffff); }],
  ['bad row index', d => { d.raw.writeUInt16LE(257, d.start + 3); }],
  ['distance before first row', d => { d.raw[d.start + 3] = 1; }, true],
  ['extra dictionary row', d => {
    d.raw[d.start + 3 + 257] = d.raw[d.start + 3 + 3 * 257] = 0;
  }, true],
  ['unknown row encoding', d => { d.raw.write(',257,2]', d.raw.indexOf(',257,1]')); }, true],
  ['wrong checksum', d => { d.raw[d.start]++; }],
]) {
  test('rejects ' + label + ' and falls back', async t => {
    const { data, load } = await setup(t, 257, '?sharedGear=1', relative);
    const previous = sha(data.raw);
    corrupt(data);
    // Reseal structurally corrupt input to exercise validation after the pack digest.
    if (sha(data.raw) !== previous) {
      const packed = gzipSync(data.raw);
      data.entry[0] = sha(packed).slice(0, 32);
      data.entry[2] = packed.length;
    }
    assert.deepEqual(await load(), misses);
  });
}
test('retry after a failed catalog or pack', async t => {
  const { data, load } = await setup(t);
  fetch.mock.mockImplementationOnce(async () => new Response('missing', { status: 404 }));
  assert.deepEqual(await load(), misses);
  fetch.mock.mockImplementationOnce(async () => new Response(JSON.stringify({ '01': data.entry })));
  fetch.mock.mockImplementationOnce(async () => new Response('broken'));
  assert.deepEqual(await load(), misses);
  const next = await load();
  assert.ok(next.every((bytes, i) => data.originals[i].equals(bytes)));
});

test('refuses oversized catalogs before parsing', async t => {
  const { data, load } = await setup(t);
  const huge = ' '.repeat(65536) + JSON.stringify({ '01': data.entry });
  fetch.mock.mockImplementationOnce(async () => new Response(huge));
  assert.deepEqual(await load(), misses);
  assert.equal(fetch.mock.calls.length, 1);
});

test('a predownloaded set serves each single swap entirely from CacheStorage', async t => {
  const { calls, data, sharedGear } = await setup(t, 256, '?sharedGear=1', true);
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { controller: {} } });
  globalThis.caches = { match: async (url, options) => {
    assert.equal(options.cacheName, 'mu-assets-v1');
    if (url === './munew-gear/Class.json') return new Response(JSON.stringify({ '01': data.entry }));
    if (url === './munew-gear/' + data.entry[0] + '.bin') return new Response(gzipSync(data.raw));
  } };
  t.after(() => { delete navigator.serviceWorker; delete globalThis.caches; });
  for (const [i, path] of paths.entries()) assert.ok(data.originals[i].equals(await sharedGear(path)));
  assert.deepEqual(calls, []);
});
