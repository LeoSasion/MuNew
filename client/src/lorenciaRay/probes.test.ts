import { expect, it, vi } from 'vitest';
import type { Renderer } from 'raysynapse';
import { probeGrid } from '../worldRay/probes';
import { lantern } from './lantern';
import { captureFeatures, type RayStage } from './pipeline';
import type { InnLights } from './dusk';
import type { Shot } from './capture';

vi.mock('raysynapse', () => ({}));

function room() {
  let eye = [175.96, 2.89, -132.68];
  const renderer = {
    effects: {
      ambientOcclusion: { enabled: false, quality: 'high' },
      contactShadows: {},
      finish: {},
      fog: {},
    },
    lighting: {},
    camera: { position: { toArray: () => eye }, direction: [0, 0, -1] },
    addLight: () => ({}),
    addFire: () => ({}),
    stats: { indirectLight: { technique: 'probes', limited: true, bytes: 12582912 } },
  } as unknown as Renderer;
  const tick = lantern(
    { renderer, models: [], errors: [] } as RayStage,
    { draws: [] } as unknown as Shot,
    { torches: [], door: {} } as unknown as InnLights
  );
  return {
    renderer,
    tick,
    enter: () => {
      eye = [124, 3.1, -132];
    },
  };
}

it('reserves the extended diffuse grid and keeps traced contacts paired with active probes', () => {
  expect(probeGrid).toMatchObject({
    diffuseGrid: true,
    diffuseTextureMips: true,
    diffuseDraws: 2048,
  });
  const {
    renderer: { effects },
  } = room();
  expect(effects).toMatchObject({
    indirect: 1,
    diffuseLight: 'probes',
    probeTracing: 'software',
    lightPoints: 'everyPixel',
    ambientOcclusion: { enabled: true, quality: 'traced', radius: 0.72 },
  });
  expect(effects.ambientOcclusion.strength).toBeGreaterThan(0);
  expect(effects.ambientOcclusion.strength).toBeLessThanOrEqual(1);
});

it('keeps the manual exposure curve and attenuates skylight smoothly across the tavern door', () => {
  const { renderer: r, tick, enter } = room();
  const outside = r.effects.environmentScale;
  expect(r.lighting.exposure).toBeCloseTo(1.09);
  expect(outside).toBeGreaterThan(0.608);
  enter();
  tick(0);
  expect(r.effects.environmentScale).toBe(outside);
  tick(0.04);
  const threshold = r.effects.environmentScale;
  expect(threshold).toBeLessThan(outside);
  tick(5);
  expect(r.effects.environmentScale).toBeLessThan(threshold);
  expect(r.effects.environmentScale).toBeGreaterThan(0);
  expect(r.lighting.exposure).toBeCloseTo(1.312);
  expect(r.effects.finish.contrast).toBe(1.447);
});

it('retains the actual GI technique and limitation independently of the AO request', () => {
  const { renderer } = room();
  const features = captureFeatures(renderer);
  expect(features.requestedOcclusion).toBe('traced');
  expect(features.indirectLight).toEqual({ technique: 'probes', limited: true, bytes: 12582912 });
  renderer.effects.ambientOcclusion.enabled = false;
  expect(captureFeatures(renderer).requestedOcclusion).toBe('off');
});
