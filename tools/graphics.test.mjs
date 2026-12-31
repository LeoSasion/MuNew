import assert from 'node:assert/strict';
import test from 'node:test';
import { applyHeadOffset } from '../client/src/ecs/systems/headPose.ts';
import { maskUpload } from '../client/src/weather/maskUpload.ts';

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
