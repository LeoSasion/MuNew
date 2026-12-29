import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine';
import { Mesh, RawTexture, Scene, type Effect } from '../libs/babylon/exports';
import { bindCloudTexture, disposeClouds } from '../lighting/clouds';
import { createItemMaterial, createItemPbrMaterial, livePbrMaterials } from './itemMaterial';

vi.mock('../libs/mu/sprites', () => ({ loadMuSprite: () => new Promise(() => {}) }));
vi.mock('../lighting/director', () => ({ lookDirector: () => null }));
vi.mock('../lighting/keyRig', () => ({ skyLightOf: () => null, sunLightOf: () => null }));
vi.mock('../lighting/profiles', () => ({ SKY_CLOUDS_DEFAULT: 0 }));
vi.mock('./pointLightPool', () => ({ pointLightPoolSize: () => 0 }));
vi.mock('./itemVisualTier', () => ({}));
vi.mock('../weather/snowCaps', () => ({
  SNOW_CAP_COLOUR: [0.97, 0.975, 0.99], SNOW_CAP_KNEE_FULL: 0.45, SNOW_CAP_KNEE_THIN: 0.85,
}));
vi.mock('./pbrMaps', () => ({
  pbrMapsFor: (t: { maps?: unknown }) => t.maps,
  pbrPlaceholders: () => ({ normal: flat, metallicRoughness: flat, black: flat }),
}));

let engine: NullEngine, scene: Scene, flat: RawTexture;
beforeEach(() => {
  engine = new NullEngine();
  scene = new Scene(engine);
  flat = RawTexture.CreateRGBATexture(new Uint8Array(4), 1, 1, scene);
});
afterEach(() => {
  engine.dispose();
  vi.restoreAllMocks();
});

it('keeps one cloud field per scene and releases all fields on reset', () => {
  const other = new Scene(engine);
  const setTexture = vi.fn();
  const bind = (s: Scene) => {
    bindCloudTexture({ setTexture } as unknown as Effect, s);
    return setTexture.mock.calls.at(-1)![1] as RawTexture;
  };
  const first = bind(scene);
  const second = bind(other);
  expect(second).not.toBe(first);
  expect(bind(scene)).toBe(first);
  first.dispose();
  expect(bind(scene)).not.toBe(first);
  expect(bind(other)).toBe(second);
  disposeClouds();
  expect(scene.textures).not.toContain(first);
  expect(scene.textures.some(t => t.name === 'cloudNoise')).toBe(false);
  expect(other.textures).not.toContain(second);
});

it.each([false, true])('binds coverage and emissive once, including before ready (GPU %s)', gpu => {
  if (gpu) vi.spyOn(engine, 'isWebGPU', 'get').mockReturnValue(true);
  const material = createItemPbrMaterial(scene);
  const mesh = new Mesh('item', scene);
  const maps = { emissive: {}, normal: flat, metallicRoughness: flat };
  mesh.metadata = { diffuseTexture: { maps }, coverage: 0 };
  const setFloat = vi.fn(), setTexture = vi.fn();
  const fx = { setFloat, setTexture, setFloat2() {}, setFloat3() {}, setFloat4() {} } as unknown as Effect;
  vi.spyOn(material, 'getEffect').mockReturnValue(fx);
  function bind(alpha: number, expected: unknown) {
    setFloat.mockClear();
    setTexture.mockClear();
    material.AttachAfterBind(mesh, fx);
    material.onBindObservable.notifyObservers(mesh);
    expect(setFloat.mock.calls.filter(([k]) => k === 'muCoverage')).toEqual([['muCoverage', alpha]]);
    const emits = setTexture.mock.calls.filter(([k]) => k === 'muEmissiveSampler');
    expect(emits).toHaveLength(1);
    expect(emits[0][1]).toBe(expected);
    expect(setTexture.mock.calls.filter(([k]) => /^(chrome|shiny)2?Sampler$/.test(k))).toHaveLength(gpu ? 4 : 0);
  }
  bind(gpu ? 0 : 1, gpu ? maps.emissive : flat);
  scene.onReadyObservable.notifyObservers(scene);
  bind(0, maps.emissive);
  mesh.metadata = { diffuseTexture: {} };
  bind(1, flat);
});

it('releases callbacks and the PBR registry both before and after readiness', async () => {
  const other = new Scene(engine);
  const initial = scene.onBeforeRenderObservable.observers.length;
  for (const s of [scene, other, scene]) {
    const pbr = createItemPbrMaterial(s);
    const standard = createItemMaterial(s);
    if (s === other) s.onReadyObservable.notifyObservers(s);
    pbr.dispose();
    standard.dispose();
    expect(livePbrMaterials()).not.toContain(pbr);
  }
  await new Promise(resolve => setTimeout(resolve, 0));
  for (const s of [scene, other]) {
    expect(s.onBeforeRenderObservable.observers).toHaveLength(initial);
    expect(s.onReadyObservable.observers).toHaveLength(0);
    expect(s.textures.filter(t => t.name.startsWith('legacy_'))).toHaveLength(4);
  }
});
