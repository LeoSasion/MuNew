import assert from 'node:assert/strict';
import test from 'node:test';
import { applyHeadOffset } from '../client/src/ecs/systems/headPose.ts';
import { maskUpload } from '../client/src/weather/maskUpload.ts';
import { HoverBounds } from '../client/src/ecs/systems/hoverBounds.ts';

// Rotations about Z form a two-component subset of unit quaternions.
class Rotation {
  constructor(radians) {
    this.z = Math.sin(radians / 2);
    this.w = Math.cos(radians / 2);
  }
  clone() { return new Rotation(0).copyFrom(this); }
  copyFrom(q) { this.z = q.z; this.w = q.w; return this; }
  equals(q) { return this.z === q.z && this.w === q.w; }
  multiplyToRef(q, out) {
    out.z = this.z * q.w + this.w * q.z;
    out.w = this.w * q.w - this.z * q.z;
  }
  get angle() { return Math.atan2(this.z, this.w) * 2; }
}

test('head turns stay relative to the clip, even when the same bone is held for 500 frames', () => {
  const node = {}, pose = new Rotation(0.2);
  for (let frame = 0; frame < 500; frame++) {
    const offset = Math.sin(frame / 10);
    applyHeadOffset(node, pose, new Rotation(offset));
    assert.ok(Math.abs(pose.angle - (0.2 + offset)) < 1e-12);
  }
  pose.copyFrom(new Rotation(-0.1));
  applyHeadOffset(node, pose, new Rotation(0.4));
  assert.ok(Math.abs(pose.angle - 0.3) < 1e-12);
  applyHeadOffset(node, pose, null);
  assert.deepEqual(pose, new Rotation(-0.1));
});

test('releasing a turn never overwrites a fresh clip or another rig', () => {
  const node = {}, pose = new Rotation(0.2);
  applyHeadOffset(node, pose, new Rotation(-0.5));
  const second = pose.clone();
  applyHeadOffset({}, second, new Rotation(0.1));
  assert.ok(Math.abs(second.angle + 0.2) < 1e-12);
  pose.copyFrom(new Rotation(0.7));
  applyHeadOffset(node, pose, null);
  assert.deepEqual(pose, new Rotation(0.7));
});

test('weather masks copy complete aligned byte rows, including unchanged edge texels', () => {
  const calls = [];
  const target = { isReady: true };
  const engine = { updateTextureData: (...args) => calls.push(args) };
  const texture = { getInternalTexture: () => target, getScene: () => ({ getEngine: () => engine }) };
  for (const side of [1024, 2048]) {
    const data = Uint8Array.from({ length: 6 * side }, (_, i) => (i * 7 + Math.floor(i / side)) % 251);
    const upload = maskUpload(side);
    for (const [x0, w, h] of [[1,1,2],[0,3,5],[7,5,3],[side-1,1,2],[side-7,6,1],[0,side,4]]) {
      const dirty = { x0, x1: x0 + w - 1, z0: 1, z1: h };
      assert.equal(upload(texture, data, dirty), true);
      const [internal, bytes, x, z, width, height] = calls.pop();
      assert.equal(internal, target);
      assert.ok(x <= x0 && x + width >= x0 + w && x + width <= side && x >= 0);
      assert.equal(x % 4 + width % 4, 0);
      assert.equal(z, 1);
      assert.equal(height, h);
      assert.equal(bytes.byteLength, width * h);
      for (let i = 0; i < h; i++) {
        const start = (i + z) * side + x;
        assert.deepEqual(bytes.subarray(i * width, i * width + width), data.subarray(start, start + width));
      }
      if (height === 1 || width === side) assert.equal(bytes.buffer, data.buffer);
    }
  }
});

test('weather masks wait until a texture and engine are ready before clearing a dirty rect', () => {
  const upload = maskUpload(1024);
  for (const [isReady, scene] of [[false, {}], [true, null]]) {
    const texture = { getInternalTexture: () => ({ isReady }), getScene: () => scene };
    if (scene) scene.getEngine = () => ({});
    assert.equal(upload(texture, new Uint8Array(4), { x0: 0, x1: 1, z0: 0, z1: 0 }), false);
  }
});

function target(x, z) {
  return {
    modelObject: { gltf: { mesh: { uniqueId: 1 } }, CurrentAction: 0 },
    transform: { pos: { x, y: 0, z }, scale: 1 },
    min: { x: x - 0.5, y: 0, z: z - 0.5 }, max: { x: x + 0.5, y: 2, z: z + 0.5 },
  };
}

test('hover skips only misses on 100 sweeps of 400 static targets with non-unit rays', () => {
  const bounds = new HoverBounds();
  const rows = Array.from({ length: 400 }, (_, i) => target(i % 20 - 10, Math.floor(i / 20) + 1));
  const origin = { x: 0, y: 1, z: 0 };
  let exact = 0, hits = 0;
  for (let tick = 0; tick < 100; tick++) {
    const slope = Math.sin(tick * 0.13) * 0.7;
    const ray = { origin, direction: { x: slope * 4, y: 0, z: 4 } };
    const now = tick * 50;
    for (const e of rows) {
      const { min, max } = e;
      const a = slope * min.z, b = slope * max.z;
      const hit = Math.min(a, b) <= max.x && Math.max(a, b) >= min.x;
      if (bounds.skip(e, ray, now)) {
        assert.equal(hit, false);
      } else {
        exact++;
        if (hit) hits++;
        bounds.measure(e, min, max, now);
      }
    }
  }
  assert.equal(hits, 2531);
  assert.ok(exact < 20000);
});

test('hover never trusts expired, unready or changed outfits, mounts, poses or meshes', () => {
  const bounds = new HoverBounds(), e = target(12, 13);
  const ray = { origin: { x: 0, y: 1, z: 0 }, direction: { x: 0, y: 0, z: 1 } };
  assert.equal(bounds.skip(e, ray, 0), false);
  bounds.measure(e, e.min, e.max, 0);
  assert.equal(bounds.skip(e, ray, 50), true);
  assert.equal(bounds.skip(e, ray, 400), false);
  for (const invalidate of [
    () => { e.charAppearance = { changed: true, applied: 0 }; },
    () => { e.charAppearance.changed = false; e.charAppearance.applied++; },
    () => { e.transform.scale++; },
    () => { e.modelObject.CurrentAction++; },
    () => { e.transform.pos.z += 2; },
    () => { e.modelObject.gltf.mesh.uniqueId++; },
    () => { e.modelObject.gltf = null; },
  ]) {
    invalidate();
    assert.equal(bounds.skip(e, ray, 50), false);
    bounds.measure(e, e.min, e.max, 50);
  }
  assert.equal(bounds.skip(e, ray, 51), false);
});

test('hover rechecks on bad ray data and preserves hits on both sides of the camera', () => {
  const bounds = new HoverBounds();
  const e = target(10, 0);
  bounds.measure(e, e.min, e.max, 0);
  const origin = { x: 0, y: 1, z: 0 };
  for (const [x, skip] of [[1,false], [0,false], [-1,true], [NaN,false]]) {
    assert.equal(bounds.skip(e, { origin, direction: { x, y: 0, z: 0 } }, 100), skip);
  }
});
