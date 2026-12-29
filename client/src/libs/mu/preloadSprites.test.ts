import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const download = vi.hoisted(() => vi.fn());
const gameVersion = vi.hoisted(() => ({ id: 'season6' }));
const lists = vi.hoisted(() => ({ pregameSprites: [] as string[], worldSprites: [] as string[] }));
vi.mock('./dataFolder', () => ({
  DATA_FOLDER: './Data/',
  hasDataFile: () => true,
  downloadDataFile: download,
}));
vi.mock('../../version', () => ({
  gameVersion,
  loadVersionUi: async () => ({ preload: lists }),
}));

beforeEach(() => {
  gameVersion.id = 'season6';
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

it.each([
  { id: 'season6', directOffline: true, skip: true },
  { id: 'season6', directOffline: false, skip: false },
  { id: 'v097d', directOffline: true, skip: false },
])('filters only direct offline S6 preloads ($id, offline=$directOffline)', async ({ id, directOffline, skip }) => {
  gameVersion.id = id;
  const online = [
    'cha_bt.OZT', 'server_b2_all.OZT', 'server_b2_loding.OZJ', 'server_deco_all.OZT',
    'server_ex01.OZT', 'server_ex02.OZJ', 'server_ex03.OZT',
    'login_back.OZT', 'login_me.OZT', 'cha_id.OZT',
  ];
  const kept = [
    'LSBg01.OZJ', 'Progress.OZJ', 'Cursor.ozt', 'message_ok_b_all.OZT',
    'op2_ch.OZT', 'delete_secret_number.OZT', 'Quest_bt_L.OZT',
  ];
  lists.pregameSprites = [...online, ...kept];
  lists.worldSprites = ['Quest_bt_L.OZT'];
  const decode = setup(lists.pregameSprites);
  download.mockResolvedValue(jpegSheet());
  const sprites = await import('./sprites');
  const preload = await import('./preloadSprites');
  const progress = vi.fn();
  await Promise.all([preload.preloadPregameSprites(progress, directOffline), preload.preloadWorldSprites()]);
  const total = skip ? kept.length : lists.pregameSprites.length;
  expect(progress).toHaveBeenLastCalledWith(total, total);
  // OZJ passes through the raw downloader, OZT uses the packed catalog.
  const raw = skip ? 2 : 4;
  expect(decode).toHaveBeenCalledTimes(total - raw);
  expect(download).toHaveBeenCalledTimes(raw);
  for (const file of kept) expect(sprites.peekInterfaceSprite(file)).not.toBeNull();
  for (const file of online) expect(sprites.peekInterfaceSprite(file) === null).toBe(skip);
  await sprites.loadInterfaceSprite('login_back.OZT');
  expect(decode).toHaveBeenCalledTimes(total - raw + Number(skip));
});

it.each(['season6', 'v097d'])('defers closed panels only on S6 and drops their sheets on logout (%s)', async id => {
  gameVersion.id = id;
  const sheet = 'newui_item_gloves.OZT';
  lists.worldSprites.push(sheet);
  setup([sheet]);
  const sprites = await import('./sprites');
  const preload = await import('./preloadSprites');
  await preload.preloadWorldSprites();
  expect(sprites.peekInterfaceSprite(sheet) === null).toBe(id === 'season6');
  const first = sprites.loadInterfaceSprite(sheet);
  expect(sprites.loadInterfaceSprite(sheet)).toBe(first);
  await first;
  expect(sprites.peekInterfaceSprite(sheet)).not.toBeNull();
  preload.clearWorldSprites();
  expect(sprites.peekInterfaceSprite(sheet)).toBeNull();
});

it('keeps a pregame sheet if a world layout also starts using it', async () => {
  lists.pregameSprites = ['cha_id.OZT'];
  lists.worldSprites = ['CHA_ID.OZT'];
  const decode = setup(lists.pregameSprites);
  const preload = await import('./preloadSprites');
  await preload.preloadPregameSprites(undefined, true);
  await preload.preloadWorldSprites();
  expect(decode).toHaveBeenCalledTimes(1);
});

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

it('loads only requested S6 skill and buff sheets while keeping the bar frames ready', async () => {
  const icons = [
    'newui_skill.OZJ', 'newui_skill2.OZJ', 'newui_skill3.OZJ',
    'newui_non_skill.OZJ', 'newui_non_skill2.OZJ', 'newui_non_skill3.OZJ',
    'newui_command.OZJ', 'newui_non_command.OZJ',
    'newui_statusicon.OZJ', 'newui_statusicon2.OZJ', 'newui_statusicon3.OZJ',
  ];
  const frames = ['newui_skillbox.OZJ', 'newui_skillbox2.OZJ'];
  lists.worldSprites = [...icons, ...frames];
  download.mockResolvedValue(jpegSheet());
  const sprites = await import('./sprites');
  const preload = await import('./preloadSprites');
  await preload.preloadWorldSprites();
  expect(download).toHaveBeenCalledTimes(2);
  for (const file of frames) expect(sprites.peekInterfaceSprite(file)).not.toBeNull();
  for (const file of icons) expect(sprites.peekInterfaceSprite(file)).toBeNull();
  const icon = sprites.loadInterfaceSprite(icons[1]);
  expect(sprites.loadInterfaceSprite(icons[1])).toBe(icon);
  await icon;
  expect(download).toHaveBeenCalledTimes(3);
  expect(sprites.peekInterfaceSprite(icons[1])).not.toBeNull();
  expect(sprites.peekInterfaceSprite('newui_non_skill2.OZJ')).toBeNull();
  await Promise.all(icons.map(sprites.loadInterfaceSprite));
  expect(download).toHaveBeenCalledTimes(icons.length + frames.length);
  preload.clearWorldSprites();
  for (const file of lists.worldSprites) expect(sprites.peekInterfaceSprite(file)).toBeNull();
});

it('drops early S6 buffs on logout and preserves other versions and pregame art', async () => {
  const file = 'newui_statusicon.OZJ';
  lists.worldSprites = [file];
  download.mockResolvedValue(jpegSheet());
  const sprites = await import('./sprites');
  const preload = await import('./preloadSprites');
  const world = preload.preloadWorldSprites();
  const icon = sprites.loadInterfaceSprite(file);
  preload.clearWorldSprites();
  await Promise.all([world, icon]);
  expect(sprites.peekInterfaceSprite(file)).toBeNull();
  gameVersion.id = 'v097d';
  await preload.preloadWorldSprites();
  expect(sprites.peekInterfaceSprite(file)).not.toBeNull();
  preload.clearWorldSprites();
  gameVersion.id = 'season6';
  lists.pregameSprites = [file.toUpperCase()];
  await Promise.all([preload.preloadPregameSprites(), preload.preloadWorldSprites()]);
  preload.clearWorldSprites();
  expect(sprites.peekInterfaceSprite(file)).not.toBeNull();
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
