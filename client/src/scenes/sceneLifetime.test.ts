import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine';
import { ArcRotateCamera, Mesh, Scene, Vector3 } from '../libs/babylon/exports';
import { getEmptyTexture } from '../libs/babylon/emptyTexture';
import { getShadowMaterial } from '../common/objectShadow';
import { applySceneLook, requestGlowProbe, updateSceneLook } from './sceneLook';

const { options, packs, syncMaterialQuality, syncTexturePack } = vi.hoisted(() => ({
  options: new Set<() => void>(),
  packs: new Set<() => void>(),
  syncMaterialQuality: vi.fn(),
  syncTexturePack: vi.fn(),
}));
vi.mock('../common/gameOptions', () => ({
  GameOptions: { postProcessing: true, glow: 5, materialQuality: 0, materialDetail: 5 },
  onGameOptionsChanged: (fn: () => void) => {
    options.add(fn);
    return () => options.delete(fn);
  },
}));
vi.mock('../common/texturePacks', () => ({
  onTexturePackChanged: (fn: () => void) => {
    packs.add(fn);
    return () => packs.delete(fn);
  },
}));
vi.mock('../common/modelLoader', () => ({ syncMaterialQuality, syncTexturePack }));
vi.mock('../common/itemMaterial', () => ({ syncPbrDetail: () => {} }));
vi.mock('../common/pbrMaps', () => ({}));
vi.mock('../common/itemEffectMode', () => ({ improvedItemEffectsOn: () => true }));
vi.mock('../lighting/director', () => ({}));
vi.mock('../lighting/keyRig', () => ({}));
vi.mock('../libs/mu/tileTextureArray', () => ({}));

let engine: NullEngine;
let a: Scene;
let b: Scene;
beforeEach(() => {
  engine = new NullEngine();
  a = new Scene(engine);
  b = new Scene(engine);
});
afterEach(() => {
  engine.dispose();
  vi.clearAllMocks();
});

it('shares shadow materials and placeholders only within their live scene', () => {
  const first = getShadowMaterial(a, 0);
  const second = getShadowMaterial(b, 0);
  expect(second.diffuseTexture).toBe(getEmptyTexture(b));
  expect(first.diffuseTexture).not.toBe(second.diffuseTexture);
  expect(getShadowMaterial(a, 0)).toBe(first);
  first.dispose();
  const texture = getEmptyTexture(a);
  texture.dispose();
  expect(getEmptyTexture(a)).not.toBe(texture);
  expect(getShadowMaterial(a, 0)).not.toBe(first);
  a.dispose();
  expect(getShadowMaterial(b, 0)).toBe(second);
});

const lookFor = (scene: Scene) =>
  applySceneLook(scene, new ArcRotateCamera('cam', 0, 0, 10, Vector3.Zero(), scene));

it('probes each scene independently and removes only its own hooks on disposal', () => {
  const host = globalThis as Record<string, unknown>;
  const first = lookFor(a);
  const second = lookFor(b);
  const debug = host.muMat;
  expect(typeof debug).toBe('function');
  new Mesh('halo', a).metadata = { glowOwnMaterial: true };
  updateSceneLook(a, first);
  updateSceneLook(b, second);
  expect(first.glow.isEnabled).toBe(true);
  expect(second.glow.isEnabled).toBe(false);
  new Mesh('halo', b).metadata = { glowOwnMaterial: true };
  requestGlowProbe();
  updateSceneLook(a, first);
  updateSceneLook(b, second);
  expect(second.glow.isEnabled).toBe(true);
  a.dispose();
  for (const fn of options) fn();
  for (const fn of packs) fn();
  expect(syncMaterialQuality.mock.calls.map(([scene]) => scene === b)).toEqual([true]);
  expect(syncTexturePack.mock.calls.map(([scene]) => scene === b)).toEqual([true]);
  expect(host.muMat).toBe(debug);
  b.dispose();
  expect(host.muMat).toBeUndefined();
  expect(options.size).toBe(0);
  expect(packs.size).toBe(0);
});

it('rechecks sources immediately after a disabled interval, even without a probe request', () => {
  const look = lookFor(a);
  updateSceneLook(a, look);
  expect(look.glow.isEnabled).toBe(false);
  const intensity = look.glow.intensity;
  look.glow.intensity = 0;
  new Mesh('halo', a).metadata = { glowOwnMaterial: true };
  updateSceneLook(a, look);
  expect(look.glow.isEnabled).toBe(false);
  look.glow.intensity = intensity;
  updateSceneLook(a, look);
  expect(look.glow.isEnabled).toBe(true);
});
