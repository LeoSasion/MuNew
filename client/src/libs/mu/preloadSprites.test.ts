import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const download = vi.hoisted(() => vi.fn());
const lists = vi.hoisted(() => ({ pregameSprites: [] as string[], worldSprites: [] as string[] }));
vi.mock('./dataFolder', () => ({
  DATA_FOLDER: './Data/',
  hasDataFile: () => true,
  downloadDataFile: download,
}));
vi.mock('../../version', () => ({
  loadVersionUi: async () => ({ preload: lists }),
}));

beforeEach(() => {
  lists.pregameSprites = ['shared.OZT'];
  lists.worldSprites = ['Shared.OZT', 'bar.OZT', 'new_Master_Icon.OZJ', 'new_Master_non_Icon.OZJ'];
});

afterEach(() => {
  download.mockReset();
  vi.unstubAllGlobals();
  vi.resetModules();
});

function setup(extra: string[] = []) {
  const catalog: Record<string, string> = {
    'interface/shared.ozt': '1'.repeat(24) + '.png',
    'interface/bar.ozt': '2'.repeat(24) + '.webp',
    'interface/invalid.ozt': '../invalid.webp',
  };
  for (const name of extra) catalog['interface/' + name.toLowerCase()] = '3'.repeat(24) + '.png';
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: () => catalog })));
  const decode = vi.fn(async () => {});
  vi.stubGlobal('Image', class {
    naturalWidth = 32;
    naturalHeight = 64;
    decode = decode;
  });
  return decode;
}

function jpegSheet() {
  const jpeg = new Uint8Array(36);
  jpeg.set([255, 216, 255, 192, 0, 8, 8, 0, 1, 0, 1], 24);
  return jpeg;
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
  download.mockResolvedValue(jpegSheet());
  preload.preloadMasterIcons();
  await preload.preloadWorldSprites();
  expect(download).toHaveBeenCalledTimes(2);
  expect(sprites.peekInterfaceSprite('new_Master_Icon.OZJ')).not.toBeNull();
  expect(sprites.peekInterfaceSprite('new_Master_non_Icon.OZJ')).not.toBeNull();
  preload.clearWorldSprites();
  await preload.preloadWorldSprites();
  expect(download).toHaveBeenCalledTimes(2);
  expect(sprites.peekInterfaceSprite('new_Master_Icon.OZJ')).toBeNull();
  preload.clearWorldSprites();
});

it('defers only window sheets, shares reads on first use and clears them with the world', async () => {
  const deferred = [
    ...[1, 2, 3, 4].map(n => `newui_guild_tab0${n}.OZT`),
    'Quest_Bt_cast.OZT', 'Quest_Bt_open.OZT', 'Quest_tab01.OZT', 'Quest_tab02.OZT', 'Quest_tab03.OZT',
    'new_Master_back01.OZJ', 'new_Master_back02.OZJ', 'new_Master_box.OZT', 'new_Master_exit.OZJ',
    ...[1, 2, 3, 4, 5, 6, 7, 8].map(n => `new_Master_arrow0${n}.OZT`),
  ];
  const shared = ['Quest_bt_L.OZT', 'Quest_bt_R.OZT'];
  const eager = ['newui_myquest_Line.OZT', 'newui_item_box.OZT', 'newui_chat_guild_on.OZJ', 'Exbar_Master.OZJ'];
  lists.pregameSprites = shared;
  lists.worldSprites = [...shared, ...deferred, ...eager];
  setup([...shared, ...deferred, ...eager]);
  download.mockResolvedValue(jpegSheet());
  const sprites = await import('./sprites');
  const preload = await import('./preloadSprites');
  await preload.preloadPregameSprites();
  await preload.preloadWorldSprites();
  for (const file of [...shared, ...eager]) expect(sprites.peekInterfaceSprite(file)).not.toBeNull();
  for (const file of deferred) {
    expect(sprites.peekInterfaceSprite(file)).toBeNull();
    const first = sprites.loadInterfaceSprite(file);
    expect(sprites.loadInterfaceSprite(file)).toBe(first);
    await first;
    expect(sprites.peekInterfaceSprite(file)).not.toBeNull();
  }
  preload.clearWorldSprites();
  for (const file of shared) expect(sprites.peekInterfaceSprite(file)).not.toBeNull();
  for (const file of [...deferred, ...eager]) expect(sprites.peekInterfaceSprite(file)).toBeNull();
});

it('drops hotbar icons if logout beats the version UI and leaves an empty 0.97d list alone', async () => {
  setup();
  download.mockResolvedValue(jpegSheet());
  const sprites = await import('./sprites');
  const preload = await import('./preloadSprites');
  const pending = preload.preloadWorldSprites();
  preload.preloadMasterIcons();
  const icon = sprites.loadInterfaceSprite('new_Master_Icon.OZJ');
  preload.clearWorldSprites();
  await Promise.all([pending, icon]);
  expect(sprites.peekInterfaceSprite('new_Master_Icon.OZJ')).toBeNull();
  expect(sprites.peekInterfaceSprite('bar.OZT')).toBeNull();
  lists.worldSprites = [];
  await preload.preloadWorldSprites();
  expect(download).toHaveBeenCalledTimes(2);
  expect(fetch).not.toHaveBeenCalled();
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
