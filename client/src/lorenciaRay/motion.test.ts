import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine';
import { Skeleton } from '@babylonjs/core/Bones/skeleton';
import {
  ArcRotateCamera,
  Mesh,
  Scene,
  Vector3,
  Matrix,
  StandardMaterial,
} from '../libs/babylon/exports';
import type { RayStage } from './pipeline';
import { captureLive } from './motion';

vi.mock('./terrain', () => ({
  bakeTerrain: async (_: unknown, uvs: Float32Array) => ({
    width: 1,
    height: 1,
    uvs,
    rgba: Uint8Array.of(1, 2, 3, 255),
  }),
}));
vi.mock('./material', () => ({
  readSurface: async () => ({ name: 'plate', key: 'metal', character: true }),
}));

let engine: NullEngine, scene: Scene, camera: ArcRotateCamera, hero: Mesh, other: Mesh;
function part(name: string, x: number) {
  const mesh = new Mesh(name, scene);
  mesh.setVerticesData('position', Float32Array.of(0, 0, 0, 1, 0, 0, 1, 1, 0));
  mesh.setVerticesData('normal', Float32Array.of(0, 0, 1, 0, 0, 1, 0, 0, 1));
  mesh.setVerticesData('uv', Float32Array.of(0, 0, 1, 0, 1, 1));
  mesh.setIndices([0, 1, 2]);
  mesh.material = new StandardMaterial('plate', scene);
  mesh.metadata = { characterAsset: true };
  mesh.position.set(x, 2, 3);
  mesh.computeWorldMatrix(true);
  return mesh;
}
beforeEach(() => {
  engine = new NullEngine();
  scene = new Scene(engine);
  camera = new ArcRotateCamera('player', 0.14, 0.56, 7, new Vector3(7, 9, 11), scene);
  scene.activeCamera = camera;
  camera.getViewMatrix(true);
  scene.updateTransformMatrix(true);
  const ground = part('_world_1', 0);
  ground.metadata = { terrain: true };
  hero = part('hero', 7);
  other = part('neighbour', 12);
});
afterEach(() => engine.dispose());

const setup = async () => {
  const { shot, update } = await captureLive(scene);
  const reshape = vi.fn();
  const camera = { position: [0, 0, 0], fov: 0 };
  const stage = { renderer: { camera }, models: [{}, { reshape }] } as unknown as RayStage;
  return { shot, update, stage, reshape, view: camera };
};

it('tracks a shared material across camera culling, motion and temporary equipment hiding', async () => {
  const { shot, update, stage, reshape, view } = await setup();
  const refresh = vi.fn();
  const draw = shot.draws[1];
  expect(draw.positions.length).toBe(18);
  scene.getActiveMeshes().push(other);
  hero.position.set(-3, 4, 12);
  hero.computeWorldMatrix(true);
  camera.alpha += 0.85;
  camera.fov = 0.7;
  camera.getViewMatrix(true);
  scene.updateTransformMatrix(true);
  expect(update(stage, refresh)).toBe(true);
  expect(view.position[2]).toBeCloseTo(-camera.globalPosition.z);
  expect(view.fov).toBeCloseTo(0.7);
  expect(reshape).toHaveBeenCalledTimes(1);
  expect(refresh).toHaveBeenCalledWith(1, draw);
  expect(Array.from(draw.positions.slice(0, 3))).toEqual([-3, 4, -12]);
  expect(Array.from(draw.positions.slice(9, 12))).toEqual([12, 2, -3]);
  hero.setEnabled(false);
  expect(update(stage)).toBe(true);
  expect(draw.positions.slice(0, 9).every((x, i) => x === draw.positions[i % 3])).toBe(true);
  expect(draw.positions[9]).toBe(12);
  hero.setEnabled(true);
  expect(update(stage)).toBe(true);
  expect(draw.positions[0]).toBe(-3);
});

it('updates the pose of the GPU-skinned body from its bind data each frame', async () => {
  hero.skeleton = new Skeleton('body', 'body', scene);
  const palette = new Float32Array(16);
  Matrix.Identity().copyToArray(palette);
  vi.spyOn(hero.skeleton, 'getTransformMatrices').mockReturnValue(palette);
  hero.setVerticesData('matricesIndices', new Float32Array(12), false, 4);
  hero.setVerticesData(
    'matricesWeights',
    Float32Array.of(1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0),
    false,
    4
  );
  const { shot, update, stage } = await setup();
  Matrix.Translation(0, 3, 6).copyToArray(palette);
  for (let i = 0; i < 2; i++) {
    expect(update(stage)).toBe(true);
    expect(Array.from(shot.draws[1].positions.slice(0, 3))).toEqual([7, 5, -9]);
  }
  expect(hero.getVerticesData('position')![1]).toBe(0);
});

it('invalidates on streamed meshes and gear replacements, not camera turns', async () => {
  const { stage, update } = await setup();
  part('added', 8);
  expect(update(stage)).toBe(false);
  const next = await setup();
  expect(next.update(next.stage)).toBe(true);
  hero.metadata.diffuseTexture = {};
  expect(next.update(next.stage)).toBe(false);
});

it('never writes a new pose or inlay into a released render batch', async () => {
  const { stage, reshape, update } = await setup();
  stage.models[1] = undefined;
  const refresh = vi.fn();
  hero.position.set(-5, 4, 12);
  hero.computeWorldMatrix(true);
  expect(update(stage, refresh)).toBe(true);
  expect(reshape).not.toHaveBeenCalled();
  expect(refresh).not.toHaveBeenCalled();
});
