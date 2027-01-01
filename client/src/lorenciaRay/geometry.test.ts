import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine';
import { Skeleton } from '@babylonjs/core/Bones/skeleton';
import { SubMesh } from '@babylonjs/core/Meshes/subMesh';
import '@babylonjs/core/Meshes/thinInstanceMesh';
import {
  ArcRotateCamera,
  Matrix,
  Mesh,
  Scene,
  StandardMaterial,
  Vector3,
  VertexBuffer,
} from '../libs/babylon/exports';
import { extractGeometry } from './geometry';

vi.mock('../libs/mu/terrainLighting', () => ({ terrainClock: () => 0 }));

let engine: NullEngine;
let scene: Scene;
let mesh: Mesh;
beforeEach(() => {
  engine = new NullEngine();
  scene = new Scene(engine);
  mesh = new Mesh('prop', scene);
  mesh.material = new StandardMaterial('stone', scene);
  mesh.setVerticesData('position', new Float32Array([0, 0, 0, 1, 0, 0, 0, 0, 1]));
  mesh.setVerticesData('normal', new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0]));
  mesh.setVerticesData('uv', new Float32Array([0, 0, 1, 0, 0, 1]));
  mesh.setIndices([0, 1, 2]);
  scene.getActiveMeshes().push(mesh);
});
afterEach(() => engine.dispose());

it('expands each placement once and accounts for mirrored converter roots', () => {
  mesh.scaling.set(1, -1, 1);
  mesh.position.set(7, 0, 1);
  mesh.computeWorldMatrix(true);
  const placements = new Float32Array(32);
  Matrix.Translation(0, -2, 0).copyToArray(placements, 0);
  Matrix.Translation(3, -2, 0).copyToArray(placements, 16);
  mesh.thinInstanceSetBuffer('matrix', placements, 16, true);
  const [part] = extractGeometry(scene);
  expect(Array.from(part.positions)).toEqual([
    7, 2, 1, 8, 2, 1, 7, 2, 2, 10, 2, 1, 11, 2, 1, 10, 2, 2,
  ]);
  expect(part.normals[1]).toBe(-1);
  expect(Array.from(part.indices)).toEqual([0, 2, 1, 3, 5, 4]);
  expect(Array.from(mesh.getIndices()!)).toEqual([0, 1, 2]);
});

it('uses the live GPU skin palette without changing the bind positions or scrolling UVs twice', () => {
  mesh.skeleton = new Skeleton('body', 'body', scene);
  const palette = new Float32Array(16);
  Matrix.Translation(0, 3, 0).copyToArray(palette);
  vi.spyOn(mesh.skeleton, 'getTransformMatrices').mockReturnValue(palette);
  mesh.setVerticesData('matricesIndices', new Float32Array(12), false, 4);
  mesh.setVerticesData(
    'matricesWeights',
    new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]),
    false,
    4
  );
  mesh.metadata = { uvScroll: { u: 0.25, v: -0.5 } };
  const [part] = extractGeometry(scene);
  expect(Array.from(part.positions)).toEqual([0, 3, 0, 1, 3, 0, 0, 3, 1]);
  expect(Array.from(part.uvs)).toEqual([0.25, -0.5, 1.25, -0.5, 0.25, 0.5]);
  expect(mesh.getVerticesData('position')![1]).toBe(0);
  expect(mesh.getVerticesData('uv')![0]).toBe(0);
});

it('keeps raw terrain IDs and alpha independent of mesh visibility and skips projected copies', () => {
  mesh.metadata = { terrain: true };
  mesh.setVerticesData('color', new Float32Array([1, 1, 1, 0, 1, 1, 1, 0.5, 1, 1, 1, 1]));
  mesh.setVerticesBuffer(
    new VertexBuffer(engine, new Int16Array([2, -1, 2, -1, 2, -1]), 'uv2', {
      type: VertexBuffer.SHORT,
      size: 2,
      stride: 2,
      normalized: true,
    })
  );
  const [part] = extractGeometry(scene);
  expect(Array.from(part.layers!)).toEqual([2, -1, 2, -1, 2, -1]);
  expect(part.colors![7]).toBe(0.5);
  mesh.material!.name = 'objectShadow0_solid';
  expect(extractGeometry(scene)).toHaveLength(0);
});

it('recovers a non-indexed GLB primitive using its vertex range', () => {
  mesh.releaseSubMeshes();
  mesh.isUnIndexed = true;
  mesh.setIndices([]);
  mesh.releaseSubMeshes();
  new SubMesh(0, 0, 3, 0, 0, mesh);
  expect(Array.from(extractGeometry(scene)[0].indices)).toEqual([0, 1, 2]);
});

it('reads the live grass prefix rather than all the spare capacity', () => {
  scene.activeCamera = new ArcRotateCamera('eye', 0, 0.8, 1, Vector3.Zero(), scene);
  mesh.name = '_grass_field';
  mesh.forcedInstanceCount = 1;
  mesh.thinInstanceSetBuffer('iRoot', new Float32Array([2, 0, 1, 0.5, 3, 0, 2, 0.2]), 4, false);
  mesh.thinInstanceSetBuffer('iTint', new Float32Array([1, 1, 1, 0.25, 1, 1, 1, 0.25]), 4, false);
  const [part] = extractGeometry(scene);
  expect(part.positions).toHaveLength(9);
  expect(part.positions[0]).toBe(2);
  expect(part.positions[2]).toBe(1);
  expect(part.colors![3]).toBe(1);
});

it('keeps the full UV convention while omitting detached tiles and the non-tile outer apron', () => {
  mesh.name = '_world_1';
  mesh.metadata = { terrain: true };
  mesh.setVerticesData(
    'position',
    new Float32Array([
      0, -10000, 0, 1, -10000, 0, 1, -10000, 1, 0, -10000, 1, 1, 0, 0, 2, 0, 0, 2, 0, 1, 1, 0, 1,
    ])
  );
  mesh.setVerticesData(
    'uv',
    new Float32Array([0, 0, 1, 0, 1, 1, 0, 1, 1, 0, 2, 0, 2, 1, 1, 1]).map((x) => x / 256)
  );
  mesh.setVerticesData(
    'normal',
    new Float32Array(24).map((_, i) => +(i % 3 === 1))
  );
  mesh.setIndices([0, 1, 2, 3, 0, 2, 4, 5, 6, 7, 4, 6]);
  const [part] = extractGeometry(scene);
  expect(Array.from(part.indices)).toEqual([0, 1, 2, 3, 0, 2]);
  expect(Array.from(part.uvs)).toEqual([1, 0, 2, 0, 2, 1, 1, 1].map((x) => x / 256));
  mesh.name = '_worldEdge_1';
  expect(extractGeometry(scene)).toHaveLength(0);
});
