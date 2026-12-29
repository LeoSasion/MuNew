import { it, expect, vi } from 'vitest';
import { Observable } from '@babylonjs/core/Misc/observable';
import type { ShaderMaterial } from '../libs/babylon/exports';
import { GameOptions, setGameOption } from '../common/gameOptions';
import { syncRenderingStyle, toonTerrainDefines } from '../common/renderingStyle';
import { registerTerrainMaterial, syncTerrainDefines, terrainCsmDefines } from './shadows';

it('rebuilds on actual terrain define changes only, even with shadow casting disabled', () => {
  const { lightingQuality, renderingStyle } = GameOptions;
  const markDirty = vi.fn();
  const dispose = new Observable<ShaderMaterial>();
  const material = { options: {}, markDirty, onDisposeObservable: dispose } as unknown as ShaderMaterial;
  registerTerrainMaterial(material);
  let previous = '';
  try {
    for (const tier of [0, 1, 2, 0, 2]) {
      setGameOption('lightingQuality', tier);
      for (const style of [0, 1, 2, 2, 3, 2, 1, 0]) {
        setGameOption('renderingStyle', style);
        syncRenderingStyle();
        const defines = [...terrainCsmDefines(), ...toonTerrainDefines()];
        syncTerrainDefines();
        syncTerrainDefines();
        expect(markDirty).toHaveBeenCalledTimes(previous === defines.join() ? 0 : 1);
        expect(material.options.defines).toEqual(defines);
        previous = defines.join();
        markDirty.mockClear();
      }
    }
  } finally {
    dispose.notifyObservers(material);
    setGameOption('lightingQuality', lightingQuality);
    setGameOption('renderingStyle', renderingStyle);
    syncRenderingStyle();
    syncTerrainDefines();
  }
});
