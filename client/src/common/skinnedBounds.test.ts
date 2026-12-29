import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine';
import { Bone, Matrix, Mesh, Scene, Skeleton, TransformNode, Vector3 } from '../libs/babylon/exports';
import { extendByPosedLocalBounds, extendBySkinnedBounds } from './skinnedBounds';

describe('skinned local and world bounds', () => {
  let engine: NullEngine;
  let scene: Scene;
  beforeEach(() => {
    engine = new NullEngine();
    scene = new Scene(engine);
  });
  afterEach(() => {
    scene.dispose();
    engine.dispose();
  });

  function part() {
    const mesh = new Mesh('part', scene);
    const rig = mesh.skeleton = new Skeleton('rig', 'rig', scene);
    const parent = new Bone('parent', rig);
    const joint = new TransformNode('joint', scene);
    new Bone('tip', rig, parent).linkTransformNode(joint);
    mesh.setVerticesData('position', [-1, 0, -2, 3, 2, 1]);
    mesh.setVerticesData('matricesIndices', [0,1,0,0, 1,0,0,0]);
    mesh.setVerticesData('matricesWeights', [0,1,0,0, 1,0,0,0]);
    return { mesh, rig, joint };
  }

  function check(mesh: Mesh, local: boolean) {
    const min = Vector3.One().scale(1000), max = min.negate();
    const ok = local ? extendByPosedLocalBounds(mesh, min, max, true)
      : extendBySkinnedBounds(mesh, min, max);
    expect(ok).toBe(true);
    const matrix = Matrix.FromArray(mesh.skeleton!.getTransformMatrices(mesh), 16);
    const transform = local ? matrix : matrix.multiply(mesh.getWorldMatrix());
    const lo = Vector3.One().scale(1000), hi = lo.negate();
    for (const x of [-1, 3]) for (const y of [0, 2]) for (const z of [-2, 1]) {
      Vector3.CheckExtends(Vector3.TransformCoordinates(new Vector3(x, y, z), transform), lo, hi);
    }
    expect(min.asArray()).toEqual(lo.asArray());
    expect(max.asArray()).toEqual(hi.asArray());
  }

  it('matches all eight corners through repeated forced poses, reflections and nonuniform scale', () => {
    const { mesh, joint } = part();
    mesh.rotation.set(1.2, 0.6, -0.2);
    mesh.scaling.set(-0.3, 1.2, 0.7);
    mesh.computeWorldMatrix(true);
    for (let i = 0; i < 128; i++) {
      joint.position.x = i / 7;
      joint.rotation.set(i / 13, i / 9, -i / 17);
      joint.scaling.set(i % 2 ? -1 : 1, 2, 0.5);
      check(mesh, true);
      check(mesh, false);
    }
  });

  it.each([{ bones: [0,1,2,3] }, { bones: [1,2] }, { bones: [0,2] }, { bones: [5] }])(
    'visits the correct palette slots for $bones', ({ bones }) => {
      const mesh = new Mesh('gear', scene);
      const rig = mesh.skeleton = new Skeleton('gear', 'gear', scene);
      for (let i = 0; i < 4; i++) new Bone(String(i), rig).position = new Vector3(i, i * 2, -i);
      mesh.setVerticesData('position', bones.flatMap(() => [0,0,0]));
      mesh.setVerticesData('matricesIndices', bones.flatMap(i => [i,0,0,0]));
      const lo = new Vector3(Infinity,Infinity,Infinity), hi = lo.negate();
      expect(extendByPosedLocalBounds(mesh, lo, hi, true)).toBe(true);
      const valid = bones.filter(i => i < 4);
      const a = Math.min(...valid), b = Math.max(...valid);
      expect(lo.asArray()).toEqual([a, 2*a, -b]);
      expect(hi.asArray()).toEqual([b, 2*b, a === 0 ? 0 : -a]);
    }
  );

  it('rebuilds shared geometry offsets when the replacement skeleton has a different size', () => {
    const { mesh } = part();
    mesh.setVerticesData('matricesIndices', [0,1,0,0, 3,0,0,0]);
    const clone = mesh.clone('other');
    expect(clone.geometry).toBe(mesh.geometry);
    const extended = clone.skeleton = new Skeleton('extended', 'extended', scene);
    for (let i = 0; i < 4; i++) new Bone('b' + i, extended);
    extended.bones[3].position = new Vector3(-10, 5, 0);
    const min = Vector3.Zero(), max = Vector3.Zero();
    for (const part of [mesh, clone, mesh]) {
      min.setAll(Infinity);
      max.setAll(-Infinity);
      expect(extendByPosedLocalBounds(part, min, max, true)).toBe(true);
      expect(min.asArray()).toEqual(part === mesh ? [-1, 0, -2] : [-7, 0, -2]);
      expect(max.asArray()).toEqual(part === mesh ? [-1, 0, -2] : [-1, 7, 1]);
    }
  });

  it('reads local and world affine palettes in place and handles a non-affine replacement', () => {
    const { mesh, rig } = part();
    rig.prepare(true);
    const palette = rig.getTransformMatrices(mesh);
    const read = vi.spyOn(Matrix, 'FromArrayToRef');
    try {
      const lo = new Vector3(Infinity,Infinity,Infinity), hi = lo.negate();
      expect(extendByPosedLocalBounds(mesh, lo, hi)).toBe(true);
      mesh.position.set(1, 2, 3);
      mesh.computeWorldMatrix(true);
      expect(extendBySkinnedBounds(mesh, lo, hi)).toBe(true);
      expect(read.mock.calls.some(([source]) => source === palette)).toBe(false);
      const tilted = palette.slice();
      tilted[19] = 0.1;
      vi.spyOn(rig, 'getTransformMatrices').mockReturnValue(tilted);
      check(mesh, true);
      expect(read.mock.calls.some(([source]) => source === tilted)).toBe(true);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('uses homogeneous division for a projective world matrix with an affine rig', () => {
    const { mesh, rig } = part();
    rig.prepare(true);
    const world = Matrix.Identity();
    world.setRowFromFloats(0, 1, 0, 0, 0.125);
    vi.spyOn(mesh, 'getWorldMatrix').mockReturnValue(world);
    try {
      check(mesh, false);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('preserves homogeneous division and rejects missing skin data', () => {
    const { mesh, rig } = part();
    const empty = new Mesh('empty', scene);
    expect(extendByPosedLocalBounds(empty, Vector3.Zero(), Vector3.Zero())).toBe(false);
    empty.skeleton = rig;
    expect(extendBySkinnedBounds(empty, Vector3.Zero(), Vector3.Zero())).toBe(false);
    rig.getTransformMatrices(mesh)[16 + 3] = 0.1;
    check(mesh, false);
  });
});
