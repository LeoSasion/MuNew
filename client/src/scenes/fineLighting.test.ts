import { expect, it, vi } from 'vitest';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine';
import {
  ArcRotateCamera, RenderTargetTexture, Scene, ShadowGenerator, Vector3,
} from '../libs/babylon/exports';
import { GameOptions, setGameOptions } from '../common/gameOptions';
import { lightingTier } from '../common/lightingQuality';
import { createKeyRig, sunLightOf } from '../lighting/keyRig';
import { CLASSIC_SHADOW_POLICY } from '../lighting/shadowPolicy';
import { disposeShadows, syncShadows, terrainCsmDefines } from './shadows';

it('switches the model and terrain filters together and releases stale cascades', () => {
  const engine = new NullEngine();
  // NullEngine has no GPU. Exercise Babylon's CSM state changes and shader
  // selection without allocating the depth array or drawing a frame.
  engine._features.supportCSM = true;
  engine._features.supportShadowSamplers = true;
  const depth = vi.spyOn(RenderTargetTexture.prototype, 'createDepthStencilTexture')
    .mockImplementation(() => {});
  const scene = new Scene(engine);
  scene.activeCamera = new ArcRotateCamera('test', 0, 1, 10, Vector3.Zero(), scene);
  createKeyRig(scene);
  const sun = sunLightOf(scene)!;
  const { fineLighting, lightingQuality, shadows } = GameOptions;
  const sync = () => syncShadows(scene, lightingTier(), CLASSIC_SHADOW_POLICY);
  try {
    for (const fine of [false, true, false]) {
      setGameOptions({ lightingQuality: 2, shadows: true, fineLighting: fine });
      sync();
      const csm = sun.getShadowGenerator() as ShadowGenerator;
      expect(csm.filter).toBe(ShadowGenerator.FILTER_PCSS);
      expect(csm.filteringQuality).toBe(
        fine ? ShadowGenerator.QUALITY_HIGH : ShadowGenerator.QUALITY_MEDIUM
      );
      expect(terrainCsmDefines().includes('#define CSM_FINE_PCF')).toBe(fine);
      sync();
      expect(sun.getShadowGenerator()).toBe(csm);
    }
    setGameOptions({ fineLighting: true, shadows: false });
    sync();
    expect(terrainCsmDefines()).not.toContain('#define CSM_FINE_PCF');
    expect(sun.getShadowGenerator()).toBeFalsy();
  } finally {
    disposeShadows();
    setGameOptions({ fineLighting, lightingQuality, shadows });
    engine.dispose();
    depth.mockRestore();
  }
});
