import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PropRegions } from '../client/src/common/propRegions.ts';
import { withSceneObjects, roomObjects, warmSceneModels } from '../client/src/libs/mu/sceneLoading.ts';

function setup() {
  const regions = new PropRegions(32, 8);
  const starts = [];
  const pump = (x, z = 0, radius = 40, warm = true) => {
    regions.pump(x == null ? undefined : { x, z }, radius, warm, item => starts.push(item));
    return starts.splice(0);
  };
  return { regions, pump };
}

test('a type spanning many cells loads once, by the closest placement, after spawn', () => {
  const { regions: r, pump } = setup();
  r.add('shared', 63, 1);
  r.add('shared', 0, 1);
  r.add('edge', 1, 1);
  r.add('warm', 2, 1);
  r.add('far', 3, 1);
  assert.ok(r.blocking);
  assert.deepEqual(pump(0), ['shared', 'edge']);
  assert.deepEqual(pump(0), []);
  r.finish('shared');
  assert.deepEqual(pump(0), []);
  r.finish('edge');
  assert.equal(r.blocking, false);
  assert.deepEqual(pump(0, 0, 40, false), []);
  assert.deepEqual(pump(0), ['warm']);
  assert.equal(r.blocking, false);
  assert.deepEqual(pump(64, 0, 40, false), ['far']);
  assert.equal(r.active, 2);
  r.finish('far');
  assert.ok(r.blocking);
  r.finish('warm');
  assert.equal(r.blocking, false);
  assert.equal(r.waiting, 0);
});

test('foreground starts eight nearest first and reprioritises on teleport', () => {
  const { regions: r, pump } = setup();
  r.add('edge', 1, 1);
  for (let i = 0; i < 10; i++) r.add(i, 0, 1);
  r.add('new', 63, 1);
  const batch = pump(0);
  assert.deepEqual(batch, [0, 1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual(pump(250, 250), []);
  r.finish(0);
  assert.deepEqual(pump(250, 250), ['new']);
  r.finish('new');
  assert.equal(r.blocking, false);
  assert.equal(r.waiting, 3);
  for (const n of batch) r.finish(n);
  assert.deepEqual(pump(0), [8, 9, 'edge']);
  r.clear();
  r.finish(9);
  assert.equal(r.blocking, false);
  assert.equal(r.active, 0);
  assert.deepEqual(pump(0), []);
});

test('a cancelled waiting type never starts and removing the last type releases the scene hold', () => {
  const { regions, pump } = setup();
  regions.add('cancel', 0, 1);
  regions.finish('cancel');
  assert.equal(regions.blocking, false);
  for (let i = 0; i < 10; i++) regions.add(i, 0, 1);
  assert.deepEqual(pump(1), [0, 1, 2, 3, 4, 5, 6, 7]);
  regions.finish(8);
  regions.finish(0);
  assert.deepEqual(pump(1), [9]);
  for (let i = 0; i < 10; i++) regions.finish(i);
  assert.equal(regions.active, 0);
  assert.equal(regions.blocking, false);
});

test('shared cells are measured once per ranking and refreshed when crossing the map', t => {
  const { regions, pump } = setup();
  for (let i = 0; i < 80; i++) regions.add(i, 63, 1);
  const max = t.mock.method(Math, 'max');
  const distant = pump(0);
  const measured = max.mock.callCount();
  max.mock.restore();
  assert.deepEqual(distant, []);
  assert.equal(measured, 2);
  assert.deepEqual(pump(248, 248), [0, 1, 2, 3, 4, 5, 6, 7]);
});

test('background cap is two, never blocks entry and respects the data saver', () => {
  const { regions: r, pump } = setup();
  for (let i = 0; i < 4; i++) r.add(i, 16, 1);
  assert.deepEqual(pump(0, 0, 40, false), []);
  assert.equal(r.blocking, false);
  assert.deepEqual(pump(0), [0, 1]);
  r.finish(1);
  assert.deepEqual(pump(0), [2]);
  assert.deepEqual(pump(0, 32, 40, false), [3]);
  assert.ok(r.blocking);
});

test('radius changes, large placements and missing coordinates cannot leave scenery stranded', () => {
  const { regions: r, pump } = setup();
  r.add('large', 63, -3);
  r.add('invalid', 62, NaN);
  r.add('diagonal', 18, 1);
  r.add('far', 63, 1);
  assert.deepEqual(pump(0), ['large', 'invalid']);
  assert.deepEqual(pump(0, 0, 80), ['diagonal']);
  assert.deepEqual(pump(undefined), ['far']);
});

test('room creation sees the same placements only within the matching setup, including exceptions', async () => {
  const records = [{ id: 1, pos: { x: 100, y: 200, z: 300 } }];
  await withSceneObjects(0, records, async () => {
    await Promise.resolve();
    assert.equal(roomObjects(0), records);
    assert.equal(roomObjects(1), undefined);
  });
  assert.equal(roomObjects(0), undefined);
  await assert.rejects(withSceneObjects(1, records, async () => { throw Error('failed'); }), /failed/);
  assert.equal(roomObjects(1), undefined);
});

test('leaving login stops dispatch and progress from old scene workers', async () => {
  const progress = [], started = [];
  const gate = Promise.withResolvers();
  let current = true;
  const work = warmSceneModels(Array.from('abcdef'), async file => {
    started.push(file);
    await gate.promise;
  }, () => current, n => progress.push(n));
  assert.deepEqual(started, Array.from('abcd'));
  current = false;
  gate.resolve();
  await work;
  assert.equal(started.length, 4);
  assert.deepEqual(progress, [1 / 7]);
});

test('model warmup counts the object list, tolerates missing models and covers empty scenes', async () => {
  const progress = [];
  await warmSceneModels(['a', 'b', 'c', 'd', 'e'], async path => {
    if (path === 'c') throw Error('missing');
  }, () => true, n => progress.push(n));
  assert.deepEqual(progress, [1, 2, 3, 4, 5, 6].map(n => n / 6));
  await warmSceneModels([], assert.fail, () => true, n => assert.equal(n, 1));
  await warmSceneModels(['a'], assert.fail, () => false, assert.fail);
});

test('speculation holds two slots without delaying a nearby model or reviving an old scene', async () => {
  const r = new PropRegions(32, 8);
  const primed = [], active = [];
  const delays = Array.from({ length: 4 }, () => Promise.withResolvers());
  const pump = (x, allow = true) => r.pump({ x, z: 0 }, 40, allow, n => active.push(n),
    n => { primed.push(n); return delays[n].promise; });
  for (let n = 0; n < 4; n++) r.add(n, 2, 1);
  pump(0, false);
  assert.deepEqual(primed, []);
  pump(0);
  pump(0);
  assert.deepEqual(primed, [0, 1]);
  assert.equal(r.blocking, false);
  delays[0].resolve(true);
  await Promise.resolve();
  pump(0);
  assert.deepEqual(primed, [0, 1, 2]);
  assert.deepEqual(active, []);
  pump(70);
  assert.deepEqual(active, [0, 1, 2, 3]);
  assert.ok(r.blocking);
  r.clear();
  r.add(1, 2, 1);
  delays[1].resolve(false);
  delays[2].reject(Error('cancelled'));
  await Promise.resolve();
  pump(0);
  assert.deepEqual(primed, [0, 1, 2, 1]);
  assert.deepEqual(active, [0, 1, 2, 3]);
  await Promise.resolve();
  pump(0, false);
  assert.equal(r.blocking, false);
  pump(0);
  assert.deepEqual(active, [0, 1, 2, 3, 1]);
});

function heading(t) {
  let time = 0;
  t.mock.method(performance, 'now', () => time);
  const { regions, pump } = setup();
  // At (124, 128) the west cell is 60 units away, east is 68,
  // and the far cell is 100. Only the first two are in the warm band.
  regions.add('west', 33, 1);
  regions.add('east', 38, 1);
  regions.add('both', 33, 1);
  regions.add('both', 38, 1);
  regions.add('outside', 39, 1);
  return { regions, pump, step: ms => { time += ms; } };
}

test('motion ranks all eligible placements without admitting cells beyond the warm ring', t => {
  const { regions, pump, step } = heading(t);
  assert.deepEqual(pump(123, 128, 40, false), []);
  step(12);
  assert.deepEqual(pump(124, 128), ['both', 'west']);
  assert.equal(regions.blocking, false);
  regions.finish('west');
  regions.finish('both');
  assert.deepEqual(pump(124, 128), ['east']);
  assert.equal(regions.waiting, 1);
});

test('a reversal replaces the heading immediately and does not override save-data', t => {
  const { pump, step } = heading(t);
  pump(123, 128, 40, false);
  step(12);
  assert.deepEqual(pump(125, 128, 40, false), []);
  step(12);
  assert.deepEqual(pump(124, 128), ['west', 'both']);
});

test('stationary frames expire movement, even when camera orientation changes', t => {
  const { regions, pump, step } = heading(t);
  pump(123, 128, 40, false);
  step(16);
  pump(124, 128, 40, false);
  const starts = [];
  step(300);
  regions.pump({ x: 124, z: 128, yaw: Math.PI }, 40, true, item => starts.push(item));
  assert.deepEqual(starts, ['west', 'both']);
});

test('a throttled tick, teleport or cleared scene never projects a stale heading', t => {
  const { regions, pump, step } = heading(t);
  pump(123, 128, 40, false);
  step(500);
  assert.deepEqual(pump(124, 128), ['west', 'both']);
  regions.clear();
  regions.add('west', 33, 1);
  regions.add('east', 38, 1);
  step(16);
  assert.deepEqual(pump(125, 128), ['west', 'east']);
  regions.clear();
  regions.add('outside', 63, 1);
  pump(80, 128, 40, false);
  regions.add('west', 33, 1);
  regions.add('east', 38, 1);
  step(16);
  assert.deepEqual(pump(124, 128), ['west', 'east']);
});

test('heading leaves the near queue and its distance order alone', t => {
  const { regions, pump, step } = heading(t);
  pump(123, 128, 40, false);
  regions.add('near east', 37, 1);
  regions.add('near west', 34, 1);
  step(16);
  assert.deepEqual(pump(124, 128), ['near west', 'near east']);
  assert.equal(regions.blocking, true);
});

test('busy slots defer sorting until dispatch and honour movement while blocked', () => {
  const { regions, pump } = setup();
  for (let i = 0; i < 8; i++) regions.add(i, 0, 1);
  regions.add('near', 0, 1);
  regions.add('east', 2, 1);
  regions.add('background', 3, 1);
  regions.add('second', 3, 1);
  assert.deepEqual(pump(0), [0, 1, 2, 3, 4, 5, 6, 7]);
  const sort = Array.prototype.sort;
  let calls = 0;
  try {
    Array.prototype.sort = function (cmp) { calls++; return sort.call(this, cmp); };
    for (let x = 1; x <= 60; x++) pump(x);
  } finally {
    Array.prototype.sort = sort;
  }
  assert.equal(calls, 0);
  regions.finish(0);
  assert.deepEqual(pump(60), ['east']);
});
