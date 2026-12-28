import { afterEach, expect, it, vi } from 'vitest';

const download = vi.hoisted(() => vi.fn());
vi.mock('./dataFolder', () => ({
  DATA_FOLDER: './Data/',
  hasDataFile: () => true,
  downloadDataFile: download,
}));
vi.mock('../../version', () => ({
  loadVersionUi: async () => ({
    preload: {
      pregameSprites: ['shared.OZT'],
      worldSprites: ['Shared.OZT', 'bar.OZT', 'new_Master_Icon.OZJ', 'new_Master_non_Icon.OZJ'],
    },
  }),
}));

afterEach(() => {
  download.mockReset();
  vi.unstubAllGlobals();
  vi.resetModules();
});

function setup() {
  const catalog = {
    'interface/shared.ozt': '1'.repeat(24) + '.png',
    'interface/bar.ozt': '2'.repeat(24) + '.webp',
    'interface/invalid.ozt': '../invalid.webp',
  };
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: () => catalog })));
  const decode = vi.fn(async () => {});
  vi.stubGlobal('Image', class {
    naturalWidth = 32;
    naturalHeight = 64;
    decode = decode;
  });
  return decode;
}

it('decodes shared sheets once, keeps them on logout and warms master icons only on demand', async () => {
  const decode = setup();
  const sprites = await import('./sprites');
  const preload = await import('./preloadSprites');
  await preload.preloadPregameSprites();
  await Promise.all([preload.preloadWorldSprites(), preload.preloadWorldSprites()]);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(decode).toHaveBeenCalledTimes(2);
  expect(download).not.toHaveBeenCalled();
  expect(sprites.peekInterfaceSprite('bar.OZT')?.url).toMatch(/\.webp$/);
  preload.clearWorldSprites();
  expect(sprites.peekInterfaceSprite('bar.OZT')).toBeNull();
  expect(sprites.peekInterfaceSprite('shared.OZT')?.url).toMatch(/\.png$/);
  const jpeg = new Uint8Array(36);
  jpeg.set([255, 216, 255, 192, 0, 8, 8, 0, 1, 0, 1], 24);
  download.mockResolvedValue(jpeg);
  preload.preloadMasterIcons();
  await preload.preloadWorldSprites();
  expect(download).toHaveBeenCalledTimes(2);
  preload.clearWorldSprites();
});

it('falls back to the source on decode failure or invalid name and permits retry', async () => {
  const decode = setup().mockRejectedValueOnce(new Error('decode'));
  const { loadInterfaceSprite } = await import('./sprites');
  download.mockRejectedValue(new Error('raw'));
  for (const name of ['bar.OZT', 'invalid.OZT']) {
    await expect(loadInterfaceSprite(name)).rejects.toThrow('raw');
    expect(download).toHaveBeenCalledWith('Interface/' + name);
  }
  expect(decode).toHaveBeenCalledTimes(1);
  await expect(loadInterfaceSprite('bar.OZT')).resolves.toMatchObject({ width: 32, height: 64 });
});
