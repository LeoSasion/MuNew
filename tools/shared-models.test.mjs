// Node 22.18+ can exercise the real TypeScript decoder without a build.
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { restoreModel, valid } from '../client/src/common/modelRecipe.ts';
import { localCatalog } from '../client/src/common/modelReuse.ts';
import { decodeSized, readBounded } from '../client/src/common/sharedCache.ts';

test('small catalog buffers follow received bytes while declared chunks require the exact size', async () => {
  const ceiling = 1024 * 1024;
  const small = await readBounded(new Response('{}', { headers: { 'Content-Length': String(ceiling) } }), ceiling);
  assert.equal(small.buffer.byteLength, 2);
  const split = () => new Response(new ReadableStream({ start(controller) {
    for (const n of [1, 5, 1, 11]) controller.enqueue(new Uint8Array(n).fill(n));
    controller.close();
  } }), { headers: { 'Content-Length': '1' } });
  const result = await readBounded(split(), ceiling);
  assert.equal(result.length, 18);
  assert.ok(result.buffer.byteLength <= 36);
  assert.deepEqual(result, await decodeSized(split(), 18, false));
  await assert.rejects(readBounded(split(), 17), /Oversized/);
  await assert.rejects(decodeSized(split(), 19, false), /Truncated/);
});

test('local catalogs verify original bytes, preserve UTF-8 names and reject non-object contents', async () => {
  const record = { '角色.glb': 'x'.repeat(400) };
  for (const obj of [record, ['bad']]) {
    const raw = Buffer.from(JSON.stringify(obj));
    for (const payload of [raw, Buffer.from(JSON.stringify({ size: raw.length, gzip: gzipSync(raw).toString('base64') }))]) {
      const match = async () => new Response(payload);
      const hash = createHash('sha256').update(payload).digest('hex');
      assert.deepEqual(await localCatalog(match, 'slot', hash), obj === record ? obj : undefined);
      assert.equal(await localCatalog(match, 'slot', '0'.repeat(64)), undefined);
    }
  }
});

const root = './munew-models/';
const path = './game-assets/Object1/tree.glb';
const body = 'a'.repeat(32), key = 'b'.repeat(32);
const image = Uint8Array.of(1, 2, 3, 4);
const raw = new Uint8Array(40);
raw.set(image, 30);
const sha = createHash('sha256').update(raw).digest('hex');
const recipe = [sha, body, raw.length, [[30, image.length, key]]];

test('builder and client share strict recipe validation and immutable reconstruction', () => {
  for (const invalid of [null, {}, [], [...recipe, null], [sha, body, 40, [null]],
    [sha, body, 40, [[30, 4, key, 0]]], [sha, body, 40, [[30, 11, key]]]])
    assert.equal(valid(invalid), false);
  assert.equal(valid(recipe), true);
  const source = Buffer.alloc(raw.length);
  const tile = Buffer.from(image);
  assert.equal(restoreModel(recipe, source.subarray(1), [tile]), undefined);
  assert.equal(restoreModel(recipe, source, [tile.subarray(1)]), undefined);
  const file = restoreModel(recipe, source, [tile]);
  assert.deepEqual(file, raw);
  file.fill(255);
  assert.deepEqual(source, Buffer.alloc(raw.length));
  assert.deepEqual(tile, Buffer.from(image));
});

async function setup(t, overrides = {}, search = '?sharedModels=1') {
  const seen = [];
  const files = {
    'Object1.json': JSON.stringify({ 'tree.glb': recipe, 'leaf.glb': recipe }),
    'Object2.json': JSON.stringify({ 'tree.glb': recipe }),
    [body + '.bin']: gzipSync(new Uint8Array(raw.length)),
    [key + '.img']: image,
    ...overrides,
  };
  t.mock.method(globalThis, 'fetch', async path => {
    assert.ok(path.startsWith(root));
    const name = path.slice(root.length);
    seen.push(name);
    const data = files[name];
    if (data === undefined) return new Response(null, { status: 404 });
    if (typeof data === 'function') return data();
    return new Response(data);
  });
  globalThis.location = { search };
  t.after(() => { delete globalThis.location; });
  const module = await import('../client/src/common/sharedModels.ts?' + encodeURIComponent(t.name));
  return { ...module, seen };
}

test('shares catalog and image reads, reconstructs bytes and reuses across maps', async t => {
  const { warmModelCatalog, sharedModel, seen } = await setup(t);
  warmModelCatalog(1);
  const files = await Promise.all([sharedModel(path), sharedModel(path.replace('tree', 'leaf'))]);
  assert.deepEqual(files, [raw, raw]);
  assert.notEqual(files[0], files[1]);
  assert.deepEqual(await sharedModel(path.replace('Object1', 'Object2')), raw);
  assert.equal(seen.filter(x => x === 'Object1.json').length, 1);
  assert.equal(seen.filter(x => x.endsWith('.bin')).length, 1);
  assert.equal(seen.filter(x => x.endsWith('.img')).length, 1);
});

const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const mb = 1024 * 1024;

test('standalone bodies serve different textures on two maps and survive transfers', async t => {
  const base = Uint8Array.from({ length: 60 }, (_, i) => i);
  base.fill(0, 31, 35);
  base.fill(0, 48, 52);
  const otherKey = 'c'.repeat(32), otherImage = image.slice().reverse();
  const glb = tile => {
    const out = base.slice();
    out.set(tile, 31);
    out.set(tile, 48);
    return out;
  };
  const catalog = (tile, id) => JSON.stringify({
    'tree.glb': [digest(glb(tile)), body, base.length, [[31, 4, id], [48, 4, id]]],
  });
  const { sharedModel, seen } = await setup(t, {
    'Object1.json': catalog(image, key), 'Object2.json': catalog(otherImage, otherKey),
    [body + '.bin']: gzipSync(base), [otherKey + '.img']: otherImage,
  });
  const other = path.replace('Object1', 'Object2');
  const [a, b] = await Promise.all([sharedModel(path), sharedModel(other)]);
  assert.deepEqual(a, glb(image));
  assert.deepEqual(b, glb(otherImage));
  a.fill(0);
  structuredClone(b.buffer, { transfer: [b.buffer] });
  assert.deepEqual(await sharedModel(other), glb(otherImage));
  assert.deepEqual(await sharedModel(path), glb(image));
  assert.equal(seen.filter(n => n.endsWith('.bin')).length, 1);
  assert.equal(seen.filter(n => n.endsWith('.img')).length, 2);
});

test('pending chunks survive a burst of more than 64 other models', async t => {
  const blocked = Promise.withResolvers();
  const started = Promise.withResolvers();
  const entries = { 'tree.glb': recipe };
  const overrides = { [key + '.img']: () => { started.resolve(); return blocked.promise; } };
  for (let i = 0; i < 65; i++) {
    const tile = Uint8Array.of(i, 0, 0, 0);
    const id = digest(tile).slice(0, 32);
    const file = new Uint8Array(raw.length);
    file.set(tile, 30);
    entries[i + '.glb'] = [digest(file), body, raw.length, [[30, tile.length, id]]];
    overrides[id + '.img'] = tile;
  }
  const { sharedModel, seen } = await setup(t, { ...overrides, 'Object1.json': JSON.stringify(entries) });
  const first = sharedModel(path);
  await started.promise;
  const others = await Promise.all(Array.from({ length: 65 }, (_, i) => sharedModel(path.replace('tree', i))));
  assert.ok(others.every(Boolean));
  const second = sharedModel(path);
  await new Promise(resolve => setImmediate(resolve));
  blocked.resolve(new Response(image));
  assert.deepEqual(await Promise.all([first, second]), [raw, raw]);
  assert.equal(seen.filter(n => n === key + '.img').length, 1);
  assert.equal(seen.filter(n => n === body + '.bin').length, 1);
});

for (const [extension, slots] of [['bin', 3], ['img', 4]]) {
  test('byte budget refreshes hot ' + extension + ' chunks and evicts the least recently used', async t => {
    // Use 2 MiB chunks to fill the 6 MiB model or 8 MiB texture pool exactly.
    const model = extension === 'bin';
    const n = model ? 4 : 2 * mb;
    const size = model ? 2 * mb : n + 32;
    const files = { [body + '.bin']: gzipSync(new Uint8Array(size)) }, entries = {}, ids = [];
    for (let i = 0; i <= slots; i++) {
      const bytes = new Uint8Array(size), tile = new Uint8Array(n);
      if (model) bytes[0] = i + 1;
      else tile[0] = i + 1;
      const chunk = model ? gzipSync(bytes) : tile;
      const id = digest(chunk).slice(0, 32);
      ids.push(id + '.' + extension);
      files[ids[i]] = chunk;
      bytes.set(model ? image : tile, 30);
      entries[i + '.glb'] = [digest(bytes), model ? id : body, size, [[30, n, model ? key : id]]];
    }
    const { sharedModel, seen } = await setup(t, { ...files, 'Object1.json': JSON.stringify(entries) });
    for (const i of [...Array(slots).keys(), 0, slots, 0, 1])
      assert.equal((await sharedModel(path.replace('tree', i)))?.length, size);
    assert.deepEqual(seen.filter(n => n.endsWith('.' + extension)), [...ids, ids[1]]);
  });
}

test('a standalone larger than the retained budget only shares in-flight work', async t => {
  const file = new Uint8Array(6 * mb + 1);
  const data = gzipSync(file);
  file.set(image, 30);
  const { sharedModel, seen } = await setup(t, {
    'Object1.json': JSON.stringify({ 'tree.glb': [digest(file), body, file.length, recipe[3]] }),
    [body + '.bin']: data,
  });
  const both = await Promise.all([sharedModel(path), sharedModel(path)]);
  assert.ok(both.every(x => x?.length === file.length));
  assert.equal((await sharedModel(path)).length, file.length);
  assert.equal(seen.filter(n => n.endsWith('.bin')).length, 2);
});

test('inconsistent lengths cannot reuse or displace a valid in-flight or retained body', async t => {
  const { sharedModel, seen } = await setup(t, {
    'Object1.json': JSON.stringify({ 'tree.glb': recipe, 'leaf.glb': [sha, body, 41, recipe[3]] }),
  });
  const invalid = path.replace('tree', 'leaf');
  assert.deepEqual(await Promise.all([sharedModel(path), sharedModel(invalid)]), [raw, undefined]);
  assert.equal(await sharedModel(invalid), undefined);
  assert.deepEqual(await sharedModel(path), raw);
  assert.equal(seen.filter(n => n.endsWith('.bin')).length, 1);
});

test('failed catalogs retry on map re-entry and damaged standalone bodies retry on demand', async t => {
  let indexes = 0, calls = 0;
  const { sharedModel, warmModelCatalog } = await setup(t, {
    'Object1.json': () => new Response(++indexes === 1 ? '{' : JSON.stringify({ 'tree.glb': recipe })),
    [body + '.bin']: () => new Response(gzipSync(new Uint8Array(raw.length).fill(++calls === 1 ? 1 : 0))),
  });
  assert.equal(await sharedModel(path), undefined);
  assert.equal(await sharedModel(path), undefined);
  assert.equal(indexes, 1);
  warmModelCatalog(1);
  assert.equal(await sharedModel(path), undefined);
  assert.deepEqual(await sharedModel(path), raw);
  assert.equal(indexes, 2);
  assert.equal(calls, 2);
});

for (const search of ['', '?sharedModels=1&nogz']) {
  test('no traffic when disabled ' + search, async t => {
    const { warmModelCatalog, sharedModel, seen } = await setup(t, {}, search);
    warmModelCatalog(1);
    assert.equal(await sharedModel(path), undefined);
    assert.deepEqual(seen, []);
  });
}

test('ignores other versions, URLs and unsupported model folders', async t => {
  const { sharedModel, seen } = await setup(t);
  for (const url of ['https://cdn/game-assets/Object1/a.glb', './game-assets/Player/a.glb',
    './game-assets-v097d/Object1/a.glb', path + '?v=1', './game-assets/Object1/../a.glb'])
    assert.equal(await sharedModel(url), undefined);
  assert.deepEqual(seen, []);
});

test('leaves pre-downloaded gzip URLs to the service worker', async t => {
  const { sharedModel, seen } = await setup(t);
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { controller: {} } });
  globalThis.caches = { match: async url => url === path + '.gz' ? new Response() : undefined };
  t.after(() => { delete navigator.serviceWorker; delete globalThis.caches; });
  assert.equal(await sharedModel(path), undefined);
  assert.deepEqual(seen, []);
});

test('retries missing monster catalogs after a cooldown without a map event', async t => {
  let now = 0, calls = 0;
  t.mock.method(Date, 'now', () => now);
  const { sharedModel } = await setup(t, {
    'Monster.json': () => new Response(++calls === 1 ? '{' : JSON.stringify({ 'tree.glb': recipe })),
  });
  const monster = path.replace('Object1', 'Monster');
  assert.equal(await sharedModel(monster), undefined);
  assert.equal(await sharedModel(monster), undefined);
  assert.equal(calls, 1);
  now += 30001;
  assert.deepEqual(await sharedModel(monster), raw);
  assert.equal(calls, 2);
});

for (const [label, override] of Object.entries({
  missing: { 'Object1.json': undefined },
  html: { 'Object1.json': () => new Response('missing', { headers: { 'content-type': 'text/html' } }) },
  invalid: { 'Object1.json': '{' },
  traversal: { 'Object1.json': JSON.stringify({ 'tree.glb': [sha, '../bad', 40, recipe[3]] }) },
  overlap: { 'Object1.json': JSON.stringify({ 'tree.glb': [sha, body, 40, [...recipe[3], ...recipe[3]]] }) },
  tooLarge: { [body + '.bin']: gzipSync(new Uint8Array(4096)) },
  corrupt: { [body + '.bin']: Uint8Array.of(1, 2) },
  short: { [key + '.img']: image.slice(0, 2) },
  timeout: { [key + '.img']: () => { throw Error('timeout'); } },
})) {
  test('falls back on ' + label, async t => {
    const { sharedModel, seen } = await setup(t, override);
    assert.equal(await sharedModel(path), undefined);
    if ('Object1.json' in override) assert.deepEqual(seen, ['Object1.json']);
  });
}

test('rejects wrong bytes with the correct length, allows a retry', async t => {
  let count = 0;
  const { sharedModel } = await setup(t, {
    [key + '.img']: () => new Response(++count === 1 ? new Uint8Array(image.length) : image),
  });
  assert.equal(await sharedModel(path), undefined);
  assert.deepEqual(await sharedModel(path), raw);
});

function packedCatalog(entries) {
  const data = Buffer.from(JSON.stringify(entries));
  return JSON.stringify({ size: data.length, gzip: gzipSync(data).toString('base64') });
}

// The compact bytes of the two members are independent. Both members
// reference the same four bytes at the end of the bundle.
function hinted(extra) {
  const other = path.replace('tree', 'leaf');
  const leaf = raw.slice();
  leaf[0] = 9;
  const data = Buffer.concat([raw.slice(0, 30), raw.slice(34), leaf.slice(0, 30), leaf.slice(34), image]);
  const packed = gzipSync(data);
  const entry = (bytes, at) => [digest(bytes), [body, at, data.length, extra], bytes.length, [[30, 4, 72]]];
  const files = {
    'Object1.json': packedCatalog({ 'tree.glb': entry(raw, 0), 'leaf.glb': entry(leaf, 36) }),
    [body + '.bin']: packed,
  };
  return { files, other, leaf, packed };
}

test('a costly single-member read uses gzip only if available, including duplicate callers', async t => {
  const { files, other, leaf } = hinted(513);
  const { sharedModel, seen } = await setup(t, files);
  assert.deepEqual(await Promise.all([sharedModel(path, true), sharedModel(path, true)]),
    [undefined, undefined]);
  assert.equal(await sharedModel(other, true), undefined);
  assert.deepEqual(seen, ['Object1.json']);
  assert.deepEqual(await sharedModel(path, false), raw);
  assert.deepEqual(await sharedModel(other, true), leaf);
  assert.deepEqual(seen, ['Object1.json', body + '.bin']);
});

test('two simultaneous members share the expensive bundle even with gzip available', async t => {
  const { files, other, leaf } = hinted(8192);
  const { sharedModel, seen } = await setup(t, files);
  const results = await Promise.all([sharedModel(path, true), sharedModel(other, true)]);
  assert.deepEqual(results, [raw, leaf]);
  assert.deepEqual(seen, ['Object1.json', body + '.bin']);
});

test('accepts exactly 512 extra bytes and rejects malformed bundle costs', async t => {
  const { sharedModel, seen, warmModelCatalog } = await setup(t, hinted(512).files);
  warmModelCatalog(1);
  assert.deepEqual(await sharedModel(path, true), raw);
  assert.deepEqual(seen, ['Object1.json', body + '.bin']);
  for (const extra of [0, -1, 1.5, '513', null, 8193]) {
    assert.equal(valid([sha, [body, 0, 40, extra], 40, [[30, 4, 36]]]), false);
  }
});

test('cached textures offset single-model cost only once per image URL', async t => {
  const tile = raw.slice();
  tile.set(image, 35);
  const otherId = 'c'.repeat(32);
  const repeated = extra => [digest(tile), [otherId, 0, 32, extra], 40, [[30, 4, key], [35, 4, key]]];
  const { sharedModel, seen } = await setup(t, {
    'Object1.json': packedCatalog({ 'tree.glb': recipe, 'over.glb': repeated(517), 'limit.glb': repeated(516) }),
    [otherId + '.bin']: gzipSync(new Uint8Array(32)),
  });
  const limit = path.replace('tree', 'limit');
  assert.equal(await sharedModel(limit, true), undefined);
  assert.deepEqual(await sharedModel(path, true), raw);
  assert.equal(await sharedModel(path.replace('tree', 'over'), true), undefined);
  assert.deepEqual(await sharedModel(limit, true), tile);
  assert.deepEqual(seen, ['Object1.json', body + '.bin', key + '.img', otherId + '.bin']);
});

test('an offline worker can serve an already downloaded expensive bundle', async t => {
  const { files, packed } = hinted(4096);
  const { sharedModel } = await setup(t, files);
  const local = new Map([[root + 'Object1.json', files['Object1.json']], [root + body + '.bin', packed]]);
  const matched = [];
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { controller: {} } });
  globalThis.caches = { match: async (url, options) => {
    assert.equal(options.cacheName, 'mu-assets-v1');
    matched.push(url);
    return local.has(url) ? new Response(local.get(url)) : undefined;
  } };
  t.after(() => { delete navigator.serviceWorker; delete globalThis.caches; });
  // Only existing worker cache entries are available to fetch.
  t.mock.method(globalThis, 'fetch', async url => {
    if (!local.has(url)) throw Error('offline');
    return new Response(local.get(url));
  });
  assert.deepEqual(await sharedModel(path, true), raw);
  assert.ok(matched.includes(root + body + '.bin'));
});

test('a second member arriving during a worker cache lookup still coalesces', { timeout: 3000 }, async t => {
  const { files, other, leaf } = hinted(4096);
  const { sharedModel, seen, warmModelCatalog } = await setup(t, files);
  warmModelCatalog(1);
  const started = Promise.withResolvers(), lookup = Promise.withResolvers();
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { controller: {} } });
  globalThis.caches = { match: async url => {
    if (url !== root + body + '.bin') return undefined;
    started.resolve();
    return lookup.promise;
  } };
  t.after(() => { delete navigator.serviceWorker; delete globalThis.caches; });
  const first = sharedModel(path, true);
  await started.promise;
  const second = sharedModel(other, true);
  await new Promise(resolve => setImmediate(resolve));
  lookup.resolve(undefined);
  assert.deepEqual(await Promise.all([first, second]), [raw, leaf]);
  assert.deepEqual(seen, ['Object1.json', body + '.bin']);
});

test('shares one bundle across concurrent reads, without aliasing decoded GLBs', async t => {
  const leaf = Uint8Array.from({ length: 52 }, (_, i) => i + 7);
  leaf.set(image, 29);
  leaf.set(image, 39);
  const leafSha = createHash('sha256').update(leaf).digest('hex');
  const payload = Buffer.concat([
    raw.slice(0, 30), raw.slice(34), leaf.slice(0, 29), leaf.slice(33, 39), leaf.slice(43), image,
  ]);
  const total = payload.length, tail = total - image.length;
  const { sharedModel, seen } = await setup(t, {
    'Object1.json': packedCatalog({
      'tree.glb': [sha, [body, 0, total], raw.length, [[30, 4, tail]]],
      'leaf.glb': [leafSha, [body, 36, total], leaf.length, [[29, 4, tail], [39, 4, key]]],
    }),
    [body + '.bin']: gzipSync(payload),
  });
  const other = path.replace('tree', 'leaf');
  const [a, b] = await Promise.all([sharedModel(path), sharedModel(other)]);
  assert.deepEqual(a, raw);
  assert.deepEqual(b, leaf);
  a.fill(255);
  structuredClone(b.buffer, { transfer: [b.buffer] });
  assert.deepEqual(await sharedModel(path), raw);
  assert.deepEqual(await sharedModel(other), leaf);
  assert.deepEqual(seen, ['Object1.json', body + '.bin', key + '.img']);
});

test('evicts damaged and truncated bundles before retrying', async t => {
  const payload = Buffer.concat([raw.slice(0, 30), raw.slice(34), image]);
  const damaged = Buffer.from(payload);
  damaged[0] ^= 1;
  const responses = [damaged, payload.slice(1), payload];
  const { sharedModel, seen } = await setup(t, {
    'Object1.json': JSON.stringify({ 'tree.glb': [sha, [body, 0, 40], 40, [[30, 4, 36]]] }),
    [body + '.bin']: () => new Response(gzipSync(responses.shift())),
  });
  assert.equal(await sharedModel(path), undefined);
  assert.equal(await sharedModel(path), undefined);
  assert.deepEqual(await sharedModel(path), raw);
  assert.equal(seen.filter(p => p.endsWith('.bin')).length, 3);
  assert.equal(seen.some(p => p.endsWith('.img')), false);
});

for (const [label, descriptor, imageRef] of [
  ['negative offset', [body, -1, 40], key],
  ['truncated body', [body, 5, 40], key],
  ['invalid key', ['../bad', 0, 40], key],
  ['too much memory', [body, 0, 262145], key],
  ['image before tail', [body, 0, 40], 35],
  ['image past end', [body, 0, 40], 37],
  ['inline image without bundle', body, 36],
]) {
  test('rejects invalid bundle metadata before fetching chunks: ' + label, async t => {
    const entry = [sha, descriptor, 40, [[30, 4, imageRef]]];
    const { sharedModel, seen } = await setup(t, { 'Object1.json': JSON.stringify({ 'tree.glb': entry }) });
    assert.equal(await sharedModel(path), undefined);
    assert.deepEqual(seen, ['Object1.json']);
  });
}

test('refuses a compressed index that inflates past its declared size', async t => {
  const index = JSON.parse(packedCatalog({ 'tree.glb': recipe, 'leaf.glb': recipe }));
  index.size--;
  const { sharedModel, seen } = await setup(t, { 'Object1.json': JSON.stringify(index) });
  assert.equal(await sharedModel(path), undefined);
  assert.deepEqual(seen, ['Object1.json']);
});

test('isolated props skip the map catalog until a second distinct prop or an explicit warm', async t => {
  const { sharedModel, seen, warmModelCatalog } = await setup(t);
  assert.equal(await sharedModel(path, true), undefined);
  assert.equal(await sharedModel(path, true), undefined);
  assert.deepEqual(seen, []);
  assert.deepEqual(await sharedModel(path.replace('tree', 'leaf'), true), raw);
  warmModelCatalog(2);
  assert.deepEqual(await sharedModel(path.replace('Object1', 'Object2'), true), raw);
  assert.deepEqual(seen, ['Object1.json', body + '.bin', key + '.img', 'Object2.json']);
});

test('a background map body and a foreground load share a pending read and defer shared images', async t => {
  const pending = Promise.withResolvers(), started = Promise.withResolvers();
  const { sharedModel, seen, primeMapBody } = await setup(t, {
    'Object1.json': JSON.stringify({ 'Object07.glb': recipe }),
    [body + '.bin']: () => { started.resolve(); return pending.promise; },
  });
  assert.equal(await primeMapBody(1, -1), false);
  const warm = primeMapBody(1, 6);
  await started.promise;
  assert.deepEqual(seen, ['Object1.json', body + '.bin']);
  const foreground = sharedModel(path.replace('tree', 'Object07'), true);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(seen, ['Object1.json', body + '.bin', key + '.img']);
  pending.resolve(new Response(gzipSync(new Uint8Array(raw.length))));
  assert.ok(await warm);
  assert.deepEqual(await foreground, raw);
  assert.equal(await primeMapBody(1, 6), false);
});

test('a failed speculative request can be retried when the player reaches the prop', async t => {
  let hits = 0;
  const { sharedModel, primeMapBody, seen } = await setup(t, {
    'Object1.json': JSON.stringify({ 'Object01.glb': recipe }),
    [body + '.bin']: () => new Response(hits++ ? gzipSync(new Uint8Array(raw.length)) : 'broken'),
  });
  assert.ok(await primeMapBody(1, 0));
  assert.deepEqual(seen, ['Object1.json', body + '.bin']);
  assert.deepEqual(await sharedModel(path.replace('tree', 'Object01'), true), raw);
  assert.equal(hits, 2);
});

test('speculation skips a costly bundle and defers the single versus group decision', async t => {
  const entry = [sha, [body, 0, 36, 2400], 40, [[30, 4, key]]];
  const { primeMapBody, sharedModel, seen } = await setup(t, {
    'Object1.json': JSON.stringify({ 'Object01.glb': entry }),
  });
  assert.ok(await primeMapBody(1, 0));
  assert.equal(await sharedModel(path.replace('tree', 'Object01'), true), undefined);
  assert.deepEqual(seen, ['Object1.json']);
});

test('leaving the map before the directory arrives does not dispatch a late body read', async t => {
  const pending = Promise.withResolvers();
  const { primeMapBody, seen } = await setup(t, { 'Object1.json': () => pending.promise });
  let current = true;
  const warm = primeMapBody(1, 0, () => current);
  current = false;
  pending.resolve(new Response(JSON.stringify({ 'Object01.glb': recipe })));
  await warm;
  assert.deepEqual(seen, ['Object1.json']);
});

test('nested S6 pickups can use a warmed cache without any catalog or chunk fetch', async t => {
  const { sharedModel, seen, warmModelCatalog, primeMapBody } = await setup(t, {}, '?sharedCore=1');
  warmModelCatalog(1);
  assert.equal(await primeMapBody(1, 1), false);
  assert.equal(await sharedModel(path), undefined);
  const url = './game-assets/Item/Event/tree.glb';
  assert.equal(await sharedModel(url), undefined);
  const cache = new Map();
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { controller: {} } });
  globalThis.caches = { match: async (key, opts) => {
    assert.equal(opts.cacheName, 'mu-assets-v1');
    return cache.has(key) ? new Response(cache.get(key)) : undefined;
  } };
  t.after(() => { delete navigator.serviceWorker; delete globalThis.caches; });
  assert.equal(await sharedModel(url), undefined);
  cache.set(root + 'Item.json', JSON.stringify({ 'Event/tree.glb': recipe }));
  cache.set(root + body + '.bin', gzipSync(new Uint8Array(raw.length)));
  assert.equal(await sharedModel(url), undefined); // missing image must not trigger a download
  cache.set(root + key + '.img', image);
  assert.deepEqual(await sharedModel(url, true), raw);
  assert.equal(await sharedModel(url.replace('Event/', '')), undefined);
  cache.set(url + '.gz', gzipSync(raw));
  assert.equal(await sharedModel(url), undefined);
  assert.deepEqual(seen, []);
});

test('model directories age out without splitting in-flight reads or displacing hot chunks', async t => {
  const slow = Promise.withResolvers();
  const data = JSON.stringify({ 'tree.glb': recipe });
  const indexes = Object.fromEntries(Array.from({ length: 14 }, (_, i) => ['Object' + (i + 1) + '.json', data]));
  indexes['Object1.json'] = () => slow.promise;
  const { sharedModel, seen } = await setup(t, indexes);
  const load = n => sharedModel(path.replace('Object1', 'Object' + n));
  const first = load(1);
  for (let i = 2; i <= 13; i++) assert.deepEqual(await load(i), raw);
  assert.deepEqual(await load(2), raw);
  assert.deepEqual(await load(14), raw);
  const joined = load(1);
  slow.resolve(new Response(data));
  assert.deepEqual(await Promise.all([first, joined]), [raw, raw]);
  assert.deepEqual(await load(2), raw);
  assert.deepEqual(await load(3), raw);
  assert.equal(seen.filter(x => x === 'Object1.json').length, 1);
  assert.equal(seen.filter(x => x === 'Object2.json').length, 1);
  assert.equal(seen.filter(x => x === 'Object3.json').length, 2);
  assert.equal(seen.filter(x => !x.endsWith('.json')).length, 2);
});

test('single-prop hints expire instead of accumulating across maps', async t => {
  const { sharedModel, seen } = await setup(t);
  for (let i = 1; i <= 17; i++) await sharedModel(path.replace('Object1', 'Object' + i), true);
  assert.equal(await sharedModel(path.replace('tree', 'leaf'), true), undefined);
  assert.deepEqual(seen, []);
});

test('six common directories stay hot across repeated visits to three maps', async t => {
  const data = JSON.stringify({ 'tree.glb': recipe });
  const { sharedModel, seen } = await setup(t, { 'Object3.json': data, 'Monster.json': data, 'NPC.json': data });
  let local = 0, prior = 0;
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { controller: {} } });
  globalThis.caches = { match: async url => {
    if (url.endsWith('?mu-reuse')) { prior++; return new Response('{}'); }
    if (url.endsWith('.json')) { local++; return new Response(data); }
  } };
  t.after(() => { delete navigator.serviceWorker; delete globalThis.caches; });
  for (const n of [1, 2, 3, 1, 2, 3]) {
    for (const folder of ['Object' + n, 'Monster', 'NPC', 'Item', 'Effect', 'Skill', 'Logo'])
      assert.deepEqual(await sharedModel(path.replace('Object1', folder)), raw);
  }
  assert.equal(seen.filter(name => name.endsWith('.json')).length, 5);
  assert.deepEqual([local, prior], [4, 9]);
});

test('adjacent image slots need no empty body spans and do not expose shared input', () => {
  const tiles = Array.from({ length: 64 }, (_, i) => Uint8Array.of(i, 255 - i));
  const parts = tiles.map((_, i) => [28 + 2 * i, 2, i.toString(16).padStart(32, '0')]);
  const size = 28 + 2 * tiles.length;
  for (const sourceSize of [28, size]) {
    const data = new Uint8Array(sourceSize).fill(42);
    const entry = [sha, sourceSize === size ? body : [body, 0, sourceSize], size, parts];
    assert.ok(valid(entry));
    const slices = [];
    data.subarray = function (a, b) {
      slices.push([a, b]);
      return Uint8Array.prototype.subarray.call(this, a, b);
    };
    const result = restoreModel(entry, data, tiles);
    assert.deepEqual(slices, [[0, 28]]);
    assert.deepEqual(result, Uint8Array.from([...Array(28).fill(42), ...tiles.flatMap(t => [...t])]));
    structuredClone(result, { transfer: [result.buffer] });
    assert.equal(data.byteLength, sourceSize);
    assert.equal(tiles.at(-1)[0], 63);
  }
});
