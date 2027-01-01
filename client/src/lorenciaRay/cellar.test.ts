import { expect, it } from 'vitest';
import { cellar } from './cellar';
import type { Surface } from './material';

function surface(name: string): Surface {
  return {
    name,
    key: name,
    width: 32,
    height: 32,
    pixels: new Uint8Array(32 * 32 * 4).fill(255),
    alpha: 1,
    cutoff: 0,
    cutout: false,
    character: false,
    blended: false,
    emissive: false,
    doubleSided: false,
  };
}

const offset = (x: number, y: number) => 4 * ((8 * y + 4) * 256 + 8 * x + 4);

it('keeps the bottle cutout, separates paper and glass, and never writes to the source', () => {
  const bottle = { ...surface('bottle'), cutout: true, cutoff: 0.25, doubleSided: true };
  for (let i = 0; i < 4 * 32 * 4; i += 4) bottle.pixels[i + 3] = 0;
  const before = bottle.pixels.slice();
  const { rgba, orm, normal } = cellar(bottle)!;
  expect(rgba[offset(4, 2) + 3]).toBe(0);
  expect(rgba[offset(4, 10) + 3]).toBe(255);
  expect(orm[offset(12, 20) + 1]).toBeGreaterThan(orm[offset(12, 12) + 1] + 100);
  expect(orm[offset(12, 12) + 2]).toBe(0);
  expect(normal[offset(4, 10) + 2]).toBeGreaterThan(245);
  expect(bottle.pixels).toEqual(before);
});

it('separates candle sides and caps from the holder and glazed clay from metal', () => {
  const { orm } = cellar(surface('candle'))!;
  for (const x of [4, 10]) expect(orm[offset(x, 22) + 2]).toBe(0);
  expect(orm[offset(24, 22) + 2]).toBeGreaterThan(220);
  expect(cellar(surface('pot'))!.orm[2]).toBe(0);
  for (const n of ['pot2', 'winecup']) expect(cellar(surface(n))!.orm[2]).toBeGreaterThan(220);
});

it('respects glow cards, unrelated atlases and replacement textures', () => {
  for (const name of ['candle2', 'desk_big', 'bottle_cap'])
    expect(cellar(surface(name))).toBeUndefined();
  for (const flags of [
    { width: 64 },
    { emissive: true },
    { character: true },
    { blended: true },
    { alpha: 0.8 },
  ])
    expect(cellar({ ...surface('bottle'), ...flags })).toBeUndefined();
});
