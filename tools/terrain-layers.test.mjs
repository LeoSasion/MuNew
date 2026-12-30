import assert from 'node:assert/strict';
import { test } from 'node:test';
import { layerPlan, readTerrainInputs } from '../client/src/libs/mu/terrainLayers.ts';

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
