import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

const core = ['EncTerrain1.obj', 'EncTerrain1.att', 'TerrainHeight.OZB', 'EncTerrain1.map']
  .map(name => './game-assets/World1/' + name);

function hint(worlds: string) {
  vi.stubGlobal('document', { querySelector: (selector: string) =>
    selector === 'meta[name="munew-terrain-gzip"]' ? { getAttribute: () => worlds } : null });
}

it('allows only the listed local terrain inputs to overlap the first gzip probe', async () => {
  hint('1 3');
  const { fetchAssetBytes } = await import('./compressedAssets');
  const calls: string[] = [];
  let finish!: () => void;
  const waiting = new Promise<void>(resolve => { finish = resolve; });
  vi.stubGlobal('fetch', async (url: string) => {
    calls.push(url);
    await waiting;
    return new Response(new Uint8Array([1]));
  });
  const others = ['./game-assets/World11/EncTerrain11.obj', './game-assets/World1/EncTerrain2.att',
    './game-assets-v097d/World1/TerrainHeight.OZB', './game-assets/Player/player.glb',
    'https://example.org/game-assets/World1/TerrainHeight.OZB'];
  const task = Promise.all([...core, ...others].map(fetchAssetBytes));
  expect(calls).toEqual(core.map(name => name + '.gz'));
  finish();
  await task;
  expect(calls).toEqual([...core, ...others].map(name => name + '.gz'));
});

it('uses original terrain bytes on a stale build hint and disables missing sidecars', async () => {
  hint('1');
  const { fetchAssetBytes, sidecarsAvailable } = await import('./compressedAssets');
  const calls: string[] = [];
  vi.stubGlobal('fetch', async (url: string) => {
    calls.push(url);
    return url.endsWith('.gz') ? new Response('missing', { status: 404 }) : new Response(new Uint8Array([9]));
  });
  for (const bytes of await Promise.all(core.map(fetchAssetBytes))) expect(bytes[0]).toBe(9);
  expect(sidecarsAvailable()).toBe(false);
  await fetchAssetBytes(core[0]);
  expect(calls.at(-1)).toBe(core[0]);
  expect(calls.length).toBe(9);
});
