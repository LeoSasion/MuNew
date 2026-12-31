import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

// The real simulation is exercised with a single hardware light slot.
test('a late scene disposal cannot drop the new pool, and active disposal retires both light layers', async t => {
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
    specularLightScale: () => 0, dynamicLightGain: () => 1, pointLightBudget: () => 1,
    devQueryNumber: () => null, lookDirector: () => null,
    TERRAIN_SIZE: 256, TERRAIN_INDEX() {}, TERRAIN_INDEX_REPEAT() {}, Texture: {},
    RawTexture: { CreateRGBATexture(data, w, h, owner) {
      let notify;
      return {
        getScene: () => owner, onDisposeObservable: { addOnce(fn) { notify = fn; } },
        dispose: () => notify?.(), update() {},
      };
    } },
  };
  const points = new URL('../client/src/common/pointLightPool.ts', import.meta.url);
  const terrain = new URL('./terrainDynamicLight.ts', points);
  globalThis.lightFixture = fixture;
  const stubs = 'data:text/javascript,' + encodeURIComponent(
    'export const {' + Object.keys(fixture) + '} = globalThis.lightFixture');
  const hooks = registerHooks({ resolve(name, ctx, next) {
    if (ctx.parentURL !== points.href && ctx.parentURL !== terrain.href) return next(name, ctx);
    return { url: name === './terrainDynamicLight' ? terrain.href : stubs, shortCircuit: true };
  } });
  t.after(() => { delete globalThis.lightFixture; hooks.deregister(); });
  const lights = await import(points.href), field = await import(terrain.href);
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
