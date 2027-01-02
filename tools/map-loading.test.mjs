// Run the actual warp queue against a controllable, headless terrain loader.
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { roomObjects } from '../client/src/libs/mu/sceneLoading.ts';

const loader = new URL('../client/src/libs/mu/loadMapIntoScene.ts', import.meta.url);
let serial = 0;
async function setup(t, shared = false) {
  const builds = [], disposed = [], released = [], notices = [], rooms = [], streams = [];
  const primes = [];
  const noop = () => {};
  const system = { reset: noop };
  const world = {
    mapIndex: 55, scene: { isDisposed: false }, with: () => [],
    playerEntity: { transform: { pos: {} }, pathfinding: {} },
  };
  const controls = {
    async prepare() {},
    async build() {},
    async create() {},
    onFailure: noop,
    loading: true, uiState: 'world', held: false, staged: true,
  };
  const dependencies = {
    ENUM_WORLD: { WD_55LOGINSCENE: 55, WD_10ICARUS: 10 },
    UIState: { World: 'world' }, isStaged: () => controls.staged, sceneHeld: () => controls.held,
    Store: {
      get uiState() { return controls.uiState; },
      syncPlayerAppearance: noop,
      setSceneLoading(value) { controls.loading = value; },
      setWarpStalled(value) { controls.stalled = value; },
      get isLoading() { return controls.loading; },
    },
    EventBus: { emit(event, { map }) {
      notices.push([event, map]);
      if (event === 'warpFailed') controls.onFailure();
    } },
    maps: { reset: noop, spawn: () => ({ x: 4, y: 7 }), async create({ mapIndex }) {
      rooms.push(roomObjects(mapIndex));
      await controls.create(mapIndex);
    } },
    async prepareTerrain(_, map, pos, signal) {
      await controls.prepare(map, signal);
      return { map };
    },
    async getTerrainData(_, map) {
      builds.push(map);
      await controls.build(map);
      return {
        objects: [], terrain: { map, dispose: () => disposed.push(map) },
        RequestTerrainHeight: () => 2,
      };
    },
    disposePreparedTerrain: terrain => released.push(terrain.map),
    lookDirector: noop, assetWorldNum: Number, rememberWorld: noop,
    weather: system, lighting: system, effects: system, events: system,
    skills: system, combat: system, quests: system, sound: system,
    disposeGrassField: noop, disposePropBatches: noop, disposeEffectLights: noop,
    disposeEffectParticles: noop, resetTerrainMask: noop, setShadowWorld: noop,
    evictWorldMinimaps: noop, prefetchWorldMinimap: noop, evictContainers: noop, trimActorModels: noop, clearSigns: noop,
    sharedModelsEnabled: shared, warmModelCatalog: noop, gameVersion: { data: { assets: './game-assets/' } },
    primeMapBody: async (world, type) => [world, type],
    applyMapObjectFixups: noop, propBatchingActive: () => true,
    streamMapProps: (_, warm, prime) => { streams.push(warm); primes.push(prime); }, DISABLE_OBJECTS_LOADING: false,
    addPropToBatch: noop, propBatchExclusion: noop, propTypeCarriesLight: noop,
    Vector3: noop, MapTileObject: noop, LightCarrier: noop, toRadians: noop,
  };
  const key = 'mapFixture' + ++serial;
  globalThis[key] = dependencies;
  const url = 'data:text/javascript,' + encodeURIComponent(
    'export const {' + Object.keys(dependencies).join(',') + '} = globalThis.' + key);
  const hooks = registerHooks({ resolve(specifier, context, next) {
    if (context.parentURL !== loader.href + '?' + key) return next(specifier, context);
    if (specifier === './sceneLoading') return next('./sceneLoading.ts', context);
    return { url, shortCircuit: true };
  } });
  t.after(() => { hooks.deregister(); delete globalThis[key]; });
  const { canWarpInPlace, loadMapIntoScene } = await import(loader.href + '?' + key);
  const warp = (map, pos) => loadMapIntoScene(world, map, pos);
  return { world, warp, canWarpInPlace, controls, builds, disposed, released, notices, rooms, streams, primes, tile: dependencies.MapTileObject };
}

const flush = () => new Promise(resolve => setImmediate(resolve));

for (const dest of [0, 2]) {
  test('a stalled preparation cannot delay a superseding warp to ' + dest, async t => {
    const { world, warp, controls, builds, disposed, released, notices } = await setup(t);
    await warp(0);
    const gate = Promise.withResolvers();
    let first;
    controls.prepare = async (map, signal) => {
      if (map === 1) { first = signal; await gate.promise; }
    };
    const obsolete = warp(1);
    await flush();
    const current = warp(dest, { x: 17, y: 4 });
    await flush();
    assert.equal(first.aborted, true);
    assert.deepEqual(notices, [['warpCompleted', 0], ['warpCompleted', dest]]);
    assert.deepEqual(builds, dest === 0 ? [0] : [0, 2]);
    assert.deepEqual(disposed, dest === 0 ? [] : [0]);
    gate.resolve();
    await Promise.all([obsolete, current]);
    await flush();
    assert.deepEqual(released, [1]);
    assert.equal(world.terrain.mesh.map, dest);
    assert.deepEqual(world.playerEntity.transform.pos, { x: 17, y: 2, z: 4 });
    assert.equal(notices.length, 2);
  });
}

test('only one stale preparation drains and a late error never retries or installs', async t => {
  const { warp, controls, builds, released, notices } = await setup(t);
  const gates = [Promise.withResolvers(), Promise.withResolvers()];
  const started = [];
  controls.prepare = async (map, signal) => {
    started.push([map, signal]);
    await gates[map]?.promise;
  };
  const tasks = [];
  for (const map of [0, 1, 2, 3]) {
    tasks.push(warp(map));
    await flush();
  }
  assert.deepEqual(started.map(([map]) => map), [0, 1]);
  assert.ok(started.every(([, signal]) => signal.aborted));
  gates[0].reject(Error('abandoned request'));
  await flush();
  assert.deepEqual(started.map(([map]) => map), [0, 1, 3]);
  assert.deepEqual(notices, [['warpCompleted', 3]]);
  gates[1].resolve();
  await Promise.all(tasks);
  await flush();
  assert.deepEqual(released, [1]);
  assert.deepEqual(builds, [3]);
  assert.deepEqual(notices, [['warpCompleted', 3]]);
});

test('disposing a scene cancels preparation and releases its eventual result', async t => {
  const { world, warp, controls, builds, released, notices } = await setup(t);
  let cancel, signal;
  world.scene.onDisposeObservable = {
    addOnce(fn) { return cancel = fn; },
    remove(fn) { assert.equal(fn, cancel); cancel = undefined; },
  };
  const gate = Promise.withResolvers();
  controls.prepare = async (_, token) => { signal = token; await gate.promise; };
  const task = warp(2);
  await flush();
  world.scene.isDisposed = true;
  cancel();
  await task;
  assert.equal(cancel, undefined);
  assert.equal(signal.aborted, true);
  gate.resolve();
  await flush();
  assert.deepEqual(released, [2]);
  assert.deepEqual(builds, []);
  assert.deepEqual(notices, []);
});

test('a rapid return during terrain construction restores the old map and releases both meshes once', async t => {
  const { world, warp, controls, builds, disposed, notices, rooms, streams } = await setup(t);
  await warp(0);
  let returned;
  controls.build = async map => { if (map === 1) returned = warp(0, { x: 20, y: 30 }); };
  await warp(1);
  await returned;
  assert.deepEqual(builds, [0, 1, 0]);
  assert.deepEqual(disposed, [0, 1]);
  assert.deepEqual(notices, [['warpCompleted', 0], ['warpCompleted', 0]]);
  assert.deepEqual(rooms, [[], []]);
  assert.equal(roomObjects(0), undefined);
  assert.equal(world.terrain.mesh.map, 0);
  assert.deepEqual(world.playerEntity.transform.pos, { x: 20, y: 2, z: 30 });
  assert.equal(streams.length, 2);
  assert.equal(streams[1](), false);
  controls.loading = false;
  assert.equal(streams[1](), true);
  await warp(0);
  assert.deepEqual(builds, [0, 1, 0]);
});

test('a stale failure cannot move the hero, clear loading or retry over the next destination', async t => {
  for (const step of ['prepare', 'build', 'create']) {
    const { world, warp, controls, notices } = await setup(t);
    let next;
    controls[step] = async map => {
      if (map === 1) { next = warp(2); throw Error(step); }
    };
    await warp(1);
    await next;
    assert.deepEqual(notices, [['warpCompleted', 2]]);
    assert.equal(world.mapIndex, 2);
    assert.equal(world.terrain.mesh.map, 2);
    assert.equal(roomObjects(1), undefined);
  }
});

test('a retry after failed setup rebuilds the same map, a newer request supersedes the timer', async t => {
  const { controls, warp, notices, builds } = await setup(t);
  t.mock.method(console, 'error', () => {});
  t.mock.timers.enable({ apis: ['setTimeout'] });
  controls.create = async () => { throw Error('missing scene'); };
  await warp(1);
  assert.deepEqual(notices, [['warpFailed', 1]]);
  controls.create = async () => {};
  t.mock.timers.tick(400);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(builds, [1, 1]);
  assert.deepEqual(notices, [['warpFailed', 1], ['warpCompleted', 1]]);
  let back;
  controls.prepare = async () => { throw Error('offline'); };
  controls.onFailure = () => { back = warp(1); };
  await warp(2);
  await back;
  controls.prepare = async () => {};
  t.mock.timers.tick(400);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(builds, [1, 1]);
  assert.equal(notices.length, 4);
});

test('opt-out and scene disposal skip streaming and further loads', async t => {
  const { world, warp, streams, builds, notices } = await setup(t);
  globalThis.location = { search: '?streamProps=0' };
  t.after(() => { delete globalThis.location; });
  await warp(0);
  assert.equal(streams.length, 0);
  world.scene.isDisposed = true;
  await warp(1);
  assert.deepEqual(builds, [0]);
  assert.deepEqual(notices, [['warpCompleted', 0]]);
});

test('only the standard local scenery factory can prime a numbered body', async t => {
  const { warp, primes, tile } = await setup(t, true);
  await warp(2);
  assert.deepEqual(await primes[0](4, tile), [2, 4]);
  assert.equal(primes[0](4, class CustomTile {}), undefined);
  await warp(3);
  assert.deepEqual(await primes[1](4, tile), [3, 4]);
});

test('only a staged, committed same-map relocation can skip its loading cover', async t => {
  const { world, warp, controls, canWarpInPlace, builds, notices } = await setup(t);
  const can = () => canWarpInPlace(world, 0);
  assert.equal(can(), false);
  await warp(0);
  assert.equal(can(), false);
  controls.loading = false;
  assert.equal(can(), true);
  assert.equal(canWarpInPlace(world, 1), false);
  assert.equal(canWarpInPlace({ ...world }, 0), false);
  for (const [key, value] of [['uiState','characters'],['staged',false],['held',true]]) {
    const prev = controls[key];
    controls[key] = value;
    assert.equal(can(), false);
    controls[key] = prev;
  }
  world.playerEntity.modelObject = { LoadFailed: true };
  assert.equal(can(), false);
  world.playerEntity.modelObject = {};
  const second = warp(0, { x: 15, y: 17 });
  assert.equal(can(), false);
  await second;
  assert.ok(can());
  assert.deepEqual(builds, [0]);
  assert.deepEqual(notices, [['warpCompleted',0],['warpCompleted',0]]);
  assert.deepEqual(world.playerEntity.transform.pos, {x:15, y:2, z:17});
  controls.prepare = async () => { throw Error('unavailable'); };
  t.mock.method(console, 'error', () => {});
  t.mock.method(globalThis, 'setTimeout', () => {});
  await warp(2);
  assert.equal(can(), false);
  assert.equal(canWarpInPlace(world, 2), false);
});

test('a hung terrain read times out under cover and a late result cannot replace the retry', async t => {
  const { world, warp, controls, builds, notices, released } = await setup(t);
  await warp(0);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.mock.method(console, 'error', () => {});
  const gate = Promise.withResolvers();
  let signal;
  controls.prepare = async (_, s) => { signal = s; await gate.promise; };
  const first = warp(1, { x: 13, y: 22 });
  await flush();
  t.mock.timers.tick(29_999);
  assert.equal(signal.aborted, false);
  t.mock.timers.tick(1);
  await flush();
  assert.equal(signal.reason?.name, 'TimeoutError');
  await first;
  assert.equal(controls.loading, true);
  assert.equal(world.terrain.mesh.map, 0);
  assert.deepEqual(notices, [['warpCompleted', 0], ['warpFailed', 1]]);
  controls.prepare = async () => {};
  t.mock.timers.tick(400);
  await flush();
  assert.equal(controls.stalled, false);
  assert.equal(world.mapIndex, 1);
  assert.equal(world.terrain.mesh.map, 1);
  assert.deepEqual(world.playerEntity.transform.pos, { x: 13, y: 2, z: 22 });
  gate.resolve();
  await flush();
  assert.deepEqual(builds, [0, 1]);
  assert.deepEqual(released, [1]);
  assert.deepEqual(notices, [['warpCompleted', 0], ['warpFailed', 1], ['warpCompleted', 1]]);
});

test('exhausted retries keep interaction covered and offer a restart until a fresh warp', async t => {
  const { warp, controls, notices } = await setup(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.mock.method(console, 'error', () => {});
  controls.prepare = async () => { throw Error('unreachable'); };
  await warp(2);
  for (const ms of [400, 1200, 3000]) {
    assert.equal(controls.loading, true);
    t.mock.timers.tick(ms);
    await flush();
  }
  assert.deepEqual(notices, Array(4).fill(['warpFailed', 2]));
  assert.equal(controls.stalled, true);
  assert.equal(controls.loading, true);
  controls.prepare = async () => {};
  await warp(3);
  t.mock.timers.tick(60_000);
  assert.equal(controls.stalled, false);
  assert.equal(notices.length, 5);
  assert.deepEqual(notices.at(-1), ['warpCompleted', 3]);
});

test('a slow scene setup stays serialized and only the last request can report ready', async t => {
  const { warp, controls, notices } = await setup(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const gate = Promise.withResolvers();
  controls.create = async map => { if (map === 1) await gate.promise; };
  const first = warp(1);
  await flush();
  t.mock.timers.tick(30_000);
  assert.equal(controls.stalled, true);
  assert.equal(controls.loading, true);
  const second = warp(2);
  await flush();
  assert.deepEqual(notices, []);
  assert.equal(controls.stalled, false);
  gate.resolve();
  await Promise.all([first, second]);
  assert.deepEqual(notices, [['warpCompleted', 2]]);
});

test('an initial map id without terrain must still build before ready', async t => {
  const { warp, world, builds, notices } = await setup(t);
  await warp(world.mapIndex);
  assert.deepEqual(builds, [55]);
  assert.equal(world.terrain.mesh.map, 55);
  assert.deepEqual(notices, [['warpCompleted', 55]]);
});

test('a second timeout during cleanup never installs a late resolved preparation', async t => {
  const { warp, controls, builds, notices, released } = await setup(t);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  t.mock.method(console, 'error', () => {});
  const a = Promise.withResolvers(), b = Promise.withResolvers();
  controls.prepare = map => map === 1 ? a.promise : b.promise;
  const old = warp(1);
  await flush();
  const next = warp(2);
  await old;
  await flush();
  t.mock.timers.tick(30_000);
  assert.equal(controls.stalled, true);
  b.resolve();
  await next;
  assert.deepEqual(notices, [['warpFailed', 2]]);
  assert.deepEqual(builds, []);
  a.resolve();
  await flush();
  assert.deepEqual(released, [2, 1]);
});
