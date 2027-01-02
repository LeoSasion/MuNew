// Exercise skill recipes in isolation, without a renderer or game assets.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';

class Vector3 {
  constructor(x = 0, y = 0, z = 0) { this.set(x, y, z); }
  set(x, y, z) { Object.assign(this, { x, y, z }); return this; }
  clone() { return new Vector3(this.x, this.y, this.z); }
  copyFrom({ x, y, z }) { return this.set(x, y, z); }
}

const lighting = {}, effects = {};
const fixture = { Vector3, TEX: {}, MODEL: {}, RGBS: { white: [1, 1, 1] }, lighting, effects, effectLight: (...args) => args };

// Keep the real shared helpers and module-level recipes. Expose private
// tick/dispatch functions only to this test, so the engine API stays small.
async function load(name, extra = '') {
  const file = new URL('../client/src/common/' + name + '.ts', import.meta.url);
  const code = stripTypeScriptTypes(readFileSync(file, 'utf8'), { mode: 'transform' })
    .replace(/^import (\{[^}]+\}) from .*;/gm, 'const $1 = globalThis.skillFixture;')
    .replace(/^export \{.*?\} from .*;/gm, '')
    .replaceAll('import.meta.env.DEV', 'false');
  globalThis.skillFixture = fixture;
  try {
    const mod = await import('data:text/javascript,' + encodeURIComponent(code + '\n' + extra + '\n//# sourceURL=' + file.href));
    Object.assign(fixture, mod);
    return mod;
  } finally {
    delete globalThis.skillFixture;
  }
}
const shared = await load('skillVisuals/shared');
const { mgCrackle, mgThunderTick } = await load('skillVisuals/gladiator', 'export { mgCrackle, mgThunderTick };');
const { shoot } = await load('skillVisuals', 'export { shoot };');

test('spiral offsets reuse each angle and change only on a 40 ms tick', t => {
  const sin = t.mock.method(Math, 'sin'), cos = t.mock.method(Math, 'cos');
  const first = shared.magicScrew(11, 0.7, 40, new Vector3());
  assert.equal(sin.mock.callCount(), 3);
  assert.equal(cos.mock.callCount(), 3);
  assert.deepEqual(shared.magicScrew(11, 0.7, 79, new Vector3()), first);
  assert.notDeepEqual(shared.magicScrew(11, 0.7, 80, new Vector3()), first);
});

test('light snapshots, live anchors and per-cast scratch vectors stay distinct', () => {
  const p = new Vector3(3, 4, 5), out = {};
  const fixed = shared.lightAt(p), live = shared.lightOn(p);
  lighting.flash = (scene, recipe, options) => options;
  const next = v => v.set(v.x + 1, v.y, v.z);
  const flash = () => shared.skillFlash({}, [1, 1, 1], 1, 1, p, next);
  const a = flash(), b = flash();
  p.set(7, 8, 9);
  fixed(out);
  assert.deepEqual(out, { x: 3, y: 4, z: 5 });
  live(out);
  assert.deepEqual(out, { x: 7, y: 8, z: 9 });
  a.follow(out);
  a.follow(out);
  assert.equal(out.x, 5);
  b.follow(out);
  assert.equal(out.x, 4);
  assert.equal(a.position.x, 3);
  assert.equal(p.x, 7);
  assert.equal(shared.skillFlash({}, [], 1, 1, p).follow, undefined);
});

test('crackles sample ten steps, while storm bolts stop at the first close step', t => {
  const samples = [];
  const fx = { strip: () => ({ push: (...v) => samples.push(v) }) };
  const make = z => mgCrackle(fx, new Vector3(), new Vector3(0, 0, z), 0, 0, 10, 2);
  const random = t.mock.method(Math, 'random', () => 0.5);
  const distance = t.mock.method(Math, 'hypot');
  const crackle = make(-3);
  assert.equal(mgThunderTick(crackle, false), false);
  assert.equal(samples.length, 10);
  assert.equal(distance.mock.callCount(), 11);
  assert.ok(Math.abs(samples[9][2] + 0.9) < 1e-10);
  const bolt = make(-0.2);
  bolt.v = 0.2;
  assert.equal(mgThunderTick(bolt, true), true);
  assert.equal(bolt.z, 0);
  assert.equal(samples.length, 11);
  assert.equal(random.mock.callCount(), 22);
});

test('only lit arrows track motion and they stop before either terminal callback', () => {
  let read, emitted;
  const events = [], origin = new Vector3(), scene = {};
  effects.spawn = (_, __, ___, opts) => { emitted = opts; };
  lighting.arrow = (_, __, model, follow) => {
    read = follow;
    return model === 'lit' ? { stop() { events.push('stop'); } } : null;
  };
  const callbacks = { onArrive: at => events.push(at.x), onLost: () => events.push('lost') };
  for (const model of [undefined, { model: 'unlit' }]) {
    shoot(scene, origin, 1, { ...callbacks, model });
    assert.equal(emitted.trace, undefined);
    emitted.onArrive(origin);
    emitted.onLost();
  }
  for (const end of ['onArrive', 'onLost']) {
    shoot(scene, origin, 1, { ...callbacks, model: { model: 'lit' } });
    const at = new Vector3(5, 6, 7), out = {};
    emitted.trace(at);
    read(out);
    assert.deepEqual(out, { x: 5, y: 6, z: 7 });
    emitted[end](at);
  }
  assert.deepEqual(events, [0, 'lost', 0, 'lost', 'stop', 5, 'stop', 'lost']);
});
