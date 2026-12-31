// Exercise the installed readiness system with a fake frame clock. A map
// request can advance mapIndex long before a replacement mesh exists.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { stripTypeScriptTypes } from 'node:module';

const file = resolve(process.argv[2] || 'runtime/client', 'src/ecs/systems/sceneReadySystem.ts');
const logic = stripTypeScriptTypes(readFileSync(file, 'utf8'), { mode: 'transform' })
  .replace(/^import .*;$/gm, '').replace('export const SceneReadySystem', 'const SceneReadySystem');

function setup() {
  const handlers = {};
  const world = { mapIndex: 0, terrain: { map: 0 }, with: () => [], scene: { isReady: () => true } };
  const store = {
    sceneLoading: true, progress: 0, uiState: 'world', ready: true,
    setSceneLoading(loading) { this.sceneLoading = loading; },
    setLoadingProgress(value) { this.progress = value; },
  };
  const deps = {
    Store: store, UIState: { World: 'world' }, isStaged: () => store.ready,
    sceneHeld: () => false, packRepaintsPending: () => 0, console: { warn() {} },
    onWorldEvent: (_, event, handler) => { handlers[event] = handler; },
  };
  const factory = Function(...Object.keys(deps), logic + '\nreturn SceneReadySystem;')(...Object.values(deps));
  const system = factory(world);
  function tick(seconds) {
    for (let frame = 0; frame < 60 * seconds; frame++) system.update(1 / 60);
  }
  handlers.warpCompleted({ map: 0 });
  world.mapIndex = 1;
  handlers.requestWarp({ map: 1 });
  return { world, store, handlers, tick };
}

for (const terrain of [null, { map: 0 }]) {
  test('no false finish after 30s with ' + (terrain ? 'the old terrain' : 'no terrain'), () => {
    const { world, store, handlers, tick } = setup();
    world.terrain = terrain;
    tick(31);
    assert.equal(store.sceneLoading, true);
    assert.ok(store.progress > 0 && store.progress <= 0.35);
    handlers.warpCompleted({ map: 0 });
    tick(1);
    assert.equal(store.sceneLoading, true);
    world.terrain = { map: 1 };
    store.ready = false;
    handlers.warpCompleted({ map: 1 });
    tick(1);
    assert.equal(store.sceneLoading, true);
    store.ready = true;
    tick(1);
    assert.equal(store.sceneLoading, false);
    assert.equal(store.progress, 1);
  });
}

test('optional actors can still time out on installed terrain', () => {
  const { world, store, handlers, tick } = setup();
  world.terrain = { map: 1 };
  store.ready = false;
  handlers.warpCompleted({ map: 1 });
  tick(1);
  assert.equal(store.sceneLoading, true);
  tick(10);
  assert.equal(store.sceneLoading, false);
  assert.equal(store.progress, 1);
});

test('a completion just before 30s leaves time to stage the hero', () => {
  const { world, store, handlers, tick } = setup();
  tick(29.9);
  world.terrain = { map: 1 };
  store.ready = false;
  handlers.warpCompleted({ map: 1 });
  tick(0.5);
  assert.equal(store.sceneLoading, true);
  store.ready = true;
  tick(0.5);
  assert.equal(store.sceneLoading, false);
});
