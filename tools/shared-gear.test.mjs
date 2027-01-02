import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';

const root = './game-assets/Player/';
const paths = ['Helm', 'Armor', 'Pant'].map(slot => root + slot + 'Class01.glb');
const sha = data => createHash('sha256').update(data).digest('hex');
const misses = [undefined, undefined, undefined];

function fixture(count, relative, image) {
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
  const originals = paths.map((_, i) => Buffer.concat([payload[0].subarray(i, i + 1), rows, ...(image ? [image] : [])]));
  const files = Object.fromEntries(paths.map((path, i) =>
    [path.slice(root.length), [originals[i].length, sha(originals[i]), image ? [i, 3, 4] : [i, 3]]]));
  const layout = [1, 1, 1, [rows.length, stride, count]];
  if (relative) layout[3].push(1);
  if (image) {
    layout.push(image.length);
    payload.push(image);
  }
  const head = Buffer.from(JSON.stringify([layout, files]));
  const size = Buffer.alloc(4);
  size.writeUInt32LE(head.length);
  const raw = Buffer.concat([size, head, ...payload]);
  const packed = gzipSync(raw);
  const entry = [sha(packed).slice(0, 32), raw.length, packed.length, [5000, 5000, 5000, 0, 0]];
  return { entry, raw, originals, start: 4 + head.length };
}

async function setup(t, count = 256, search = '?sharedGear=1', relative = false, image) {
  const data = fixture(count, relative, image);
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
test('transferring the first slot immediately cannot detach duplicates or sibling slots', async t => {
  const { data, calls, sharedGear } = await setup(t, 257, '?sharedGear=1', true);
  const move = path => sharedGear(path).then(bytes => structuredClone(bytes, { transfer: [bytes.buffer] }));
  const order = [2, 0, 2, 1, 2, 1];
  const result = await Promise.all(order.map(i => move(paths[i])));
  assert.equal(new Set(result.map(bytes => bytes.buffer)).size, order.length);
  result.forEach((bytes, i) => assert.ok(data.originals[order[i]].equals(bytes)));
  assert.equal(calls.length, 2);
});

test('corrupt row IDs in an unrequested equipment block still reject the pack', async t => {
  const { data, sharedGear } = await setup(t, 257);
  const [layout, files] = JSON.parse(data.raw.subarray(4, data.start));
  for (const i of [0, 1]) {
    const bytes = data.originals[i].subarray(0, 1);
    files[paths[i].slice(root.length)] = [1, sha(bytes), [i]];
  }
  const header = Buffer.from(JSON.stringify([layout, files]));
  const body = data.raw.subarray(data.start);
  body.writeUInt16LE(257, 3);
  data.raw = Buffer.concat([Buffer.alloc(4), header, body]);
  data.raw.writeUInt32LE(header.length);
  const packed = gzipSync(data.raw);
  data.entry.splice(0, 3, sha(packed).slice(0, 32), data.raw.length, packed.length);
  assert.deepEqual(await Promise.all(paths.slice(0, 2).map(sharedGear)), [undefined, undefined]);
});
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

const both = '?sharedGear=1&sharedModels=1';

async function gearWithImage(t, search = both, malformed = false) {
  // A 2x2 lossless WebP with a trailing RIFF chunk for realistic block sizes.
  const icon = Buffer.from('UklGRh4AAABXRUJQVlA4TBEAAAAvAUAAAAdQ7yr0of+BiOh/AAA=', 'base64');
  const extra = Buffer.alloc(4096);
  extra.write('JUNK');
  extra.writeUInt32LE(extra.length - 8, 4);
  extra.write(t.name, 8);
  const image = Buffer.concat([icon, extra]);
  if (!malformed) image.writeUInt32LE(image.length - 8, 4);
  const gear = await setup(t, 256, search, true, image);
  const digests = [];
  const digest = crypto.subtle.digest.bind(crypto.subtle);
  t.mock.method(crypto.subtle, 'digest', (algorithm, bytes) => {
    const pending = digest(algorithm, bytes);
    if (bytes.byteLength === image.length) digests.push(pending);
    return pending;
  });
  return { ...gear, image, digests };
}

test('verified gear supplies a shared NPC texture without an image request', async t => {
  const { image, digests, load, calls, data } = await gearWithImage(t);
  const slots = await load();
  assert.ok(slots.every((bytes, i) => data.originals[i].equals(bytes)));
  assert.equal(calls.length, 2);
  assert.equal(digests.length, 1);
  slots.forEach(bytes => bytes.fill(0));
  await digests[0];
  const { gearImage } = await import('../client/src/common/texturePool.ts');
  const key = sha(image).slice(0, 32);
  const stored = gearImage(key, image.length);
  assert.ok(image.equals(stored));
  assert.equal(stored.buffer.byteLength, image.length);

  const body = Buffer.alloc(64 + image.length);
  body.write('glTF');
  const packed = gzipSync(body), id = sha(packed).slice(0, 32);
  const original = Buffer.from(body);
  image.copy(original, 64);
  const recipe = [sha(original), id, original.length, [[64, image.length, key]]];
  fetch.mock.mockImplementation(async url => {
    if (url === './munew-models/NPC.json') return new Response(JSON.stringify({ 'BloodCastle01.glb': recipe }));
    if (url === './munew-models/' + id + '.bin') return new Response(packed);
    throw Error('unexpected URL');
  });
  const { sharedModel } = await import('../client/src/common/sharedModels.ts?gear');
  assert.ok(original.equals(await sharedModel('./game-assets/NPC/BloodCastle01.glb')));
  assert.deepEqual(fetch.mock.calls.slice(2).map(call => call.arguments[0]),
    ['./munew-models/NPC.json', './munew-models/' + id + '.bin']);
});

for (const reason of ['models disabled', 'broken container', 'failed slot checksum']) {
  test('skip gear texture hashing for ' + reason, async t => {
    const { load, data, digests } = await gearWithImage(t,
      reason === 'models disabled' ? '?sharedGear=1' : both, reason === 'broken container');
    if (reason === 'failed slot checksum') {
      data.raw[data.start]++;
      const packed = gzipSync(data.raw);
      data.entry[0] = sha(packed).slice(0, 32);
      data.entry[2] = packed.length;
      assert.deepEqual(await load(), misses);
    } else {
      assert.ok((await load()).every((bytes, i) => data.originals[i].equals(bytes)));
    }
    assert.equal(digests.length, 0);
  });
}

test('gear image pool enforces size bounds and evicts by bytes above 1 MiB', async () => {
  const { rememberGearImage, gearImage, dropGearImage } = await import('../client/src/common/texturePool.ts?bytes');
  const max = 256 * 1024;
  for (const n of [2047, max + 1]) {
    const data = Buffer.alloc(n);
    await rememberGearImage(data);
    assert.equal(gearImage(sha(data).slice(0, 32), n), undefined);
  }
  const blocks = [0, 1, 2, 3].map(i => Buffer.alloc(max, i));
  const keys = blocks.map(data => sha(data).slice(0, 32));
  for (const data of blocks) await rememberGearImage(data);
  const previous = gearImage(keys[0], max);
  assert.ok(blocks[0].equals(previous));
  // Replacing a key neither doubles its cost nor lets a stale reader evict it.
  await rememberGearImage(Buffer.from(blocks[0]));
  dropGearImage(keys[0], previous);
  for (const [i, key] of keys.entries()) assert.ok(blocks[i].equals(gearImage(key, max)));
  await rememberGearImage(Buffer.alloc(2048));
  assert.equal(gearImage(keys[0], max), undefined);
  assert.ok(blocks[1].equals(gearImage(keys[1], max)));
});

test('gear image pool keeps 64 keys and refreshes only matching reads', async () => {
  const { rememberGearImage, gearImage } = await import('../client/src/common/texturePool.ts?count');
  const keys = [];
  for (let i = 0; i < 64; i++) {
    const data = Buffer.alloc(2048, i);
    await rememberGearImage(data);
    keys.push(sha(data).slice(0, 32));
  }
  assert.ok(gearImage(keys[0], 2048));
  assert.equal(gearImage(keys[1], 2049), undefined);
  await rememberGearImage(Buffer.alloc(2048, 64));
  assert.equal(gearImage(keys[1], 2048), undefined);
  assert.ok(gearImage(keys[0], 2048));
  for (const key of keys.slice(2)) assert.ok(gearImage(key, 2048));
});

test('a damaged isolated armor pack does not invalidate the helm or require a pants entry', async t => {
  const { entry, raw, originals } = fixture(256, false);
  const broken = ['f'.repeat(32), ...entry.slice(1)];
  globalThis.location = { search: '?sharedGear=1' };
  t.after(() => { delete globalThis.location; });
  const calls = [];
  t.mock.method(globalThis, 'fetch', async url => {
    calls.push(url);
    if (url.endsWith('Class.json')) return Response.json({ '01/Helm': entry, '01/Armor': broken });
    return new Response(gzipSync(raw));
  });
  const { sharedGear } = await import('../client/src/common/sharedGear.ts?independent');
  const [helm, armor, pants] = await Promise.all(paths.map(sharedGear));
  assert.ok(originals[0].equals(helm));
  assert.equal(armor, undefined);
  assert.equal(pants, undefined);
  assert.equal(calls.length, 3);
});
