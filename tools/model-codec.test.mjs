// Use the production Python encoder and the same decoder as the build and game.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { gunzipSync, gzipSync } from 'node:zlib';
import { decodeModelBody } from '../client/src/common/modelCodec.ts';
import { bodySize, restoreModel, valid } from '../client/src/common/modelRecipe.ts';
import { downloadCatalog } from '../client/tools/downloadCatalog.ts';
import { downloadPlan, preferences } from '../client/src/common/downloadPlan.ts';
import { expandModels } from '../client/src/common/warmDownloads.ts';

const file = 'sample.glb';
const key = 'f'.repeat(32);
const sha = key + key;

test('packed model sizes and image slots are bounded independently of legacy bundles', () => {
  const entry = [sha, [key, 16], 400000, []];
  assert.ok(valid(entry));
  assert.equal(bodySize(entry[1], entry[2]), 16);
  assert.equal(restoreModel(entry, Buffer.alloc(15), []), undefined);
  for (const b of [[key, -1], [key, 1], [key, 8388609], [key, 10.1], ['x', 50], key, [key, 0, 60]])
    assert.equal(valid([sha, b, 60, []]), false);
  assert.equal(valid([sha, [key, 50], 60, [[40, 1, 0]]]), false);
});

function payload(header, bytes) {
  const json = Buffer.from(JSON.stringify(header));
  const length = Buffer.alloc(4);
  length.writeUInt32LE(json.length);
  return Buffer.concat([length, json, Buffer.from(bytes)]);
}

test('rejects malformed ranges, incomplete dictionaries and references to future records', () => {
  const columns = [[4, 8, 2, 1]], spans = [[0, 32, 0]];
  const data = [0, 0, 2, 1, 2, 1, 2, 1, 1, 5, 2, 6, 3, 7, 4, 8];
  const packed = payload([columns, [], spans], data);
  const bytes = Buffer.from([1, 2, 3, 4, 5, 6, 7, 8]);
  assert.ok(Buffer.concat([bytes, bytes, bytes, bytes]).equals(decodeModelBody(packed, 32)));
  for (const bad of [
    packed.subarray(1), packed.subarray(0, -1), Buffer.concat([packed, bytes]),
    payload([columns, [], spans], [1, ...data.slice(1)]),
    payload([columns, [], spans], [0, 0, 0, ...data.slice(3)]),
    payload([columns, [], spans], [0, 1, 1, 1, 1, 1, 1, 1, ...data.slice(8)]),
    payload([columns, [], [[0, 22, 0], [0, 10, 0]]], data),
    payload([columns, [], [[1, 32, 0]]], data),
    payload([columns, [], [[0, 32, 1]]], data),
    payload([columns, [], [[0, 32, -1]]], data),
    payload([columns, [], [[0, 28, 0]]], [...data, 1, 2, 3, 4]),
    payload([[[4, 8, 2, 2]], [], spans], data),
    payload([[[4, 9999999, 2, 1]], [], spans], data),
    payload([[], [[-1, 2, 100000]], [[0, 32, -1]]], []),
    payload([[], [[1, '2']], [[0, 32, -1]]], []),
  ]) assert.equal(decodeModelBody(bad, 32), undefined);
});

test('round-trips both index widths, shared bindings and image slots through the actual downloader', async t => {
  const temp = mkdtempSync('./model-codec-');
  t.after(() => { rmSync(temp, { recursive: true, force: true }); delete globalThis.location; });
  execFileSync('python3', ['-B', '-c',
    'import sys; sys.path.insert(0,"tests"); import test_model_codec as m; m.build(sys.argv[1])',
    join(process.cwd(), temp)], { cwd: fileURLToPath(new URL('../', import.meta.url)) });
  const root = join(temp, 'public');
  const read = path => readFileSync(join(root, path));
  globalThis.location = { search: '?sharedModels=1' };
  const { sharedModel } = await import('../client/src/common/sharedModels.ts?codec');
  t.mock.method(globalThis, 'fetch', async path => new Response(read(path)));
  const groups = [];
  for (const folder of ['Monster', 'NPC', 'Object1', 'Object2']) {
    const dir = './game-assets/' + folder + '/';
    const path = dir + file;
    const raw = read(path);
    const kind = folder === 'Monster' ? 'monsters' : folder === 'NPC' ? 'core' : 'map';
    groups.push({ kind, id: folder, dirs: [[dir, [[file, raw.length, gzipSync(raw).length]]]] });
    const entry = JSON.parse(read('./munew-models/' + folder + '.json'))[file];
    assert.ok(valid(entry));
    assert.equal(entry[1].length, 2);
    assert.equal(entry[3].length, kind === 'map' ? 1 : 0);
    const result = await sharedModel(path);
    assert.ok(raw.equals(result));
    result.fill(0);
    assert.ok(raw.equals(await sharedModel(path)));
  }

  function build() {
    const catalog = downloadCatalog(root);
    const modelList = catalog.modelList(join(root, 'assets-index.json'), groups);
    return { modelList, variants: catalog.variants, groups: structuredClone(groups) };
  }
  const index = build();
  const graph = JSON.parse(gunzipSync(read('models-index-' + index.modelList[0] + '.bin')));
  assert.equal(graph[0], 'models-v2');
  assert.notEqual(graph[0], index.variants.length); // v1 reader's guard
  assert.ok(await expandModels(index, './assets-index.json'));
  const plan = downloadPlan(index, index.groups, preferences(true, true, true), () => false);
  assert.equal(plan.models.size, 4);
  assert.equal([...plan.jobs.keys()].filter(p => p.endsWith('.img')).length, 1);

  // Even a well-formed, correctly named body cannot displace a revised GLB.
  const changed = './game-assets/NPC/' + file;
  const raw = read(changed);
  raw[raw.length - 1] ^= 1;
  writeFileSync(join(root, changed), raw);
  const stale = build();
  assert.ok(await expandModels(stale, './assets-index.json'));
  assert.equal(stale.groups[1].dirs[0][1][0][3], undefined);

  // Damage a literal byte without changing the layout or inflated size.
  // Runtime SHA verification must reject the body and permit a retry.
  const body = JSON.parse(read('./munew-models/Monster.json'))[file][1][0];
  const path = join(root, 'munew-models', body + '.bin');
  const original = readFileSync(path);
  const bytes = gunzipSync(original);
  bytes[bytes.length - 1] ^= 1;
  writeFileSync(path, gzipSync(bytes));
  const fresh = await import('../client/src/common/sharedModels.ts?damaged');
  assert.equal(await fresh.sharedModel('./game-assets/Monster/' + file), undefined);
  writeFileSync(path, original);
  assert.ok(read('./game-assets/Monster/' + file).equals(await fresh.sharedModel('./game-assets/Monster/' + file)));
});
