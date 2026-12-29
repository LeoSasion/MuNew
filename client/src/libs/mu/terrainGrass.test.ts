import { afterEach, expect, it, vi } from 'vitest';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine';
import '@babylonjs/core/Meshes/thinInstanceMesh';
import { Mesh, Plane, Scene, Texture } from '../babylon/exports';
import { TWFlags } from '../../common/terrain/consts';
import { createGrassField } from './terrainGrass';

vi.mock('../../maps', () => ({ maps: {} }));
vi.mock('../../common/gameOptions', () => ({ GameOptions: {} }));
vi.mock('../../lighting/director', () => ({}));
vi.mock('../../lighting/clouds', () => ({ CLOUD_UNIFORMS: [] }));
vi.mock('../../scenes/shadows', () => ({ registerTerrainMaterial() {} }));
vi.mock('../../weather/ambientWeather', () => ({ GROUND_WIND: [-1, 0] }));
vi.mock('../../weather/grassBurn', () => ({ setGrassProbe() {}, setGroundProbe() {} }));
vi.mock('../../weather/snowCover', () => ({}));
vi.mock('./terrainGrassCards', () => ({ GRASS_CARD_SLOTS: 3 }));
vi.mock('./terrainOverlay', () => ({ SNOW_COVER: { colour: [1, 1, 1] } }));
vi.mock('./terrainLighting', () => ({
  TERRAIN_LIGHT_UNIFORMS: [], TERRAIN_CSM_SAMPLERS: [],
  terrainLightSamplers: () => [], terrainLightDefines: () => [],
  terrainLightDeclarationsGlsl: () => '', terrainSkyLightGlsl: () => '',
  terrainGroundLightGlsl: () => '', terrainOutputDecodeGlsl: () => '',
}));

let engine: NullEngine;
afterEach(() => {
  vi.restoreAllMocks();
  engine.dispose();
});

it('uploads only changed grass tiles and keeps the entire CPU array for recovery', () => {
  engine = new NullEngine();
  const scene = new Scene(engine);
  const layer1 = new Uint8Array(256 * 256).fill(9);
  const attributes = new Uint16Array(layer1.length);
  const alpha = new Uint8Array(layer1.length);
  layer1.fill(0, 0, 9);
  layer1[5] = 1; // Cutout, followed by a hole and two half-painted tiles.
  attributes[6] = TWFlags.NoGround;
  alpha[8] = 1;
  const field = createGrassField(scene, {
    layer1, layer2: layer1, attributes, alpha, cutout: 1,
    light: new Float32Array(layer1.length * 3), height: new Float32Array(layer1.length),
    density: 1, blade: 'simple', cards: { slots: new Set([0, 1]), ramp: new Texture(null, scene) },
  })!;
  field.step();
  const mesh = scene.meshes[0] as Mesh;
  const upload = vi.spyOn(scene.getEngine(), 'updateDynamicVertexBuffer');
  const frustum = vi.spyOn(scene, 'frustumPlanes', 'get');
  const stride = 8 * 4; // 8 blades at density 1, four floats per attribute
  const bytes = stride * 4;
  function frame(left: number, right: number) {
    upload.mockClear();
    frustum.mockReturnValue([new Plane(1, 0, 0, -left - 0.5), new Plane(-1, 0, 0, right - 0.5)]);
    scene.getTransformMatrix().setTranslationFromFloats(left, 0, right);
    scene.onBeforeActiveMeshesEvaluationObservable.notifyObservers(scene);
    return upload.mock.calls.map(([, data, offset]) => [offset, (data as Float32Array).byteLength]);
  }
  const roots = () => mesh.getVertexBuffer('iRoot')!.getData() as Float32Array;
  frame(0, 10);
  expect(mesh.forcedInstanceCount).toBe(5 * 8);
  const full = roots().slice();
  expect(frame(0, 2)).toEqual([]);
  expect(mesh.forcedInstanceCount).toBe(2 * 8);
  expect(frame(0, 4)).toEqual([[bytes * 2, bytes * 2], [bytes * 2, bytes * 2]]);
  expect(frame(0, 4)).toEqual([]);
  expect(frame(1, 4)).toEqual([[0, bytes * 3], [0, bytes * 3]]);
  expect(roots().slice(0, stride * 3)).toEqual(full.slice(stride, stride * 4));
  expect(roots().length).toBe(full.length);
  frame(10, 12);
  expect(mesh.isVisible).toBe(false);
  frame(0, 10);
  expect(roots()).toEqual(full);
  field.dispose();
});
