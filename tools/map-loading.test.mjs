// Run the actual warp queue against a controllable, headless terrain loader.
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { roomObjects } from '../client/src/libs/mu/sceneLoading.ts';

const loader = new URL('../client/src/libs/mu/loadMapIntoScene.ts', import.meta.url);
let serial = 0;
async function setup(t) {
  const builds = [], disposed = [], notices = [], rooms = [], streams = [];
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
    loading: true,
  };
  const dependencies = {
    ENUM_WORLD: { WD_55LOGINSCENE: 55, WD_10ICARUS: 10 },
    Store: { syncPlayerAppearance: noop, setSceneLoading: noop, get isLoading() { return controls.loading; } },
    EventBus: { emit(event, { map }) {
      notices.push([event, map]);
      if (event === 'warpFailed') controls.onFailure();
    } },
    maps: { reset: noop, spawn: () => ({ x: 4, y: 7 }), async create({ mapIndex }) {
      rooms.push(roomObjects(mapIndex));
      await controls.create(mapIndex);
    } },
    prepareTerrain: (_, map) => controls.prepare(map),
    async getTerrainData(_, map) {
      builds.push(map);
      await controls.build(map);
      return {
        objects: [], terrain: { map, dispose: () => disposed.push(map) },
        RequestTerrainHeight: () => 2,
      };
    },
    disposePreparedTerrain: noop, lookDirector: noop, assetWorldNum: Number,
    weather: system, lighting: system, effects: system, events: system,
    skills: system, combat: system, quests: system, sound: system,
    disposeGrassField: noop, disposePropBatches: noop, disposeEffectLights: noop,
    disposeEffectParticles: noop, resetTerrainMask: noop, setShadowWorld: noop,
    evictWorldMinimaps: noop, prefetchWorldMinimap: noop, evictContainers: noop,
    sharedModelsEnabled: false, warmModelCatalog: noop, gameVersion: {},
    applyMapObjectFixups: noop, propBatchingActive: () => true,
    streamMapProps: (_, warm) => streams.push(warm), DISABLE_OBJECTS_LOADING: false,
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
  const { loadMapIntoScene } = await import(loader.href + '?' + key);
  const warp = (map, pos) => loadMapIntoScene(world, map, pos);
  return { world, warp, controls, builds, disposed, notices, rooms, streams };
}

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
  const timers = [];
  t.mock.method(globalThis, 'setTimeout', fn => timers.push(fn));
  controls.create = async () => { throw Error('missing scene'); };
  await warp(1);
  assert.equal(timers.length, 1);
  controls.create = async () => {};
  timers.shift()();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(builds, [1, 1]);
  assert.deepEqual(notices, [['warpFailed', 1], ['warpCompleted', 1]]);
  let back;
  controls.prepare = async () => { throw Error('offline'); };
  controls.onFailure = () => { back = warp(1); };
  await warp(2);
  await back;
  controls.prepare = async () => {};
  timers.shift()();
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
