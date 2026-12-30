import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { gunzipSync, gzipSync } from 'node:zlib';
import { downloadPlan, preferences } from '../client/src/common/downloadPlan.ts';
import { restoreModel, valid } from '../client/src/common/modelRecipe.ts';
import { expandModels, warmDownloads } from '../client/src/common/warmDownloads.ts';
import { downloadCatalog } from '../client/tools/downloadCatalog.ts';

const key = '1'.repeat(32), imageKey = '2'.repeat(32);
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

// Deliberately include an unrelated name and a binary copy of the label.
const image = Buffer.from('"name":"Object70/fake"  ');
function glb(map, binary = image, fields = {}) {
  const json = Buffer.from(JSON.stringify({
    asset: { version: '2.0', generator: '场景' },
    images: [{ name: 'Object' + map + '/leaf' }, { name: 'Object' + map + '/bark' }],
    extras: 'Object70/control',
    ...fields,
  }));
  const length = (json.length + 3) & ~3;
  const raw = Buffer.alloc(28 + length + binary.length, 32);
  raw.write('glTF');
  raw.writeUInt32LE(2, 4);
  raw.writeUInt32LE(raw.length, 8);
  raw.writeUInt32LE(length, 12);
  raw.write('JSON', 16);
  json.copy(raw, 20);
  raw.writeUInt32LE(binary.length, 20 + length);
  raw.write('BIN\0', 24 + length);
  binary.copy(raw, 28 + length);
  return raw;
}

const raw = glb('70'), bin = raw.length - image.length;
const source = Buffer.from(raw);
source.fill(0, bin);
const offsets = [raw.indexOf('70/leaf'), raw.indexOf('70/bark')];
const original = [sha(raw), key, raw.length, [[bin, image.length, imageKey]]];
const recipe = (to, body = key, parts = original[3]) => [
  sha(glb(to)), body, raw.length, parts, ['70', to, offsets],
];

test('shared map bodies restore labels independently, leaving images and templates untouched', () => {
  const bytes = Buffer.from(source), tile = Buffer.from(image);
  for (const map of ['71', '72', '70', '71']) {
    const entry = map === '70' ? original : recipe(map);
    assert.ok(valid(entry));
    const result = restoreModel(entry, bytes, [tile]);
    assert.ok(glb(map).equals(result));
    assert.equal(sha(result), entry[0]);
    result.fill(0);
    assert.ok(source.equals(bytes));
    assert.ok(image.equals(tile));
  }
});

test('labels apply to final offsets after extracting bundled or decoding packed bodies', () => {
  const bundle = Buffer.concat([Buffer.alloc(9), raw]);
  const joined = recipe('71', [key, 9, bundle.length], [[bin, image.length, 9 + bin]]);
  assert.ok(valid(joined));
  assert.ok(glb('71').equals(restoreModel(joined, bundle, [])));
  assert.ok(raw.equals(bundle.subarray(9)));

  const meta = Buffer.from(JSON.stringify([[[4, 1, 0, 4]], [], [[bin, 4, 0]]]));
  const packed = Buffer.concat([Buffer.alloc(4), meta, image.subarray(0, 4), raw.subarray(0, bin), image.subarray(4)]);
  packed.writeUInt32LE(meta.length);
  const encoded = recipe('72', [key, packed.length], []);
  assert.ok(valid(encoded));
  assert.ok(glb('72').equals(restoreModel(encoded, packed, [])));
});

test('invalid map numbers, offsets, overlapping labels and metadata are rejected', () => {
  for (const patch of [
    null, [], undefined, ['70', '71'], ['70', '71', offsets, 1], ['70', '70', offsets],
    [70, '71', offsets], ['70', 71, offsets], ['70', '7', offsets], ['', '', offsets],
    ['99999', '11111', offsets], ['70', '７１', offsets], ['-1', '71', offsets],
    ...[null, '70', [], Array(65).fill(99), [1.2], [NaN], ['50'], [0], [20],
      [bin - 8], [bin], [raw.length], [offsets[0], offsets[0] + 1], offsets.slice().reverse()]
      .map(bad => ['70', '71', bad]),
  ]) {
    const entry = [...original, patch];
    assert.equal(valid(entry), false);
    assert.equal(restoreModel(entry, source, [image]), undefined);
  }
});

test('check GLB chunks and exact name at every offset before exposing a modified copy', () => {
  const entry = recipe('71');
  const jsonEnd = bin - 8;
  for (const i of [0, 4, 8, 12, 16, jsonEnd, jsonEnd + 4, offsets[0] - 8, offsets[1], offsets[1] + 2]) {
    const damaged = Buffer.from(source);
    damaged[i] ^= 1;
    assert.equal(restoreModel(entry, damaged, [image]), undefined);
    assert.equal(damaged[offsets[0] + 1], source[offsets[0] + 1]);
  }
  const bad = recipe('71');
  bad[4] = ['70', '71', [raw.indexOf('70/control')]];
  assert.equal(restoreModel(bad, source, [image]), undefined);
  // Try to disguise injected name bytes as a legitimate image view.
  const crossed = recipe('71', key, [[jsonEnd - 1, 1, imageKey]]);
  assert.equal(restoreModel(crossed, raw, [raw.subarray(jsonEnd - 1, jsonEnd)]), undefined);
});

test('Python cache, v5 picker and offline game share map labels but preserve changed geometry', async t => {
  const client = mkdtempSync(resolve('map-labels-'));
  t.after(() => { rmSync(client, { recursive: true, force: true }); delete globalThis.location; });
  const root = join(client, 'public');
  const read = path => readFileSync(join(root, path));
  // Keep individual bodies larger than the single-prop bundle allowance.
  const block = seed => Buffer.concat(Array.from({ length: 384 }, (_, i) =>
    createHash('sha256').update(seed + i).digest()));
  const tile = block('tile');
  const groups = [70, 71, 72].map(map => {
    const dir = './game-assets/Object' + map + '/';
    mkdirSync(join(root, dir), { recursive: true });
    const rows = ['tree.glb', 'leaf.glb'].map(name => {
      const geometry = block(name);
      if (map === 72 && name === 'leaf.glb') geometry[0] ^= 1;
      const data = Buffer.concat([tile, geometry]);
      const bytes = glb(map, data, {
        buffers: [{ byteLength: data.length }],
        bufferViews: [{ buffer: 0, byteLength: tile.length },
          { buffer: 0, byteOffset: tile.length, byteLength: geometry.length }],
        images: [{ name: 'Object' + map + '/tile', bufferView: 0, mimeType: 'image/webp' }],
      });
      const gzip = gzipSync(bytes);
      writeFileSync(join(root, dir, name), bytes);
      writeFileSync(join(root, dir, name + '.gz'), gzip);
      return [name, bytes.length, gzip.length];
    });
    return { id: 'map:' + map, kind: 'map', dirs: [[dir, rows]] };
  });
  execFileSync('python3', ['-B', '-c', 'import models, sys; models.pack_models(sys.argv[1])', client],
    { cwd: new URL('../', import.meta.url) });
  const catalog = downloadCatalog(root);
  const indexUrl = './assets-index.json';
  const modelList = catalog.modelList(join(root, indexUrl), groups);
  const graph = JSON.parse(gunzipSync(read('models-index-' + modelList[0] + '.bin')));
  assert.equal(graph[0], 'models-v5');
  const index = { groups, modelList, variants: catalog.variants };
  globalThis.location = { search: '?sharedModels=1' };
  t.mock.method(globalThis, 'fetch', async path => new Response(read(path)));
  assert.ok(await expandModels(index, indexUrl));
  const plan = downloadPlan(index, groups, preferences(true, true, true), () => false);
  assert.equal(plan.models.size, 6);
  assert.equal(plan.catalogs.size, 3);
  assert.equal(plan.jobs.size, 4); // Three distinct bodies plus one shared tile.

  const stored = new Map();
  const cache = {
    match: async path => stored.has(path) ? new Response(stored.get(path)) : undefined,
    delete: async path => stored.delete(path),
    put: async (path, response) => stored.set(path, await response.arrayBuffer()),
  };
  const { failed } = await warmDownloads(plan, cache, new AbortController().signal, 4, () => {});
  assert.equal(failed.size, 0);
  t.mock.method(globalThis, 'fetch', cache.match);
  const { sharedModel } = await import('../client/src/common/sharedModels.ts?map-labels');
  for (const path of plan.models.keys()) {
    const restored = await sharedModel(path);
    assert.ok(read(path).equals(restored), path);
    restored.fill(0);
  }
});
