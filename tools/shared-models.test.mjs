// Node 22.18+ can exercise the real TypeScript decoder without a build.
import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';
import { createHash } from 'node:crypto';

const root = './munew-models/';
const path = './game-assets/Object1/tree.glb';
const body = 'a'.repeat(32), key = 'b'.repeat(32);
const image = Uint8Array.of(1, 2, 3, 4);
const raw = new Uint8Array(40);
raw.set(image, 30);
const sha = createHash('sha256').update(raw).digest('hex');
const recipe = [sha, body, raw.length, [[30, image.length, key]]];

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
  assert.equal(seen.filter(x => x.endsWith('.img')).length, 1);
});

for (const search of ['', '?sharedModels=1&nogz']) {
  test('no traffic when disabled ' + search, async t => {
    const { warmModelCatalog, sharedModel, seen } = await setup(t, {}, search);
    warmModelCatalog(1);
    assert.equal(await sharedModel(path), undefined);
    assert.deepEqual(seen, []);
  });
}

test('ignores other versions, URLs and non-map assets', async t => {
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
  assert.deepEqual(seen, ['Object1.json']);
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
