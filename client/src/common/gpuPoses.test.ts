import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine';
import { Bone, Matrix, Quaternion, Scene, Skeleton, TransformNode } from '../libs/babylon/exports';
import { linkedJoints, packJoints } from './gpuPoses';

describe('WebGPU prop palette inputs', () => {
  let engine: NullEngine;
  let scene: Scene;
  let rig: Skeleton;
  beforeEach(() => {
    engine = new NullEngine();
    scene = new Scene(engine);
    rig = new Skeleton('prop', 'prop', scene);
  });
  afterEach(() => {
    scene.dispose();
    engine.dispose();
  });

  it('preserves palette order and offsets parents across a batch', () => {
    const root = new Bone('root', rig);
    const child = new Bone('child', rig, root);
    root._index = 1;
    child._index = 0;
    const first = new TransformNode('first', scene);
    const second = new TransformNode('second', scene);
    root.linkTransformNode(first);
    child.linkTransformNode(second);
    second.position.set(3, 4, 5);
    second.rotationQuaternion = new Quaternion(0, 0, 1, 0);
    second.scaling.set(2, 3, 4);
    const joints = linkedJoints(rig);
    if (!joints) throw new Error('Expected a compatible prop rig');
    const data = new Float32Array(4 * 12);
    expect(packJoints(joints, data, 0)).toBe(true);
    expect(packJoints(joints, data, 2)).toBe(true);
    expect(data[3]).toBe(1);
    expect(Array.from(data.slice(24, 35))).toEqual([3,4,5,3, 0,0,1,0, 2,3,4]);
    expect(Array.from(data.slice(36, 47))).toEqual([0,0,0,-1, 0,0,0,1, 1,1,1]);
    first.rotation.x = 0.1;
    expect(packJoints(joints, data, 0)).toBe(false);
  });

  it('rejects missing nodes, extra skin transforms and invalid palette indices', () => {
    const root = new Bone('root', rig);
    expect(linkedJoints(rig)).toBeNull();
    root.linkTransformNode(new TransformNode('first', scene));
    rig.needInitialSkinMatrix = true;
    expect(linkedJoints(rig)).toBeNull();
    rig.needInitialSkinMatrix = false;
    const child = new Bone('child', rig, root);
    child.linkTransformNode(new TransformNode('second', scene));
    for (const index of [-1, 0, 2]) {
      child._index = index;
      expect(linkedJoints(rig)).toBeNull();
    }
    child._index = 1;
    expect(linkedJoints(rig)).toHaveLength(2);
    child.updateMatrix(Matrix.Translation(1, 0, 0), true, false);
    expect(linkedJoints(rig)).toBeNull();
  });
});
