import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

async function simulation(t, budget = 1) {
  const uploads = [];
  let indexes = 0;
  function scene() {
    let onDispose;
    return {
      getEngine: () => ({}),
      onDisposeObservable: {
        addOnce(fn) { onDispose = fn; },
        // Exercise a notification already queued when removal was requested.
        removeCallback(fn) { assert.equal(fn, onDispose); },
      },
      dispose() { onDispose?.(this); },
    };
  }
  const vector = () => ({ set() {} });
  const fixture = {
    Vector3: { Zero: vector }, Color3: { Black: vector }, PointLight: class {
      position = vector(); diffuse = vector();
      dispose() { this.disposed = true; }
    },
    GameOptions: { dynamicLights: true }, directLightGain: () => 1, pbrMaterialsOn: () => false,
    specularLightScale: () => 0, dynamicLightGain: () => 1, pointLightBudget: () => budget,
    devQueryNumber: () => null, lookDirector: () => null,
    TERRAIN_SIZE: 256, TERRAIN_INDEX(x, y) { indexes++; return y * 256 + x; },
    TERRAIN_INDEX_REPEAT(x, y) { return (y & 255) * 256 + (x & 255); }, Texture: {},
    RawTexture: { CreateRGBATexture(data, w, h, owner) {
      let notify;
      return {
        getScene: () => owner, onDisposeObservable: { addOnce(fn) { notify = fn; } },
        dispose: () => notify?.(), update(data) { uploads.push(data.slice()); },
      };
    } },
  };
  const points = new URL('../client/src/common/pointLightPool.ts', import.meta.url);
  const terrain = new URL('./terrainDynamicLight.ts', points);
  points.search = terrain.search = encodeURIComponent(t.name);
  globalThis.lightFixture = fixture;
  const stubs = 'data:text/javascript,' + encodeURIComponent(
    'export const {' + Object.keys(fixture) + '} = globalThis.lightFixture') + '#' + points.search;
  const hooks = registerHooks({ resolve(name, ctx, next) {
    if (ctx.parentURL !== points.href && ctx.parentURL !== terrain.href) return next(name, ctx);
    return { url: name === './terrainDynamicLight' ? terrain.href : stubs, shortCircuit: true };
  } });
  t.after(() => { delete globalThis.lightFixture; hooks.deregister(); });
  const lights = await import(points.href), field = await import(terrain.href);
  return { scene, lights, field, uploads, indexes: () => indexes, options: fixture.GameOptions };
}

// The real simulation is exercised with a single hardware light slot.
test('a late scene disposal cannot drop the new pool, and active disposal retires both light layers', async t => {
  const { scene, lights, field } = await simulation(t);
  const a = scene(), b = scene();
  const camera = { globalPosition: { x: 0, y: 0, z: 0 } };
  const emitter = () => ({ position: camera.globalPosition, color: () => ({ r: 1, g: 1, b: 1 }), instant: true });
  lights.initPointLightPool(a);
  lights.registerPointLightEmitter(emitter());
  lights.updatePointLightPool(16, camera);
  const old = lights.pointLightPoolLights()[0];
  assert.ok(old.intensity > 0);
  field.initTerrainDynamicLight(new Float32Array(256 * 256 * 3));
  lights.initPointLightPool(b);
  assert.equal(old.disposed, true);
  assert.equal(field.requestTerrainLight(1, 1, {}), false);
  lights.updatePointLightPool(32, camera);
  assert.equal(lights.pointLightPoolLights()[0].intensity, 0);
  const lamp = emitter();
  lights.registerPointLightEmitter({ ...lamp, terrain: { ...lamp, range: 5 } });
  field.initTerrainDynamicLight(new Float32Array(256 * 256 * 3));
  const texture = field.getTerrainLightTexture(b);
  texture.dispose();
  assert.notEqual(field.getTerrainLightTexture(b), texture);
  a.dispose();
  lights.updatePointLightPool(48, camera);
  assert.equal(lights.pointLightPoolHeldTerrain().size, 1);
  assert.equal(field.requestTerrainLight(1, 1, {}), true);
  b.dispose();
  assert.equal(lights.pointLightPoolLights().length, 0);
  assert.equal(lights.pointLightPoolGroundLights().length, 0);
  assert.equal(lights.pointLightPoolHeldTerrain().size, 0);
  assert.equal(field.requestTerrainLight(1, 1, {}), false);
});

test('a sub-tile move clears the trailing edge, including across the seam, without changing the public mask', async t => {
  const { field, scene, uploads } = await simulation(t);
  field.initTerrainDynamicLight(new Float32Array(256 * 256 * 3));
  field.getTerrainLightTexture(scene());
  field.writeTerrainOpenness(new Uint8Array(256 * 256).fill(43));
  const position = { x: 255.1, z: 4 };
  const off = field.registerTerrainLight({ position, range: 2, color: () => ({ r: 1, g: 0, b: 0 }) });
  const update = (enabled = true) => {
    field.updateTerrainDynamicLight(16, enabled);
    field.uploadTerrainLightDelta();
  };
  const red = (x, z) => {
    const i = (z * 256 + x) * 4;
    assert.equal(uploads.at(-1)[i + 3], 43);
    return uploads.at(-1)[i];
  };
  update();
  const version = field.terrainLightTouchedVersion();
  assert.ok(red(254, 5) > 0 && red(0, 4) > 0);
  position.x = 255.9;
  update();
  assert.equal(red(254, 5), 0);
  assert.equal(field.terrainLightTouchedVersion(), version);
  assert.ok(field.terrainLightTouchesSample(254, 5));
  update();
  assert.equal(uploads.length, 2);
  update(false);
  assert.equal(red(0, 4), 0);
  update();
  assert.ok(red(0, 4) > 0);
  position.x = 20;
  update();
  assert.equal(red(0, 4), 0);
  assert.ok(red(20, 4) > 0);
  off();
  field.uploadTerrainLightDelta();
  assert.equal(red(20, 4), 0);
});

test('a moving light cannot revive old footprints when tile marks wrap', async t => {
  const { field } = await simulation(t);
  field.initTerrainDynamicLight(new Float32Array(256 * 256 * 3));
  const position = { x: 0, z: 100 };
  field.registerTerrainLight({ position, range: 1, color: () => ({ r: 1, g: 0, b: 0 }) });
  for (let i = 0; i < 300; i++) {
    position.x = (i * 7) % 249;
    field.updateTerrainDynamicLight(i);
    assert.ok(field.terrainLightTouchesSample(position.x, 100));
    const old = (position.x + 242) % 249;
    assert.equal(field.terrainLightTouchesSample(old, 100), false);
    const out = {};
    field.requestTerrainLight(old, 100, out);
    assert.equal(out.x, 0);
    field.requestBodyTerrainLight(position.x, 100, out);
    assert.equal(out.x, .6);
  }
});

test('body exposure reuses the baked sample location and honours the pool share and negative bake', async t => {
  const { field, indexes } = await simulation(t);
  field.initTerrainDynamicLight(new Float32Array(256 * 256 * 3).fill(-.25));
  const lamp = { position: { x: 15, z: 27 }, range: 1, color: () => ({ r: 1, g: 0, b: 0 }) };
  field.registerTerrainLight(lamp);
  field.updateTerrainDynamicLight(16, true, new Map([[lamp, 1]]));
  const out = {};
  assert.ok(field.requestBodyTerrainLight(15.5, 27.5, out));
  assert.equal(indexes(), 1);
  assert.deepEqual(out, { x: .15, y: 0, z: 0 });
  assert.ok(field.requestTerrainLight(15, 27, out));
  assert.equal(out.x, 0);
  assert.ok(field.requestBodyTerrainLight(140, 60, out));
  assert.equal(out.x, 0);
  field.updateTerrainDynamicLight(32, false);
  assert.ok(field.requestBodyTerrainLight(15, 27, out));
  assert.equal(out.x, -.25);
  assert.equal(field.requestBodyTerrainLight(255, 254, out), false);
});

test('priority excludes lower-ranked candidates before reading positions and slots survive fades and restarts', async t => {
  const { lights, scene, options } = await simulation(t, 2);
  lights.initPointLightPool(scene());
  const position = { x: 0, y: 0, z: 0 };
  const lamp = { position, color: () => ({ r: 1, g: 1, b: 1 }), range: 1 };
  const terrain = [lamp, { ...lamp }, { ...lamp }, { ...lamp }];
  const add = (i, priority, instant = true) =>
    lights.registerPointLightEmitter({ ...lamp, priority, instant, terrain: terrain[i] });
  const step = t => {
    lights.updatePointLightPool(t, { target: position });
    return [...lights.pointLightPoolHeldTerrain().keys()].map(v => terrain.indexOf(v));
  };
  const drop = add(0, 3);
  add(1, 2);
  let reads = 0;
  lights.registerPointLightEmitter({ ...lamp, get position() { reads++; return position; }, terrain: terrain[2] });
  assert.deepEqual(step(16), [0, 1]);
  assert.equal(reads, 0);
  drop();
  assert.deepEqual(step(32), [0, 1]);
  assert.ok(reads > 0);
  assert.deepEqual(step(300), [0, 1]);
  assert.deepEqual(step(450), [2, 1]);
  add(3, 4);
  assert.deepEqual(step(466), [3, 1]);
  options.dynamicLights = false;
  assert.deepEqual(step(500), []);
  assert.deepEqual(step(1000), []);
  options.dynamicLights = true;
  assert.deepEqual(step(1016), [3, 1]);
});
