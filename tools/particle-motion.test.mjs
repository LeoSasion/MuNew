// Exercise the real particle update loop without a graphics context.
import assert from 'node:assert/strict';
import { registerHooks, stripTypeScriptTypes } from 'node:module';
import { readFileSync } from 'node:fs';
import test from 'node:test';

async function runtime(t) {
  const sprites = [];
  let step;
  const scene = {
    onBeforeRenderObservable: { add(fn) { step = fn; return fn; }, remove() { step = undefined; } },
    getEngine: () => ({ getDeltaTime: () => 40 }),
  };
  class Color4 {
    set(...v) { this.values = v; return this; }
    copyFrom(color) { this.values = color.values; }
  }
  class Sprite {
    constructor() { sprites.push(this); this.isVisible = true; }
    position = { set: (...v) => { this.xyz = v; } };
    color = new Color4();
    dispose() {}
  }
  const pool = { manager: { sprites: [] }, free: [], frames: 1, pixelSize: 32, cover: .5 };
  class EffectSheets {
    peek() { return pool; }
    load() { return pool; }
    clear() {}
  }
  const level = { gain: 1, reads: 0, dark: 0 };
  const fixture = {
    TILE_CM: 100, Sprite, Color4, EffectSheets, maps: {}, devQuery: () => null, devQueryNumber: () => null,
    spriteGain() { level.reads++; return level.gain; },
    darkCardGain() { level.dark++; return 1; }, viewDepth: () => Infinity,
  };
  const file = new URL('../client/src/common/effectParticles.ts', import.meta.url);
  file.searchParams.set('test', t.name);
  globalThis.motionFixture = fixture;
  const url = 'data:text/javascript,' + encodeURIComponent(
    'export const {' + Object.keys(fixture) + '} = globalThis.motionFixture') + '#' + file.search;
  const hooks = registerHooks({
    resolve(name, ctx, next) {
      return ctx.parentURL === file.href ? { url, shortCircuit: true } : next(name, ctx);
    },
    load(name, ctx, next) {
      if (name !== file.href) return next(name, ctx);
      const source = stripTypeScriptTypes(readFileSync(file, 'utf8'), { mode: 'transform' });
      return { format: 'module', source, shortCircuit: true };
    },
  });
  t.after(() => { hooks.deregister(); delete globalThis.motionFixture; });
  const particles = await import(file.href);
  t.after(particles.disposeEffectParticles);
  return { ...particles, sprites, level, scene, step: () => step() };
}

test('a rotated spark reverses in world space without repeating trigonometry per tick', async t => {
  const { spawnParticle, scene, sprites, step } = await runtime(t);
  const samples = [.99, 0, .99, .5];
  t.mock.method(Math, 'random', () => samples.shift());
  const angle = 0.75, c = Math.cos(angle), s = Math.sin(angle);
  const cos = t.mock.method(Math, 'cos'), sin = t.mock.method(Math, 'sin');
  await spawnParticle(scene, 'spark03_24', { x: 0, y: 0, z: 0 }, angle, 1, [1, 1, 1]);
  const [sprite] = sprites;
  for (let i = 1; i <= 15; i++) {
    step();
    const ticks = i <= 7 ? i : 14 - i;
    const expected = [2 * (c + s), 2, 2 * (s - c)].map(n => n * ticks / 100);
    sprite.xyz.forEach((v, axis) => assert.ok(Math.abs(v - expected[axis]) < 1e-12));
  }
  step();
  assert.equal(sprite.isVisible, false);
  assert.equal(cos.mock.callCount(), 1);
  assert.equal(sin.mock.callCount(), 1);
  assert.equal(samples.length, 0);
});

test('all live particles share one light sample and smoke and waterfall factors each frame', async t => {
  const { spawnParticle, scene, sprites, step, level } = await runtime(t);
  const position = { x: 1, y: 2, z: 3 };
  for (const kind of ['smoke22', 'smoke60', 'smoke65', 'waterfall5_9', 'waterfall5_9', 'cloud21'])
    await spawnParticle(scene, kind, position, 0, 1, [1, .8, .6]);
  const sin = t.mock.method(Math, 'sin'), pow = t.mock.method(Math, 'pow');
  let alpha = .6;
  for (const gain of [2, .25, 1]) {
    level.gain = gain;
    step();
    assert.equal(sprites[5].color.values[0], (alpha += .04) * gain);
  }
  assert.equal(level.reads, 3);
  assert.equal(sin.mock.callCount(), 3);
  assert.equal(pow.mock.callCount(), 3);
  for (let i = 0; i < 100; i++) step();
  assert.equal(level.reads, 99);
  assert.ok(sprites.every(sprite => !sprite.isVisible));
});

test('held cards only query active blends and hide and resume together', async t => {
  const { HeldSprites, scene, sprites, level } = await runtime(t);
  const node = { getAbsolutePosition: () => ({ x: 2, y: 3, z: 4 }) };
  const held = new HeldSprites(scene, ['add', 'subtract', 'add', 'subtract']
    .map(blend => ({ node, texture: 'clud64', blend })));
  const paint = (i, out) => Object.assign(out, { r: i, g: 1, b: 0, scale: 1 });
  held.update(true, paint);
  held.update(false, assert.fail);
  assert.ok(sprites.every(sprite => !sprite.isVisible));
  level.gain = .25;
  held.update(true, paint);
  assert.equal(sprites.length, 4);
  assert.equal(sprites[2].color.values[0], .5);
  assert.deepEqual(sprites[1].color.values, [0, 0, 0, (.2126 + .7152) * .5]);
  assert.equal(level.dark, 2);
  assert.equal(level.reads, 2);
  held.dispose();
});
