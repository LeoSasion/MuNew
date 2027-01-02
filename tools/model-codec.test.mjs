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

test('raw table runs keep their own cursors across literals and interleaved tables', () => {
  const layouts = [[4, 6, 0, 4], [12, 2, 0, 12]];
  const ranges = [[1, 8, 0], [0, 12, 1], [2, 16, 0], [0, 12, 1]];
  const a = Buffer.from(Array.from({length: 24}, (_, i) => i + 128));
  const b = Buffer.from(a).reverse();
  const result = Buffer.concat([Buffer.of(42), a.subarray(0, 8), b.subarray(0, 12),
    Buffer.of(2, 7), a.subarray(8), b.subarray(12), Buffer.of(99)]);
  const source = payload([layouts, [], ranges], Buffer.concat([a, b, Buffer.of(42, 2, 7, 99)]));
  assert.ok(result.equals(decodeModelBody(source, result.length)));
  assert.equal(decodeModelBody(source, result.length - 1), undefined);
  assert.equal(decodeModelBody(source, result.length + 1), undefined);
});

test('atlas slices may repeat or arrive out of order but must exactly cover each file', () => {
  const recipe = list => [sha, key, 160, list.map(([n, start], i) =>
    start === undefined ? [32 + i * 20, n, key] : [32 + i * 20, n, key, start, 12])];
  assert.ok(valid(recipe([[6, 6], [4, 0], [2, 4], [6, 6]])));
  assert.ok(valid(recipe([[12], [12, 0], [12]])));
  for (const ranges of [[[3, 0], [8, 4]], [[4, 0], [9, 3]], [[12], [4, 1]], [[4, 1], [12]],
    [[12, 0], [5, 0]], [[11], [12]], [[4, 0], [4, 4]]]) assert.equal(valid(recipe(ranges)), false);
});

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

test('v3 preserves exact position triples, validates both dictionaries and expands in the picker', async t => {
  const temp = mkdtempSync('./model-positions-');
  t.after(() => { rmSync(temp, { recursive: true, force: true }); delete globalThis.location; });
  execFileSync('python3', ['-B', '-c', [
    'import sys, models',
    'from pathlib import Path',
    'sys.path.insert(0, "tests")',
    'import test_model_codec as m',
    'folder = Path(sys.argv[1]) / "public/game-assets/Monster"',
    'folder.mkdir(parents=True)',
    '(folder / "sample.glb").write_bytes(m.model(0, positions=True))',
    '(folder / "older.glb").write_bytes(m.model(1))',
    'models.pack_models(sys.argv[1])',
  ].join('\n'), join(process.cwd(), temp)], { cwd: fileURLToPath(new URL('../', import.meta.url)) });

  const root = join(temp, 'public');
  const dir = './game-assets/Monster/';
  const read = name => readFileSync(join(root, name));
  const raw = read(dir + file);
  const manifest = 'munew-models/Monster.json';
  const entries = JSON.parse(read(manifest));
  const entry = entries[file];
  const [, [id, length, tag]] = entry;
  assert.equal(tag, 'xyz');
  assert.ok(valid(entry));
  const src = gunzipSync(read('munew-models/' + id + '.bin'));
  assert.equal(bodySize(entry[1], raw.length), src.length);
  assert.ok(raw.equals(restoreModel(entry, src, [])));
  assert.equal(decodeModelBody(src, raw.length, false), undefined);
  assert.equal(valid([entry[0], [id, length, 'bad'], raw.length, []]), false);
  assert.equal(valid([entry[0], [id, length, tag], raw.length, [[32, 4, 0]]]), false);

  const at = 4 + src.readUInt32LE();
  const header = JSON.parse(src.subarray(4, at));
  const [layouts] = header;
  const bytes = src.subarray(at);
  const positions = layouts.filter(row => row.length === 5);
  assert.deepEqual(positions.map(row => row[4]), [255, 256]);
  for (const [field, value] of [[0, 20], [2, 0], [3, 2], [4, -1], [4, 1.5], [4, positions[0][2]]]) {
    const bad = structuredClone(header);
    bad[0].find(row => row.length === 5)[field] = value;
    assert.equal(decodeModelBody(payload(bad, bytes), raw.length, true), undefined);
  }
  // Each table starts with whole vertex references, then one position
  // reference per unique vertex. A 16-bit distance has a separate high plane.
  let offset = 0;
  for (const [width, count, unique, , n] of layouts) {
    if (unique) offset += count * (unique > 255 ? 2 : 1);
    if (!n) { offset += width * (unique || count); continue; }
    const plane = n > 255 ? unique : 0;
    for (const [index, value] of [[0, 1], [n - 1, 1], [n, 0]]) {
      const bad = Buffer.from(src);
      bad[at + offset + plane + index] = value;
      assert.equal(decodeModelBody(bad, raw.length, true), undefined);
    }
    offset += unique + plane + 12 * n + (width - 12) * unique;
  }

  globalThis.location = { search: '?sharedModels=1' };
  t.mock.method(globalThis, 'fetch', async name => new Response(read(name)));
  const { sharedModel } = await import('../client/src/common/sharedModels.ts?positions');
  assert.ok(raw.equals(await sharedModel(dir + file, true)));
  const rows = [file, 'older.glb'].map(name => {
    const data = read(dir + name);
    return [name, data.length, gzipSync(data).length];
  });
  function build() {
    const groups = [{ kind: 'monsters', id: 'monsters', dirs: [[dir, structuredClone(rows)]] }];
    const catalog = downloadCatalog(root);
    const modelList = catalog.modelList(join(root, 'assets-index.json'), groups);
    return { modelList, variants: catalog.variants, groups };
  }
  const index = build();
  const graph = JSON.parse(gunzipSync(read('models-index-' + index.modelList[0] + '.bin')));
  assert.equal(graph[0], 'models-v3');
  assert.ok(await expandModels(index, './assets-index.json'));
  assert.equal(downloadPlan(index, index.groups, preferences(true, true, true), () => false).models.size, 2);

  // Removing the tag must disqualify just the position model. The older
  // sibling remains available through the earlier graph format.
  entry[1].pop();
  writeFileSync(join(root, manifest), JSON.stringify(entries));
  const stale = build();
  assert.equal(JSON.parse(gunzipSync(read('models-index-' + stale.modelList[0] + '.bin')))[0], 'models-v2');
  assert.ok(await expandModels(stale, './assets-index.json'));
  const [rejected, accepted] = stale.groups[0].dirs[0][1];
  assert.equal(rejected[3], undefined);
  assert.ok(Array.isArray(accepted[3]));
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

test('v4 predicts animation metadata with or without XYZ and keeps v2 and v3 siblings readable', async t => {
  const temp = mkdtempSync('./model-predictions-');
  t.after(() => { rmSync(temp, { recursive: true, force: true }); delete globalThis.location; });
  execFileSync('python3', ['-B', '-c', [
    'import sys, models',
    'from pathlib import Path',
    'sys.path.insert(0, "tests")',
    'import test_model_codec as m',
    'folder = Path(sys.argv[1]) / "public/game-assets/Monster"',
    'folder.mkdir(parents=True)',
    'for i in range(4):',
    '    data = m.model(0, positions=bool(i & 1), predictions=bool(i & 2))',
    '    (folder / f"{i}.glb").write_bytes(data)',
    'models.pack_models(sys.argv[1])',
  ].join('\n'), join(process.cwd(), temp)], { cwd: fileURLToPath(new URL('../', import.meta.url)) });

  const root = join(temp, 'public');
  const dir = './game-assets/Monster/';
  const read = name => readFileSync(join(root, name));
  const manifest = 'munew-models/Monster.json';
  const entries = JSON.parse(read(manifest));
  globalThis.location = { search: '?sharedModels=1' };
  t.mock.method(globalThis, 'fetch', async path => new Response(read(path)));
  const { sharedModel } = await import('../client/src/common/sharedModels.ts?predictions');
  const rows = [];
  for (const [i, tag] of [undefined, 'xyz', 'pred', 'pred'].entries()) {
    const name = i + '.glb';
    const raw = read(dir + name);
    rows.push([name, raw.length, gzipSync(raw).length]);
    const entry = entries[name];
    assert.ok(valid(entry));
    assert.equal(entry[1][2], tag);
    const src = gunzipSync(read('munew-models/' + entry[1][0] + '.bin'));
    assert.ok(raw.equals(restoreModel(entry, src, [])));
    assert.ok(raw.equals(await sharedModel(dir + name, true)));
    if (tag !== 'pred') {
      assert.equal(decodeModelBody(src, raw.length, 'pred'), undefined);
      continue;
    }
    for (const old of [true, false]) assert.equal(decodeModelBody(src, raw.length, old), undefined);
    const at = 4 + src.readUInt32LE();
    const header = JSON.parse(src.subarray(4, at));
    assert.equal(header[0].some(row => row.length === 5), !!(i & 1));
    const bytes = src.subarray(at);
    for (const [kind, field, value] of [
      [-2, 1, 65536], [-2, 2, -1], [-2, 3, 0], [-2, 4, 8388608], [-2, 5, 131072],
      [-3, 1, -1], [-3, 2, -1], [-3, 2, 65536], [-3, 3, 65535], [-3, 3, 1.5],
    ]) {
      const bad = structuredClone(header);
      bad[1].find(sig => sig[0] === kind)[field] = value;
      assert.equal(decodeModelBody(payload(bad, bytes), raw.length, 'pred'), undefined);
    }
  }

  async function check(version, count) {
    const groups = [{ kind: 'monsters', id: 'monsters', dirs: [[dir, structuredClone(rows)]] }];
    const catalog = downloadCatalog(root);
    const modelList = catalog.modelList(join(root, 'assets-index.json'), groups);
    const index = { modelList, variants: catalog.variants, groups };
    const graph = JSON.parse(gunzipSync(read('models-index-' + modelList[0] + '.bin')));
    assert.equal(graph[0], version);
    assert.ok(await expandModels(index, './assets-index.json'));
    const plan = downloadPlan(index, groups, preferences(true, true, true), () => false);
    assert.equal(plan.models.size, count);
  }
  await check('models-v4', 4);
  // A legacy tag on either predicted stream must exclude it from preloading.
  entries['2.glb'][1].pop();
  entries['3.glb'][1][2] = 'xyz';
  writeFileSync(join(root, manifest), JSON.stringify(entries));
  await check('models-v3', 2);
});
