// Test the build index, picker, cache warmer and runtime with generated data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { attachUpdates, downloadCatalog } from '../client/tools/downloadCatalog.ts';
import { downloadPlan, preferences } from '../client/src/common/downloadPlan.ts';
import { expandModels, warmDownloads } from '../client/src/common/warmDownloads.ts';

const digest = data => createHash('sha256').update(data).digest('hex');
const indexUrl = './assets-index.json';
const folder = './munew-models/';
const model = n => './game-assets/Object' + n + '/tree.glb';

function fixture(t) {
  const root = mkdtempSync('./model-download-');
  t.after(() => { rmSync(root, { recursive: true, force: true }); delete globalThis.location; });
  const read = path => readFileSync(join(root, path));
  function write(path, data) {
    const file = join(root, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, data);
  }
  const image = Buffer.concat(Array.from({ length: 180 }, (_, i) => createHash('sha256').update(String(i)).digest()));
  const key = digest(image).slice(0, 32);
  const tile = folder + key + '.img';
  write(tile, image);
  const bodies = [], groups = [];
  for (const n of [1, 2]) {
    const raw = Buffer.alloc(image.length + 96);
    raw[2] = n;
    const packed = gzipSync(raw);
    const body = digest(packed).slice(0, 32);
    bodies.push(folder + body + '.bin');
    write(bodies.at(-1), packed);
    image.copy(raw, 64);
    const recipe = [digest(raw), body, raw.length, [[64, image.length, key]]];
    const gz = gzipSync(raw);
    write(model(n), raw);
    write(model(n) + '.gz', gz);
    const group = { kind: 'map', id: 'map:' + n,
      dirs: [['./game-assets/Object' + n + '/', [['tree.glb', raw.length, gz.length]]]] };
    // Include a second consumer to make a shared image worthwhile on each
    // individual map, not just in the two-map selection.
    const second = model(n).replace('tree', 'leaf');
    write(second, raw);
    write(second + '.gz', gz);
    const json = Buffer.from(JSON.stringify({ 'tree.glb': recipe, 'leaf.glb': recipe }));
    write(folder + 'Object' + n + '.json', n === 1 ? json : JSON.stringify({
      gzip: gzipSync(json).toString('base64'), size: json.length,
    }));
    group.dirs[0][1].push(['leaf.glb', raw.length, gz.length]);
    attachUpdates(root, join(root, indexUrl), group);
    groups.push(group);
  }
  function build() {
    const catalog = downloadCatalog(root);
    const modelList = catalog.modelList(join(root, indexUrl), groups);
    return { modelList, variants: catalog.variants, groups: structuredClone(groups) };
  }
  const index = build();
  const paths = [], cacheFiles = new Map(), offline = new Set();
  const cache = {
    match: async path => cacheFiles.has(path) ? new Response(cacheFiles.get(path)) : undefined,
    delete: async path => cacheFiles.delete(path),
    put: async (path, response) => cacheFiles.set(path, Buffer.from(await response.arrayBuffer())),
  };
  t.mock.method(globalThis, 'fetch', async path => {
    paths.push(path);
    if (offline.has(path)) throw Error('missing');
    return new Response(read(path));
  });
  globalThis.location = { search: '?sharedModels=1' };
  const plan = (data = index, opts = preferences(true, true, true), estimate = false) =>
    downloadPlan(data, data.groups, opts, () => false, { estimate });
  async function run(p, controller = new AbortController()) {
    let count = 0;
    const result = await warmDownloads(p, cache, controller.signal, 4, n => { count += n; });
    return { ...result, count };
  }
  return { build, index, paths, cacheFiles, read, write, plan, run, tile, bodies, offline };
}

test('shared model costs agree with the download, repeat requests and offline decoder', async t => {
  const { index, paths, cacheFiles, read, plan, run, tile } = fixture(t);
  assert.deepEqual(index.variants, []);
  assert.equal(plan().models.size, 0);
  assert.ok(await expandModels(index, indexUrl));
  const p = plan();
  assert.equal(p.models.size, 4);
  assert.equal(p.jobs.size, 3);
  assert.equal(p.catalogs.size, 2);
  assert.equal(plan(index, undefined, true).total, p.total);
  assert.equal([...p.costs.values()].reduce((a, b) => a + b) - p.total, read(tile).length);
  const result = await run(p);
  assert.equal(result.failed.size, 0);
  assert.equal(result.count, p.total);
  assert.equal(paths.filter(path => path === tile).length, 1);
  assert.ok(paths.every(path => !path.endsWith('.glb.gz')));
  assert.equal(paths.slice(1).reduce((n, path) => n + read(path).length, 0), p.total);
  const n = paths.length;
  await run(p);
  assert.equal(paths.length, n);
  t.mock.method(globalThis, 'fetch', async path => new Response(cacheFiles.get(path), {
    status: cacheFiles.has(path) ? 200 : 404,
  }));
  const { sharedModel } = await import('../client/src/common/sharedModels.ts?preloaded');
  for (const path of p.models.keys()) assert.ok(read(path).equals(await sharedModel(path)));
});

test('optional list is atomic on corruption and the original paths remain available', async t => {
  const { index, write, plan } = fixture(t);
  const before = structuredClone(index);
  write('models-index-' + index.modelList[0] + '.bin', 'broken');
  assert.equal(await expandModels(index, indexUrl), false);
  assert.deepEqual(index, before);
  assert.equal(plan().models.size, 0);
  assert.ok(plan().jobs.has(model(1) + '.gz'));
});

test('stale chunks and mismatched source GLBs do not enter the build index', async t => {
  const { build, bodies, read, write, plan, tile } = fixture(t);
  write(bodies[0], 'damaged');
  const raw = read(model(2));
  raw[0]++;
  write(model(2), raw);
  const index = build();
  assert.ok(await expandModels(index, indexUrl));
  const p = plan(index);
  assert.ok(p.jobs.has(model(1) + '.gz'));
  assert.ok(p.jobs.has(model(2) + '.gz'));
  write(tile, 'truncated');
  assert.equal(build().modelList, undefined);
});

test('small selections and unsupported hosts keep cheaper original downloads', async t => {
  const { plan, index } = fixture(t);
  assert.ok(await expandModels(index, indexUrl));
  assert.equal(plan(index, preferences(true, false, true)).models.size, 0);
  globalThis.location.search = '?sharedModels=1&nogz';
  assert.equal(plan().models.size, 0);
  globalThis.location.search = '?sharedModels=1';
  index.groups[0].dirs[0][1].forEach(row => { row[2] = 10; });
  assert.deepEqual([...plan().models.keys()], [model(2), model(2).replace('tree', 'leaf')]);
});

test('two missing pieces trigger one fallback per affected GLB and only fail the missing group', async t => {
  const { index, plan, run, paths, write, offline, tile, bodies, cacheFiles } = fixture(t);
  assert.ok(await expandModels(index, indexUrl));
  const p = plan();
  write(tile, Buffer.alloc(5760));
  offline.add(bodies[0]);
  offline.add(model(1) + '.gz');
  offline.add(model(1));
  const result = await run(p);
  assert.deepEqual([...result.incomplete], ['map:1']);
  assert.ok(result.failed.size && result.count < p.total);
  assert.equal(paths.filter(x => x === model(1) + '.gz').length, 1);
  assert.equal(paths.filter(x => x === model(1)).length, 1);
  assert.ok(cacheFiles.has(model(2) + '.gz'));
  assert.ok(!cacheFiles.has(tile));
});

test('a missing catalog leaves shared chunks usable on the other map and repairs stale fallback aliases', async t => {
  const { index, plan, run, paths, bodies, tile, cacheFiles, offline } = fixture(t);
  assert.ok(await expandModels(index, indexUrl));
  offline.add(folder + 'Object1.json');
  cacheFiles.set(model(2), Buffer.from('old'));
  cacheFiles.set(model(2) + '.gz', Buffer.from('stale'));
  const p = plan();
  const result = await run(p);
  assert.equal(result.failed.size, 0);
  assert.equal(result.count, p.total);
  assert.ok(!paths.includes(bodies[0]));
  assert.ok(cacheFiles.has(model(1) + '.gz'));
  assert.ok(cacheFiles.has(tile) && cacheFiles.has(bodies[1]));
  assert.ok(!cacheFiles.has(model(2)) && !cacheFiles.has(model(2) + '.gz'));
});

test('moving a verified original cache to shared mode skips model payloads and still repairs one stale GLB', async t => {
  const { index, plan, run, paths, cacheFiles, bodies, tile } = fixture(t);
  const original = plan();
  await run(original);
  assert.ok(await expandModels(index, indexUrl));
  const shared = plan();
  paths.length = 0;
  const full = await run(shared);
  assert.deepEqual(paths, []);
  assert.equal(full.count, shared.total);
  cacheFiles.set(model(1) + '.gz', Buffer.from('stale'));
  const partial = await run(shared);
  assert.equal(partial.count, shared.total);
  assert.deepEqual(paths.sort(), [folder + 'Object1.json', bodies[0], tile].sort());
  assert.ok(!cacheFiles.has(model(1) + '.gz'));
  assert.ok(cacheFiles.has(model(2) + '.gz'));
});
