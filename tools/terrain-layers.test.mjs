import assert from 'node:assert/strict';
import { test } from 'node:test';
import { layerPlan, readTerrainInputs, startTerrainInputs } from '../client/src/libs/mu/terrainLayers.ts';

const names = ['att', 'height', 'map', 'light', 'obj', 'rock', 'grass', 'water', 'rock', 'snow']
  .map(file => 'World4/' + file);
const cells = Array(16).fill(1);
cells[0] = 4;
cells[15] = 2;
const data = [cells, { snow: 'rock' }];
const plan = layerPlan(names, data, { x: 10, y: 20 });
const mapping = () => ({
  layer1: new Uint8Array(65536), layer2: new Uint8Array(65536).fill(255),
});

test('bulk parsing and full tile slots can finish before light arrives', async () => {
  const light = Promise.withResolvers(), parsed = Promise.withResolvers();
  const { core, tiles } = startTerrainInputs(names, async file =>
    file === names[3] ? light.promise : Uint8Array.of(names.indexOf(file)),
  async () => { parsed.resolve(); return mapping(); });
  await parsed.promise;
  assert.deepEqual((await tiles).map(b => b[0]), [5, 6, 7, 5, 9]);
  light.resolve(Uint8Array.of(3));
  assert.equal((await core).terrainLightBytes[0], 3);
});

test('priority alone needs one subscription per URL and no mapping barrier', async () => {
  const parsed = Promise.withResolvers(), seen = [], uses = [];
  const priority = layerPlan(names, [cells, {}], { x: 10, y: 20 });
  const { core, tiles } = startTerrainInputs(names, file => {
    const bytes = Promise.resolve(Uint8Array.of(names.indexOf(file)));
    if (names.indexOf(file) >= 5) {
      seen.push(file);
      bytes.then = function (...args) { uses.push(file); return Promise.prototype.then.apply(this, args); };
    }
    return bytes;
  }, () => parsed.promise, Promise.resolve(priority));
  assert.deepEqual((await tiles).map(b => b[0]), [5, 6, 7, 5, 9]);
  assert.deepEqual(seen, priority.order);
  assert.deepEqual(uses, priority.order);
  parsed.resolve(mapping());
  await core;
});

test('concurrent tile failures report the highest priority failure first', async () => {
  const priority = layerPlan(names, [cells, {}], { x: 10, y: 20 });
  await assert.rejects(readTerrainInputs(names, async file => {
    if (names.indexOf(file) >= 5) throw Error(file);
    return Uint8Array.of(0);
  }, async () => mapping(), Promise.resolve(priority)), { message: names[7] });
});

test('lighting inputs do not wait for a slow tile even when a substitution needs verification', async () => {
  const slow = Promise.withResolvers();
  const bulk = mapping();
  const { core, tiles } = startTerrainInputs(names, async file =>
    file === names[5] ? slow.promise : Uint8Array.of(names.indexOf(file)), async () => bulk, Promise.resolve(plan));
  assert.equal((await core).bulk, bulk);
  slow.resolve(Uint8Array.of(5));
  assert.deepEqual((await tiles).map(b => b[0]), [5, 6, 7, 5, 5]);
});

test('a stale hint starts the missing original before unrelated reads complete', async () => {
  const slow = Promise.withResolvers(), requested = Promise.withResolvers();
  const bulk = mapping();
  bulk.layer1[0] = 4;
  const { core, tiles } = startTerrainInputs(names, async file => {
    if (file === names[5]) return slow.promise;
    if (file === names[9]) requested.resolve();
    return Uint8Array.of(names.indexOf(file));
  }, async () => bulk, Promise.resolve(plan));
  await Promise.all([core, requested.promise]);
  slow.resolve(Uint8Array.of(5));
  assert.equal((await tiles)[4][0], 9);
});

test('landing region changes priority, never the slot layout or requested area', () => {
  assert.deepEqual(plan.order, [names[7], names[5], names[6]]);
  assert.deepEqual(layerPlan(names, data, { x: 255, y: 255 }).order, [names[6], names[5], names[7]]);
  assert.deepEqual(plan.aliases, [0, 1, 2, 3, 0]);
  assert.deepEqual(layerPlan(names, data, { x: NaN, y: 0 }), layerPlan(names, data));
});

test('bad aliases, unsupported masks or untrusted paths cannot suppress a used tile', () => {
  for (const value of [null, [], [cells, null], [cells, { rock: 'grass' }],
    [cells, { snow: '../../secret' }], [cells, { snow: 'water', water: 'snow' }],
    [[1], {}], [Array(16).fill(-1), {}], [Array(16).fill(0), {}], [Array(16).fill(32), {}]])
    assert.equal(layerPlan(names, value), undefined);
});

test('core and catalog overlap, shared URLs read once, return bytes in original slots', async () => {
  const seen = [];
  const hint = Promise.withResolvers();
  const bulk = mapping();
  bulk.layer2[0] = 2;
  const task = readTerrainInputs(names, async (file, files) => {
    assert.deepEqual(files, new Set(names));
    seen.push(file);
    return Uint8Array.of(names.indexOf(file));
  }, async (...values) => {
    assert.deepEqual(values.map(v => v[0]), [1, 0, 2, 4]);
    return bulk;
  }, hint.promise);
  assert.deepEqual(seen, names.slice(0, 5));
  hint.resolve(plan);
  const result = await task;
  assert.equal(result.bulk, bulk);
  assert.equal(result.terrainLightBytes[0], 3);
  assert.deepEqual(seen, names.slice(0, 5).concat(plan.order));
  assert.deepEqual(result.tileBytes.map(v => v[0]), [5, 6, 7, 5, 5]);
});

for (const reason of ['layer1', 'layer2', 'short', 'old', 'failed']) {
  test('restore omitted files before committing when map or index is ' + reason, async () => {
    const bulk = mapping();
    if (reason === 'short') bulk.layer2 = new Uint8Array(8);
    if (reason in bulk) bulk[reason][65535] = 4;
    const hint = reason === 'failed' ? Promise.reject(Error('offline')) :
      reason === 'old' ? undefined : Promise.resolve(plan);
    const seen = [];
    const result = await readTerrainInputs(names, async file => {
      seen.push(file);
      return Uint8Array.of(names.indexOf(file));
    }, async () => bulk, hint);
    assert.deepEqual(result.tileBytes.map(v => v[0]), [5, 6, 7, 5, 9]);
    assert.equal(seen.length, new Set(names).size);
  });
}

test('a missing tile on fallback rejects the warp instead of displaying the substitute', async () => {
  const bulk = mapping();
  bulk.layer2[123] = 4;
  await assert.rejects(readTerrainInputs(names, async file => {
    if (file === names[9]) throw Error('missing snow');
    return new Uint8Array();
  }, async () => bulk, Promise.resolve(plan)), /missing snow/);
});
