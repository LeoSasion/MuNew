import assert from 'node:assert/strict';
import test from 'node:test';
import { applyHeadOffset } from '../client/src/ecs/systems/headPose.ts';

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
