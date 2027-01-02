// Exercise real spawn/update paths with a record of the two kinds of geometry writes.
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

class Vector3 {
  constructor(x = 0, y = 0, z = 0) { this.set(x, y, z); }
  set(x, y, z) { Object.assign(this, { x, y, z }); return this; }
  clone() { return new Vector3(this.x, this.y, this.z); }
  copyFrom(v) { return this.set(v.x, v.y, v.z); }
  subtractToRef(v, out) { return out.set(this.x - v.x, this.y - v.y, this.z - v.z); }
  length() { return Math.hypot(this.x, this.y, this.z); }
  normalize() { const n = this.length() || 1; return this.set(this.x / n, this.y / n, this.z / n); }
  static CrossToRef(v, up, out) { return out.set(-v.z, 0, v.x); }
}
const noop = () => {};
const stub = {
  Vector3, Matrix: class {}, Quaternion: class { static FromEulerAngles() {} }, TransformNode: class {},
  Color3: class {}, GreasedLineMeshMaterialType: {}, StandardMaterial: class {}, Texture: {}, VertexBuffer: {},
  Store: {}, Constants: { ALPHA_ADD: 1, ALPHA_COMBINE: 2 }, RGBS: { arc: [1, 1, 1] }, TICK: .04,
  pointSource: p => p, fadeOut: () => 1, hash: () => .75, fxNow: () => 0,
  darkRibbonSheet: async () => ({}), effectTexture: async () => ({}), reportTextureError: assert.fail,
  acquireCard(scene) {
    scene.card = { position: new Vector3(), scaling: { setAll: noop } };
    return scene.card;
  },
  releaseCard: noop, additiveMaterial: noop, setupEffectMaterial: noop, loadGLTF: noop,
  lightCardGain: () => 1, darkCardGain: () => 1, luma: () => 1, reseat: noop, subtractMaterial: noop,
  addEffectGlow: noop, releaseEffectGlow: noop, releaseGreasedLineMaterial: noop,
  LiveList: class {
    push(effect) { return effect; }
    layer(name, spawn, reset) { return { spawn, reset }; }
  },
  CreateGreasedLine(name, options, material, scene) {
    const callbacks = [];
    const mesh = {
      options, scene, writes: [], rebuilds: [], freed: 0, greasedLineMaterial: {},
      material: { emissiveColor: { set: noop } }, setEnabled: noop, isDisposed: () => mesh.disposed,
      onDisposeObservable: { addOnce(fn) { callbacks.push(fn); } },
      dispose() { this.disposed = true; for (const cb of callbacks.splice(0)) cb(); },
      setPoints(lines) { this.rebuilds.push(Float32Array.from(lines.flat())); },
    };
    scene.meshes.push(mesh);
    return mesh;
  },
  inPlaceLines(mesh, n, count) {
    if (!mesh.scene.supported) return null;
    const points = new Float32Array(n * count * 3);
    return { points, write() { mesh.writes.push(points.slice()); }, dispose() { mesh.freed++; } };
  },
};
const root = new URL('../client/src/effects/', import.meta.url);
const paths = ['joint', 'rays', 'spiritSwarm'].map(name => new URL(name + '.ts', root).href);
globalThis.effectRuntime = stub;
const url = 'data:text/javascript,' + encodeURIComponent(
  'export const {' + Object.keys(stub) + '} = globalThis.effectRuntime');
const hooks = registerHooks({ resolve(name, ctx, next) {
  if (!paths.includes(ctx.parentURL)) return next(name, ctx);
  return { url: name === './joint' ? paths[0] : url, shortCircuit: true };
} });
const [{ spawnJoint }, { raysLayer }, { spiritSwarmLayer }] = await Promise.all(paths.map(p => import(p)));
hooks.deregister();
delete globalThis.effectRuntime;

test('two-point rays match fallback uploads across movement, freeze, collapse and expiry', () => {
  const play = supported => {
    const scene = { supported, meshes: [] };
    const rays = [0.02, 0.08, 0.15, 1].map((life, i) => ({
      dir: [1, 0, i], offset: [i, -1, 4], speed: 2, accel: -0.2, life, width: i + 1,
    }));
    const fx = raysLayer.spawn(scene, new Vector3(0, 1, 0), {
      rays, seconds: .3, tail: .05, moveFor: .08, texture: 'spark', colour: [1, 1, 1],
    });
    for (const dt of [.04, .04, .04, .01, .03, .04]) assert.ok(fx.update(dt));
    assert.equal(fx.update(.11), false);
    fx.release();
    return scene.meshes[0];
  };
  const direct = play(true), legacy = play(false);
  assert.equal(direct.rebuilds.length, 0);
  assert.equal(direct.freed, 1);
  assert.equal(direct.writes.length, 4);
  assert.deepEqual(direct.writes, legacy.rebuilds);
  assert.deepEqual(direct.writes[3].slice(12, 15), direct.writes[3].slice(15, 18));
});

test('single beams sample every frame, paired endpoints only when rerolled', t => {
  const sin = t.mock.method(Math, 'sin');
  for (const paired of [false, true]) {
    const scene = { meshes: [] };
    let polls = 0;
    const pair = { from(p) { polls++; p.set(1, 0, 1); }, to(p) { p.set(1, 2, 3); } };
    const fx = spawnJoint(scene, new Vector3(), {
      ...(paired ? { pairs: [pair, pair] } : pair), segments: 4, reroll: .08, seconds: .2,
    });
    const calls = sin.mock.callCount();
    for (let i = 0; i < 4; i++) fx.update(.02);
    assert.equal(polls, paired ? 2 : 4);
    fx.update(.03);
    assert.equal(polls, paired ? 4 : 5);
    assert.equal(sin.mock.callCount(), calls);
    assert.equal(scene.meshes[0].rebuilds.length, 2);
    fx.release();
  }
});

test('between tick uploads only trails with attached cards need an intermediate curve', t => {
  const hypot = t.mock.method(Math, 'hypot');
  for (const cards of [false, true]) {
    const scene = { meshes: [] };
    const fx = spawnJoint(scene, new Vector3(), {
      velocity: 2, tickPoints: true, smooth: 3, maxTails: 2,
      wave: { amplitude: .15, speed: 1, cycles: 3 },
      sprites: cards ? { count: 2, size: 1, texture: 'spark' } : undefined,
    });
    const calls = hypot.mock.callCount();
    fx.update(.02);
    assert.equal(scene.meshes[0].rebuilds.length, 0);
    assert.equal(hypot.mock.callCount() > calls, cards);
    fx.update(.02);
    assert.equal(scene.meshes[0].rebuilds.length, 1);
    fx.release();
  }
});

test('a disposed spirit wave frees its buffers and cannot be borrowed from the pool again', () => {
  const scene = { supported: true, meshes: [] };
  const line = { taper: {}, maxCover: .6, texture: 'dark', width: 1, colour: [1, 1, 1] };
  const opts = {
    spirits: [{ heading: new Vector3(1, 0, 0), velocity: 2, seek: v => v.set(1, 0, 0) }],
    body: { ...line, wave: { speed: 2, amplitude: .2, cycles: 2 } }, wisps: { width: 1, waves: [] },
    skull: {}, spine: line, seconds: .5, smooth: 2, tails: 4, seekRate: .1,
    wander: { pitch: 0, yaw: 0 }, band: { floor: 0, ceiling: 2 },
  };
  function cast() {
    const wave = spiritSwarmLayer.spawn(scene, new Vector3(), opts);
    wave.update(.04);
    wave.release();
  }
  cast();
  cast();
  assert.equal(scene.meshes.length, 2);
  scene.meshes[1].dispose();
  assert.ok(scene.meshes[0].disposed);
  cast();
  assert.equal(scene.meshes.length, 4);
  spiritSwarmLayer.reset();
  for (const mesh of scene.meshes) assert.equal(mesh.freed, 1);
});

test('batched paths upload one fixed UV table after each rebuild, without private mesh fields', () => {
  const scene = {meshes: []};
  const count = 140;
  const fx = spawnJoint(scene, new Vector3(), {
    texture: 'flare', textureRepeats: 2, maxTails: 3, seconds: 1,
    paths: { count, fill(k, j, out) { out.set(k, 0, j); return j / 3; } },
  });
  const [mesh] = scene.meshes;
  assert.equal(mesh.options.uvs, undefined);
  assert.deepEqual(mesh.options.points[0], [0,-1000,0, 0,-1000,0, 0,-1000,0, 0,-1000,0]);
  const uploads = [];
  mesh.updateVerticesData = (_, data) => uploads.push(data);
  fx.update(.04);
  fx.update(.04);
  assert.equal(uploads.length, 2);
  assert.equal(uploads[0], uploads[1]);
  const row = new Float32Array([2,0,2,1, 4/3,0,4/3,1, 2/3,0,2/3,1, 0,0,0,1]);
  assert.equal(uploads[0].length, count * row.length);
  for (let k=0; k<count; k++) assert.deepEqual(uploads[0].subarray(k*16,k*16+16),row);
  fx.release();
});

test('fire and smoke sheets keep their own four-octave noise offsets', async () => {
  const {sheetNoise, sheetVertex} = await import('../client/src/effects/sheetNoise.ts');
  assert.match(sheetVertex,/vUV = uv;/);
  for (const shift of [1.7,17.1]) {
    const noise = sheetNoise(shift);
    assert.ok(noise.includes('p * 2.03 + vec2(' + shift + ', 9.2)'));
    assert.match(noise,/i < 4/);
    assert.match(noise,/a \*= 0\.5/);
  }
});
