import { expect, it, vi } from 'vitest';

vi.mock('./itemLevelLook', () => ({
  itemLevelLook: (group: number) => group === 14 ? { icon: 'item_14_11_8' } : null,
}));

it('uses the predownload path under a nested deployment for ordinary, fallback and level icons', async () => {
  vi.resetModules();
  const baseURI = 'https://example.test/games/mu/offline?renderer=webgl';
  vi.stubGlobal('document', { baseURI });
  try {
    const { itemIconPackChain, itemIconPackUrl, itemIconUrl } = await import('./itemIconPack');
    const item = { group: 0, num: 0, lvl: 3, isExcellent: true };
    const prefix = new URL('./items/', baseURI).pathname;
    expect(itemIconPackUrl(item)).toBe(prefix + 'item_0_0_3_e.png');
    expect(itemIconPackChain(item)).toEqual([
      'item_0_0_3_e.png', 'item_0_0_0_e.png', 'item_0_0_3.png', 'item_0_0_0.png',
    ].map(name => prefix + name));
    const box = { group: 14, num: 11, lvl: 8 };
    expect(itemIconUrl(box)).toBe(prefix + 'item_14_11_8.png');
    expect(itemIconPackUrl(box)).toBe(itemIconUrl(box));
  } finally {
    vi.unstubAllGlobals();
    vi.resetModules();
  }
});
