import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine';
import { ArcRotateCamera, Mesh, Scene, Vector3 } from '../libs/babylon/exports';
import { capture, frameInn } from './capture';
import { extractGeometry, type GeometryPart } from './geometry';
import { readSurface } from './material';
import { relief } from './dusk';

vi.mock('./geometry', () => ({ extractGeometry: vi.fn() }));
vi.mock('./material', () => ({ readSurface: vi.fn() }));
vi.mock('./terrain', () => ({
  bakeTerrain: (_: unknown, uvs: Float32Array) => ({
    width: 1,
    height: 1,
    uvs,
    rgba: new Uint8Array([7, 13, 21, 255]),
  }),
}));
vi.mock('raysynapse', () => ({}));
let engine: NullEngine, scene: Scene, ground: GeometryPart;
const tex = {
  width: 2,
  height: 1,
  name: 'tile_ston04',
  alpha: 1,
  key: 'stone',
  pixels: Uint8Array.from([245, 222, 204, 255, 35, 30, 24, 255]),
  character: false,
  cutout: false,
  cutoff: 0,
  emissive: false,
  blended: false,
  doubleSided: false,
};
beforeEach(() => {
  engine = new NullEngine({
    renderWidth: 1280,
    renderHeight: 720,
    textureSize: 512,
    deterministicLockstep: false,
    lockstepMaxSteps: 4,
  });
  scene = new Scene(engine);
  scene.activeCamera = new ArcRotateCamera(
    'arc',
    0.2,
    0.55,
    13,
    new Vector3(135.5, 1.65, 131.5),
    scene
  );
  frameInn(scene);
  scene.activeCamera.getViewMatrix(true);
  scene.updateTransformMatrix(true);
  const mesh = new Mesh('_world_1', scene);
  ground = {
    mesh,
    material: scene.defaultMaterial,
    positions: new Float32Array([134, 2, 130, 135, 2, 130, 135, 2, 131]),
    uvs: new Float32Array([0, 0, 1, 0, 1, 1]),
    indices: new Uint32Array([0, 1, 2]),
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
  };
  vi.mocked(extractGeometry).mockReturnValue([ground]);
});
afterEach(() => engine.dispose());

it('preserves the fixed camera, FOV and screen coordinates when changing handedness', async () => {
  const shot = await capture(scene);
  expect((shot.fov * 180) / Math.PI).toBeCloseTo(43, 4);
  const view = scene.getTransformMatrix().m;
  const eye = Vector3.FromArray(shot.position),
    forward = Vector3.FromArray(shot.direction),
    up = Vector3.FromArray(shot.up);
  const right = Vector3.Cross(forward, up);
  for (const [x, y, z] of [
    [135, 2, 131],
    [136, 3, 130],
    [134, 4, 142],
    [138, 1, 134],
  ]) {
    const d = new Vector3(x, y, -z).subtract(eye);
    const scale = 360 / (Vector3.Dot(d, forward) * Math.tan(shot.fov / 2));
    const w = x * view[3] + y * view[7] + z * view[11] + view[15];
    const screenX = 640 * (1 + (x * view[0] + y * view[4] + z * view[8] + view[12]) / w);
    const screenY = 360 * (1 - (x * view[1] + y * view[5] + z * view[9] + view[13]) / w);
    expect(Math.abs(screenX - (640 + scale * Vector3.Dot(d, right)))).toBeLessThan(0.01);
    expect(Math.abs(screenY - (360 - scale * Vector3.Dot(d, up)))).toBeLessThan(0.01);
  }
});
it('batches a shared prop without mutating the Babylon mesh buffers', async () => {
  const prop = { ...ground, mesh: new Mesh('wall', scene) };
  vi.mocked(extractGeometry).mockReturnValue([ground, prop, prop]);
  vi.mocked(readSurface).mockResolvedValue(tex);
  const shot = await capture(scene);
  expect(shot.draws).toHaveLength(2);
  expect(Array.from(shot.draws[1].indices)).toEqual([0, 1, 2, 3, 4, 5]);
  expect(shot.draws[1].positions[2]).toBe(-130);
  expect(ground.positions[2]).toBe(130);
});
it('derives roughness and cavity for dark stone seams without changing the source', () => {
  const before = tex.pixels.slice();
  const { normal, orm } = relief(tex);
  expect(orm[4]).toBeLessThan(orm[0]);
  expect(orm[5]).toBeGreaterThan(orm[1]);
  expect(orm[6]).toEqual(0);
  expect(normal[2]).toBeGreaterThan(240);
  expect(tex.pixels).toEqual(before);
});

it('rejects stale Lorencia geometry when entering Devias', async () => {
  await expect(capture(scene, undefined, 2)).rejects.toThrow('Unexpected terrain mesh for Devias');
});
