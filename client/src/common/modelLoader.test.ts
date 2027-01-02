import { expect, it, vi } from 'vitest';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine';
import { Scene, SceneLoader } from '../libs/babylon/exports';
import type { World } from '../ecs/world';
import { evictContainers, loadBMD, warmGLTF } from './modelLoader';

const { rig, download } = vi.hoisted(() => ({ rig: vi.fn(), download: vi.fn() }));
vi.mock('./utils', () => ({ downloadDataBytesBuffer: download }));
vi.mock('./BMD', () => ({ BMDReader: class { read(bytes: unknown) { return bytes; } } }));
vi.mock('./playerRig', () => ({ loadRig: rig }));
vi.mock('./materialQuality', () => ({ isCharacterAsset: () => false }));
vi.mock('./itemMaterial', () => ({}));
vi.mock('./texturePacks', () => ({}));
vi.mock('./pbrMaps', () => ({}));
vi.mock('./compressedAssets', () => ({
  fetchAsset: async () => ({ bytes: new Uint8Array(1), fromSidecar: false }),
  sidecarsAvailable: () => false,
}));
vi.mock('./resolveUrlToDataFolder', () => ({ resolveUrlToDataFolder: (path: string) => path }));

it('rejects all callers of a failed BMD request and retries the next request', async () => {
  const bytes = new Uint8Array([1, 2, 3]);
  download.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(bytes);
  const fetch = () => loadBMD('/Object1/example.bmd');
  const results = await Promise.allSettled([fetch(), fetch()]);
  expect(results.map(x => x.status)).toEqual(['rejected', 'rejected']);
  await expect(fetch()).resolves.toBe(bytes);
  expect(download).toHaveBeenCalledTimes(2);
});

it('isolates scenes and discards only the late parse on eviction and replacement', async () => {
  const engine = new NullEngine();
  const a = new Scene(engine);
  const b = new Scene(engine);
  const asset = () => ({ meshes: [], skeletons: [], animationGroups: [], dispose: vi.fn() });
  const stale = asset(), newer = asset(), other = asset();
  let finish!: (value: unknown) => void;
  rig.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }))
    .mockResolvedValueOnce(newer).mockResolvedValueOnce(other);
  const warm = (scene: Scene) => warmGLTF('/Object1/player.glb', { scene } as World);
  try {
    const first = warm(a);
    evictContainers(a, '/Object1/');
    await Promise.all([warm(a), warm(a), warm(b)]);
    finish(stale);
    await first;
    await Promise.all([warm(a), warm(b)]);
    expect(rig).toHaveBeenCalledTimes(3);
    expect(stale.dispose).toHaveBeenCalledTimes(1);
    expect(newer.dispose).not.toHaveBeenCalled();
    a.dispose();
    await warm(b);
    expect(other.dispose).not.toHaveBeenCalled();
    expect(rig).toHaveBeenCalledTimes(3);
  } finally {
    engine.dispose();
  }
});

it('preserves the folder in Babylon image keys even for GLBs with the same leaf name', async () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const parse = vi.spyOn(SceneLoader, 'LoadAssetContainerAsync').mockRejectedValue(new Error('test file'));
  try {
    for (const folder of ['Object74', 'Object75']) {
      await warmGLTF(`./game-assets/${folder}/Object98.glb`, { scene } as World);
    }
    expect(parse.mock.calls.map(([root, file]) => root + (file as File).name)).toEqual([
      './game-assets/Object74/Object98.glb',
      './game-assets/Object75/Object98.glb',
    ]);
  } finally {
    parse.mockRestore();
    engine.dispose();
  }
});
