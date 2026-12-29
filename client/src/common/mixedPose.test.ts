import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine';
import {
  Bone, Quaternion, Scene, Skeleton, TransformNode,
} from '../libs/babylon/exports';
import { cacheStaticPose } from './staticPose';

describe('static poses with mixed rotations', () => {
  let engine: NullEngine;
  let scene: Scene;
  beforeEach(() => {
    engine = new NullEngine();
    scene = new Scene(engine);
  });
  afterEach(() => {
    scene.dispose();
    engine.dispose();
    vi.restoreAllMocks();
  });

  function pose() {
    const rig = new Skeleton('pose', 'pose', scene);
    const root = new Bone('root', rig);
    const tip = new Bone('tip', rig, root);
    const a = new TransformNode('a', scene);
    const b = new TransformNode('b', scene);
    a.rotation.set(0.19, -0.23, 0.37);
    b.rotationQuaternion = Quaternion.Identity();
    root.linkTransformNode(a);
    tip.linkTransformNode(b);
    return { rig, a, b };
  }

  it('reuses an unchanged mixed pose and honors force, observers and release', () => {
    const { rig, a } = pose();
    const original = vi.spyOn(rig, 'prepare');
    const release = cacheStaticPose(rig);
    rig.prepare();
    for (let i = 0; i < 1000; i++) {
      scene.incrementRenderId();
      rig.prepare();
    }
    expect(original).toHaveBeenCalledTimes(1);
    a.rotation.y += 1e-8;
    rig.prepare();
    expect(original).toHaveBeenCalledTimes(2);
    rig.prepare(true);
    const observer = vi.fn();
    rig.onBeforeComputeObservable.add(observer);
    scene.incrementRenderId();
    rig.prepare();
    expect(observer).toHaveBeenCalledTimes(1);
    expect(original).toHaveBeenCalledTimes(4);
    release();
    expect(rig.prepare).toBe(original);
  });

  it('matches every palette entry when a static rig starts moving or changes rotation modes', () => {
    const plain = pose(), cached = pose();
    cacheStaticPose(cached.rig);
    for (let frame = 0; frame < 240; frame++) {
      scene.incrementRenderId();
      for (const { rig, a, b } of [plain, cached]) {
        if (frame % 7 === 0) a.rotation.set(frame / 5, 0.3, -frame / 11);
        if (frame % 13 === 0) b.rotationQuaternion = frame % 2 ? null : Quaternion.Identity();
        if (frame % 9 === 0) b.position.x = frame / 7;
        if (frame % 11 === 0) a.scaling.y = 1 + frame / 50;
        if (frame % 17 === 0) b.rotationQuaternion?.copyFromFloats(0, 1, 0, 0);
        rig.prepare();
      }
      expect(cached.rig.getTransformMatrices(null)).toEqual(plain.rig.getTransformMatrices(null));
    }
  });
});
