// Run the real effect layers, LiveList, texture sheet owner and capability probe
// with in-memory Babylon objects. No renderer, network or asset files required.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';

const read = name => readFileSync(new URL('../client/src/effects/' + name + '.ts', import.meta.url), 'utf8');

class Vector3 {
  constructor(x = 0, y = 0, z = 0) { this.set(x, y, z); }
  set(x, y, z) { Object.assign(this, { x, y, z }); return this; }
  setAll(n) { return this.set(n, n, n); }
  copyFrom(v) { return this.set(v.x, v.y, v.z); }
}
class Color4 {
  constructor(...args) { this.set(...args); }
  set(r, g, b, a) { Object.assign(this, { r, g, b, a }); return this; }
  copyFrom(c) { return Object.assign(this, c); }
  clone() { return new Color4().copyFrom(this); }
}
const tier = { sparks: true, auraRate: 40, glow: 0, isAncient: true };
const colour = [1, .5, .25];

function runtime(director = null) {
  const stats = { loads: 0, visibility: 0, positions: 0, scales: 0 };
  const names = new Proxy({}, { get: (_, k) => k });
  class ParticleSystem {
    constructor(_, __, scene) { scene.particleSystems.push(this); }
    onDisposeObservable = { addOnce: f => this.release = f };
    start() { this.started = true; }
    dispose(textures) { assert.equal(textures, false); this.release(); this.release = null; }
  }
  const emit = kind => (scene, ...args) => {
    scene.events.push(JSON.stringify([kind, ...args]));
    return { stop() { scene.stopped++; } };
  };
  const deps = {
    lookDirector: () => director, EFFECT_RENDERING_GROUP: 1, keepDepthForEffects() {},
    Vector3, Color4, installSpriteLinearDecode() {}, Constants: {}, ScenePools: class {}, ParticleSystem,
    GPUParticleSystem: class extends ParticleSystem { static IsSupported = true; },
    effectTexture: scene => scene.pending, reportTextureError: assert.fail,
    hasDataFile() { stats.loads++; return true; }, effectJpeg: async () => new Blob(),
    SpriteManager: class {
      constructor(_, url, capacity, size, scene) { this.scene = scene; }
      onDisposeObservable = { addOnce: f => this.dispose = f };
    },
    Sprite: class {
      constructor(_, manager) { manager.scene.sprites.push(this); }
      position = new Vector3();
      color = new Color4();
      set isVisible(v) { this.visible = v; stats.visibility++; }
      dispose() { this.disposed = true; }
    },
    entityGone: e => e.gone, spriteLevel: (_, c) => c, fxNow: () => 1,
    bonePos: (_, bone, out) => out.set(bone, 0, 0),
    boneLocalPos(_, bone, v, out) { stats.positions++; return out.set(bone + v.x, v.y, v.z); },
    emitBurst: emit('particle'), spawnJoint: emit('joint'), spawnSprite: emit('sprite'),
    spawnRing: emit('ring'), spawnDebris: emit('debris'), additiveMaterial: (_, tex) => tex,
    acquireCard(scene, tex) {
      const scaling = new Vector3(1, 1, 1);
      scaling.set = (...v) => { stats.scales++; return Vector3.prototype.set.call(scaling, ...v); };
      const card = { tex, position: new Vector3(), scaling, rotation: new Vector3() };
      scene.cards.push(card);
      return card;
    },
    releaseCard(_, card) { card.released = (card.released ?? 0) + 1; },
    A: names, TEX: names, MODEL: names, ENUM_WORLD: names, RGBS: { white: colour, arc: colour },
    TILE_CM: 100, DEAD_HANDLE: { alive: false }, performance: { now: () => 1234 },
  };
  for (const tag of ['BODY_SMOKE', 'SAND_SMOKE', 'SAND_SMOKE_BURST', 'ENERGY_CHIPS', 'FIRE_PUFF', 'FLAME_LICK', 'HIT_SPARKS']) {
    deps[tag] = { tag, colour, colourEnd: [.1, .2, .3], size: 1 };
  }
  function load(name, symbols) {
    const code = stripTypeScriptTypes(read(name), { mode: 'transform' })
      .replace(/^import [^;]*;/gm, '').replace(/^export /gm, '');
    const module = Function(...Object.keys(deps), '{' + code + '\nreturn {' + symbols + '}}')(...Object.values(deps));
    Object.assign(deps, module);
  }
  load('core', 'LiveList,TICK,entityPos,inWindow');
  load('../common/effectSheets', 'EffectSheets');
  load('../common/effectLights', 'createEffectLight,createMovableFlare,disposeEffectLights');
  load('../common/ambientParticles', 'ambientGpuSupported');
  load('monsterGlow', 'glowMonster,monsterGlowLayer');
  load('monsterVisuals', 'visualMonster,monsterVisualsLayer,MONSTER_VISUALS');
  load('aura', 'auraLayer');
  load('itemAura', 'createItemAura,itemAuraCount,itemAuraLayer');
  return { ...deps, stats };
}

test('flare pulses and room changes each sample one light level and release their last observer', async () => {
  let change, tick, reads = 0, keyGain = 1;
  const director = {
    state() { reads++; return { keyGain, key: { roomShare: .5 } }; },
    onChange: {
      add(fn) { assert.equal(change, undefined); change = fn; },
      removeCallback(fn) { assert.equal(fn, change); change = undefined; },
    },
  };
  const scene = {
    sprites: [], getEngine: () => ({ getDeltaTime: () => 20 }),
    onBeforeRenderObservable: {
      add(fn) { assert.equal(tick, undefined); tick = fn; return { remove() { tick = undefined; } }; },
    },
  };
  const { createEffectLight, createMovableFlare, disposeEffectLights } = runtime(director);
  const pulse = { speed: .02, amount: .3, base: .2 };
  const lights = await Promise.all(Array.from({ length: 32 }, () =>
    createEffectLight(scene, { scale: 1, color: colour, pulse }, new Vector3(), 1)));
  const moving = await createMovableFlare(scene, 1, colour);
  moving.setLuminosity(.25);
  reads = 0;
  tick();
  const red = (Math.sin(.4) + 1) * .3 + .2;
  assert.equal(reads, 1);
  assert.equal(scene.sprites[0].color.r, red / 2);
  keyGain = 2;
  change();
  assert.equal(reads, 2);
  assert.equal(scene.sprites[31].color.r, red);
  assert.equal(scene.sprites[32].color.r, .25);
  for (const light of lights) light.dispose();
  assert.equal(tick, undefined);
  assert.ok(change);
  moving.dispose();
  assert.equal(change, undefined);
  disposeEffectLights();
});

test('late shared texture only reaches live wearers, using each scene’s GPU capabilities', async () => {
  const { createItemAura, itemAuraCount, itemAuraLayer, GPUParticleSystem } = runtime();
  const { promise: pending, resolve } = Promise.withResolvers();
  const create = (caps, particleSystems = []) => {
    const scene = { particleSystems, pending, getEngine: () => ({ getCaps: () => caps }) };
    const handle = createItemAura(scene, tier, 'drop', 1, 2, 3);
    return { handle, ps: particleSystems[0] };
  };
  const gpu = create({ supportTransformFeedbacks: true }), cpu = create({});
  const external = create({ supportComputeShaders: true }), early = create({});
  assert.ok(gpu.ps instanceof GPUParticleSystem && external.ps instanceof GPUParticleSystem);
  assert.ok(!(cpu.ps instanceof GPUParticleSystem));
  assert.equal(cpu.ps.emitter, cpu.handle.emitter);
  external.ps.dispose(false);
  early.handle.stop();
  early.handle.dispose();
  assert.equal(external.handle.alive, false);
  assert.equal(itemAuraCount(), 2);
  const texture = {};
  resolve(texture);
  await pending;
  assert.equal(gpu.ps.particleTexture, texture);
  assert.equal(cpu.ps.particleTexture, texture);
  assert.equal(early.ps.particleTexture, undefined);
  assert.equal(external.ps.particleTexture, undefined);
  itemAuraLayer.reset();
  assert.equal(itemAuraCount(), 0);
});

test('failed particle startup retires its handle and releases without disposing shared textures', async t => {
  const { createItemAura, itemAuraCount, ParticleSystem } = runtime();
  t.mock.method(ParticleSystem.prototype, 'start', () => { throw Error('startup'); });
  const scene = { particleSystems: [], pending: Promise.resolve({}) };
  assert.throws(() => createItemAura(scene, tier, 'drop', 0, 0, 0), /startup/);
  await scene.pending;
  assert.equal(scene.particleSystems[0].particleTexture, undefined);
  assert.equal(scene.particleSystems[0].release, null);
  assert.equal(itemAuraCount(), 0);
});

test('pending glow sheets, hidden frames, distinct offsets and a scene change', async () => {
  const { glowMonster, monsterGlowLayer: layer, stats } = runtime();
  const scene = { sprites: [] }, next = { sprites: [] }, e = { modelObject: {} };
  const glow = { bones: [2, 2], locals: [[.1, 0, 0], [-.1, 0, 0]], breathe: true,
    cards: [{ tex: 'core', scale: 1 }, { tex: 'bar', scale: 2 }] };
  const h = glowMonster(scene, e, glow);
  assert.equal(stats.loads, 2);
  await new Promise(setImmediate);
  layer.update(0, .1);
  assert.deepEqual(scene.sprites.map(s => s.position.x), [2.1, 2.1, 1.9, 1.9]);
  e.modelObject.OutOfView = true;
  for (let i = 0; i < 10; ++i) layer.update(0, .1);
  assert.equal(stats.visibility, 8);
  assert.equal(stats.positions, 2);
  e.modelObject.OutOfView = false;
  layer.update(0, .1);
  assert.ok(scene.sprites.every(s => s.visible && Math.abs(s.color.r - (.7 + .3 * Math.sin(2.4))) < 1e-12));
  const fresh = glowMonster(next, e, glow);
  assert.ok(!h.alive && fresh.alive && scene.sprites.every(s => s.disposed));
  await new Promise(setImmediate);
  layer.update(0, .1);
  assert.equal(next.sprites.length, 4);
  layer.reset();
  assert.ok(!fresh.alive && next.sprites.every(s => s.disposed));
});

test('only frame gates sample action time and a skipped forge window still fires', () => {
  const { visualMonster, monsterVisualsLayer: layer, MONSTER_VISUALS: rows } = runtime();
  let reads = 0, frame = 4;
  const scene = { events: [], stopped: 0 };
  const modelObject = { Ready: true, CurrentAction: 'Stop1', actionFrame() { reads++; return frame; } };
  for (const id of [378, 70, 63, 251]) visualMonster(scene, { modelObject }, rows[id]);
  layer.update(0, .04);
  modelObject.OutOfView = true;
  frame = 7;
  layer.update(0, .04);
  modelObject.OutOfView = false;
  scene.events.length = 0;
  layer.update(0, .04);
  assert.equal(reads, 2);
  assert.equal(scene.events.filter(s => s.startsWith('["joint"')).length, 4);
  layer.reset();
  assert.equal(scene.stopped, 20);
});

test('a late skeleton can grow and shrink while hand and body cards follow every frame', () => {
  const { auraLayer: layer, stats } = runtime();
  const scene = { cards: [] };
  let count = 0, x = 0;
  const h = layer.spawn(scene, new Vector3(), {
    handShiny: { bones: [3], colour }, boneCount: () => count,
    bone: (i, out) => out.set(x + i, 0, 0),
    boneGlow: { bones: 'all', colour, size: [.2, .3], texture: 'body', breathe: () => 1 },
  });
  layer.update(0, .1);
  count = 3;
  layer.update(0, .2);
  x = 10;
  layer.update(0, .01);
  assert.equal(stats.scales, 4);
  assert.deepEqual(scene.cards.map(c => c.position.x), [13, 10, 11, 12]);
  assert.deepEqual(scene.cards.slice(1).map(c => c.scaling.x), [.2, .3, .2]);
  count = 1;
  layer.update(0, .1);
  h.stop();
  layer.update(0, .4);
  assert.ok(!h.alive && scene.cards.every(c => c.released === 1));
});
