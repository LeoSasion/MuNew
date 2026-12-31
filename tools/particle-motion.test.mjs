// Exercise the real particle update loop without a graphics context.
import assert from 'node:assert/strict';
import { registerHooks, stripTypeScriptTypes } from 'node:module';
import { readFileSync } from 'node:fs';
import test from 'node:test';

test('a rotated spark reverses in world space without repeating trigonometry per tick', async t => {
  let step, sprite;
  const scene = {
    onBeforeRenderObservable: { add(fn) { step = fn; return fn; }, remove() { step = undefined; } },
    getEngine: () => ({ getDeltaTime: () => 40 }),
  };
  class Color4 {
    set(...v) { this.values = v; return this; }
    copyFrom(color) { this.values = color.values; }
  }
  class Sprite {
    constructor() { sprite = this; }
    position = { set: (...v) => { this.xyz = v; } };
    color = new Color4();
    dispose() {}
  }
  const pool = { manager: { sprites: [] }, free: [], frames: 1, pixelSize: 32 };
  class EffectSheets {
    peek() { return pool; }
    load() { return pool; }
    clear() {}
  }
  const fixture = {
    TILE_CM: 100, Sprite, Color4, EffectSheets, maps: {}, devQuery: () => null, devQueryNumber: () => null,
    spriteLevel: (_, c) => c, darkCardGain: () => 1, viewDepth: () => Infinity,
  };
  const file = new URL('../client/src/common/effectParticles.ts', import.meta.url);
  globalThis.motionFixture = fixture;
  const url = 'data:text/javascript,' + encodeURIComponent(
    'export const {' + Object.keys(fixture) + '} = globalThis.motionFixture');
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
  const { spawnParticle, disposeEffectParticles } = await import(file.href);
  t.after(disposeEffectParticles);
  const samples = [.99, 0, .99, .5];
  t.mock.method(Math, 'random', () => samples.shift());
  const angle = 0.75, c = Math.cos(angle), s = Math.sin(angle);
  const cos = t.mock.method(Math, 'cos'), sin = t.mock.method(Math, 'sin');
  await spawnParticle(scene, 'spark03_24', { x: 0, y: 0, z: 0 }, angle, 1, [1, 1, 1]);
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
