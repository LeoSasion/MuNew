import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine';
import {
  Bone, Mesh, Plane, Quaternion, Scene, Skeleton, TransformNode, Vector3, VertexBuffer,
} from '../libs/babylon/exports';
import { grassTileVisible } from '../libs/mu/grassVisibility';
import { mergeOpaqueShadows } from './shadowBatch';
import { cacheStaticPose } from './staticPose';
import { anyPlacementVisible, filterCascadeCasters, filterSceneMeshes } from './sceneCandidates';

describe('visibility, batching and bone updates', () => {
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

  function part(root: Mesh, x: number) {
    const mesh = new Mesh('part', scene);
    mesh.parent = root;
    mesh.metadata = { diffuseTexture: { hasAlpha: false } };
    mesh.setVerticesData(VertexBuffer.PositionKind, [x,0,0, x+1,0,0, x,1,0]);
    mesh.isUnIndexed = true;
    return mesh;
  }

  it('joins opaque triangles in order without changing the source or another instance', () => {
    const root = new Mesh('shadow', scene);
    const first = part(root, 0);
    const last = part(root, 3);
    const next = new Mesh('next', scene);
    const other = first.clone('part', next);
    last.clone('part2', next);
    mergeOpaqueShadows(root);
    expect(root.getChildMeshes()).toHaveLength(1);
    expect(first.getTotalVertices()).toBe(6);
    expect(first.getVerticesData(VertexBuffer.PositionKind)?.[9]).toBe(3);
    expect(other.getTotalVertices()).toBe(3);
    mergeOpaqueShadows(next);
    expect(other.geometry).toBe(first.geometry);
    root.dispose();
    expect(other.getTotalVertices()).toBe(6);
  });

  it('leaves keyed, hidden and differently positioned parts alone', () => {
    const root = new Mesh('shadow', scene);
    part(root, 0);
    part(root, 1).metadata.diffuseTexture.hasAlpha = true;
    part(root, 2).isVisible = false;
    part(root, 3).position.x = 3;
    mergeOpaqueShadows(root);
    expect(root.getChildMeshes()).toHaveLength(4);
  });

  it('uses the last palette only while linked bones are unchanged', () => {
    const rig = new Skeleton('pose', 'pose', scene);
    const bone = new Bone('root', rig);
    const node = new TransformNode('joint', scene);
    node.rotationQuaternion = Quaternion.Identity();
    bone.linkTransformNode(node);
    const prepare = vi.spyOn(rig, 'prepare');
    const release = cacheStaticPose(rig);
    rig.prepare();
    for (let i = 0; i < 1000; i++) {
      scene.incrementRenderId();
      rig.prepare();
    }
    expect(prepare).toHaveBeenCalledTimes(1);
    node.position.x = 3;
    rig.prepare();
    expect(bone.position.x).toBe(3);
    node.rotationQuaternion.copyFrom(Quaternion.RotationAxis(Vector3.Up(), 0.4));
    scene.incrementRenderId();
    rig.prepare();
    expect(bone.rotationQuaternion.equals(node.rotationQuaternion)).toBe(true);
    rig.prepare(true);
    expect(prepare).toHaveBeenCalledTimes(4);
    release();
    scene.incrementRenderId();
    rig.prepare();
    expect(prepare).toHaveBeenCalledTimes(5);
  });

  it('keeps enabled meshes in order across disabling a parent and disposing a child', () => {
    const parent = new Mesh('parent', scene);
    const child = part(parent, 1);
    const other = new Mesh('other', scene);
    filterSceneMeshes(scene);
    expect(scene.getActiveMeshCandidates().data).toEqual([parent, child, other]);
    parent.setEnabled(false);
    expect(scene.getActiveMeshCandidates().data).toEqual([other]);
    parent.setEnabled(true);
    child.dispose();
    expect(scene.getActiveMeshCandidates().data).toEqual([parent, other]);
  });

  it('culls sparse chunks only when all their placements miss the frustum', () => {
    const planes = [new Plane(1, 0, 0, 1), new Plane(-1, 0, 0, 1)];
    const boxes = new Float32Array([-9, 0, 0, -7, 2, 1, 3, 0, 0, 7, 2, 1]);
    expect(anyPlacementVisible(planes, boxes)).toBe(false);
    boxes[6] = 1.005; // grazing edge, within projection tolerance
    expect(anyPlacementVisible(planes, boxes)).toBe(true);
    boxes[6] = 0;
    expect(anyPlacementVisible(planes, boxes)).toBe(true);
  });

  it('culls in light space with normal bias, retaining movers and reusing the output', () => {
    const skip = new Plane(0, 0, 0, 1);
    const edge = new Plane(-1, 0, 0, 1);
    const sides = [skip, skip, new Plane(1, 0, 0, 1), edge, skip, skip];
    const batch = part(new Mesh('root', scene), 0);
    const mover = part(batch.parent as Mesh, 0);
    const distant = part(batch.parent as Mesh, 50);
    const boxes = new Float32Array([-9,0,0,-6,2,1, 1.03,0,0,8,2,1]);
    batch.metadata = { propBatch: true, placementBounds: boxes };
    batch.freezeWorldMatrix();
    mover.metadata = batch.metadata;
    distant.computeWorldMatrix(true);
    const source = [distant, mover, batch];
    const out = [...source];
    const select = (bias: number, count = 3) => filterCascadeCasters(source, count, sides, bias, out);
    expect(select(0)).toBe(out);
    expect(out).toEqual([mover]);
    expect(select(-0.03)).toEqual([mover, batch]);
    edge.d = 3;
    expect(select(0)).toEqual([mover, batch]);
    expect(select(0, 1)).toHaveLength(0);
    expect(source).toHaveLength(3);
  });

  it('rechecks a static chunk after camera changes and respects culling opt-outs', () => {
    const mesh = part(new Mesh('root', scene), 0);
    mesh.freezeWorldMatrix();
    mesh.metadata = { propBatch: true, placementBounds: new Float32Array([5,0,0,6,1,1]) };
    const plane = new Plane(-1, 0, 0, 2);
    vi.spyOn(scene, 'frustumPlanes', 'get').mockReturnValue([
      plane, new Plane(1, 0, 0, 10), new Plane(0, 1, 0, 10),
      new Plane(0, -1, 0, 10), new Plane(0, 0, 1, 10), new Plane(0, 0, -1, 10),
    ]);
    filterSceneMeshes(scene);
    const visible = () => scene.getActiveMeshCandidates().data.includes(mesh);
    expect(visible()).toBe(false);
    plane.d = 7;
    expect(visible()).toBe(true);
    plane.d = 2;
    scene.skipFrustumClipping = true;
    expect(visible()).toBe(true);
    scene.skipFrustumClipping = false;
    mesh.alwaysSelectAsActiveMesh = true;
    expect(visible()).toBe(true);
    mesh.setEnabled(false);
    expect(visible()).toBe(false);
  });

  it('never drops a grass tile whose expanded corners cross a frustum plane', () => {
    const tile = { x: 135, z: 131, low: 1.1, high: 1.7 };
    let seed = 3456;
    const next = () => ((seed = Math.imul(seed, 1664525) + 1013904223 >>> 0) / 2 ** 32);
    for (let i = 0; i < 10000; i++) {
      const m = 0.45 + 8 * next();
      const n = new Vector3(next() - 0.5, next() - 0.5, next() - 0.5).normalize();
      const d = -135*n.x - 131*n.z + next()*24 - 12;
      const plane = new Plane(n.x, n.y, n.z, d);
      let max = -Infinity;
      for (const x of [135-m,136+m]) for (const z of [131-m,132+m]) {
        for (const y of [1.09,1.71]) max = Math.max(max, plane.dotCoordinate(new Vector3(x,y,z)));
      }
      if (grassTileVisible([plane], tile, m) !== (max >= 0)) throw new Error('bad plane ' + i);
    }
  });
});
