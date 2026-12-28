import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Scene } from '../libs/babylon/exports';
import { downloadDataFile } from '../libs/mu/dataFolder';
import { loadEffectTexture } from './effectTexture';

vi.mock('../libs/mu/dataFolder', () => ({
  downloadDataFile: vi.fn(async () => new Uint8Array(28)),
  hasDataFile: () => true,
}));
vi.mock('../libs/mu/sprites', () => ({ loadMuSprite: async () => ({ url: 'borrowed' }) }));
vi.mock('../libs/babylon/exports', async () => {
  const { Observable } = await import('@babylonjs/core/Misc/observable');
  class Texture {
    onDisposeObservable = new Observable();
    constructor(url: string, _scene: Scene, _a: unknown, _b: unknown, _c: unknown,
      ready: () => void, fail: (msg: string) => void) {
      queueMicrotask(() => url === 'bad' ? fail('bad decode') : ready());
    }
    dispose() {
      this.onDisposeObservable.notifyObservers(this);
      this.onDisposeObservable.clear();
    }
  }
  return { Texture };
});

beforeEach(() => {
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('owned');
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

it('shares JPEG bytes across scenes but owns a separate texture in each', async () => {
  const a = {} as Scene, b = {} as Scene;
  const first = loadEffectTexture(a, 'a.ozj');
  expect(loadEffectTexture(a, 'a.ozj')).toBe(first);
  const second = loadEffectTexture(b, 'a.ozj');
  expect(await first).not.toBe(await second);
  expect(downloadDataFile).toHaveBeenCalledTimes(1);
  (await first).dispose();
  expect(URL.revokeObjectURL).toHaveBeenCalledTimes(1);
  expect(loadEffectTexture(b, 'a.ozj')).toBe(second);
  expect(await loadEffectTexture(a, 'a.ozj')).not.toBe(await first);
});

it('disposes a failed texture and permits a fresh request', async () => {
  const scene = {} as Scene;
  vi.mocked(URL.createObjectURL).mockReturnValueOnce('bad');
  await expect(loadEffectTexture(scene, 'a.ozj')).rejects.toThrow('bad decode');
  expect(URL.revokeObjectURL).toHaveBeenCalledTimes(1);
  expect(URL.revokeObjectURL).toHaveBeenCalledWith('bad');
  await expect(loadEffectTexture(scene, 'a.ozj')).resolves.toBeDefined();
  expect(downloadDataFile).toHaveBeenCalledTimes(2);
});

it('leaves borrowed OZT URLs alone', async () => {
  const t = await loadEffectTexture({} as Scene, 'x.ozt');
  t.dispose();
  expect(URL.revokeObjectURL).not.toHaveBeenCalled();
  expect(downloadDataFile).not.toHaveBeenCalled();
});
