import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

let serial = 0;
const recipe = {
  name: 'wind', texture: 'proc:streak', noise: {}, capacity: 100,
  box: [{}, {}], direction: [{}, {}], power: [1, 2], life: [1, 3],
  size: [3, 4], colour: [{}, {}], rate: 6,
};

async function setup(t) {
  const moduleURL = new URL('../client/src/common/ambientParticles.ts?' + ++serial, import.meta.url);
  class Texture {
    constructor(name, size, scene) { this.scene = scene; this.size = size; }
    getScene() { return this.scene; }
    onDisposeObservable = { addOnce: fn => { this.onDispose = fn; } };
    dispose() { assert.ok(!this.disposed); this.disposed = true; this.onDispose?.(); }
    static CreateRGBATexture(data, width, height, scene) { return new Texture('raw', width, scene); }
  }
  class System {
    constructor(name, options) { this.capacity = options.capacity ?? options; }
    start() {}
    dispose(textures) { assert.equal(textures, false); assert.ok(!this.disposed); this.disposed = true; }
  }
  const fixture = {
    Texture, RawTexture: Texture, NoiseProceduralTexture: Texture, Vector3: { Zero: () => ({}) },
    Color4: class {}, ParticleSystem: System, GPUParticleSystem: class extends System { static IsSupported = true; },
    clipToRoom() {}, loadEffectTexture: target => target.pending,
  };
  const key = 'ambientFixture';
  globalThis[key] = fixture;
  const url = 'data:text/javascript,' + encodeURIComponent('export const {' + Object.keys(fixture) + '} = globalThis.' + key);
  const hooks = registerHooks({ resolve(name, context, next) {
    return context.parentURL === moduleURL.href ? { url, shortCircuit: true } : next(name, context);
  } });
  t.after(() => { hooks.deregister(); delete globalThis[key]; });
  const { createAmbientSystem } = await import(moduleURL.href);
  return { create: (scene, custom) => createAmbientSystem(scene, custom ?? recipe, { clone: () => ({}) }) };
}

function scene(caps = { supportTransformFeedbacks: true }) {
  let id = 0;
  return {
    getUniqueId: () => ++id, getEngine: () => ({ getCaps: () => caps }),
    onDisposeObservable: { addOnce() {} },
  };
}

test('one live noise texture per scene, retired after the final weather system drains', async t => {
  const { create } = await setup(t);
  const a = scene(), b = scene();
  const first = create(a), other = create(b), second = create(a);
  const noise = first.system.noiseTexture;
  assert.equal(noise, second.system.noiseTexture);
  assert.notEqual(noise, other.system.noiseTexture);
  assert.equal(first.system.particleTexture, second.system.particleTexture);
  assert.notEqual(first.system.particleTexture, other.system.particleTexture);
  first.dispose();
  first.dispose();
  assert.ok(!noise.disposed);
  second.dispose();
  assert.equal(noise.disposed, true);
  assert.ok(!other.system.noiseTexture.disposed);
  other.dispose();
  for (let i = 0; i < 32; i++) {
    const current = create(a);
    assert.ok(!current.system.noiseTexture.disposed);
    current.dispose();
    assert.equal(current.system.noiseTexture.disposed, true);
  }
});

test('selects the actual scene engine and keeps the CPU fallback and both GPU paths', async t => {
  const { create } = await setup(t);
  for (const [caps, expected] of [[{}, false], [{ supportComputeShaders: true }, true],
    [{ supportTransformFeedbacks: true }, true], [{}, false]]) {
    const active = create(scene(caps));
    assert.equal(active.gpu, expected);
    assert.equal(active.system.capacity, expected ? 100 : 35);
    active.dispose();
  }
});

test('late texture success or rejection cannot update a retired system', async t => {
  const { create } = await setup(t);
  for (const fail of [false, true]) {
    const target = scene();
    const pending = Promise.withResolvers();
    target.pending = pending.promise;
    const system = create(target, { ...recipe, noise: null, texture: 'snow' });
    system.dispose();
    if (fail) pending.reject(Error('late')); else pending.resolve({});
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(system.system.particleTexture, undefined);
  }
});
