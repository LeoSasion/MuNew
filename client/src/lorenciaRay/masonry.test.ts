import { expect, it } from 'vitest';
import { masonry } from './masonry';
import type { Surface } from './material';

function surface(name = 'c_wall04'): Surface {
  const pixels = new Uint8Array(4 * 2 * 4);
  for (let i = 0; i < 8; i++) {
    // The first column is a vertical mortar joint at the tile repeat.
    const value = i % 4 === 0 ? 24 : 148;
    pixels.set([value, value, value, 255], 4 * i);
  }
  return {
    name,
    key: name,
    pixels,
    width: 4,
    height: 2,
    character: false,
    doubleSided: false,
    emissive: false,
    blended: false,
    cutout: false,
    cutoff: 0,
    alpha: 1,
  };
}

it('skips actors, foliage, terrain, glow, transparent surfaces and unknown texture names', () => {
  for (const name of ['grass_01', 'terrain', 'tile_ston04_glow', 'notice|Shop', 'tree_03']) {
    expect(masonry(surface(name))).toBeUndefined();
  }
  const wall = surface();
  for (const override of [
    { character: true },
    { emissive: true },
    { blended: true },
    { cutout: true },
    { cutoff: 0.5 },
    { alpha: 0.5 },
  ])
    expect(masonry({ ...wall, ...override })).toBeUndefined();
  wall.pixels[3] = 0;
  expect(masonry(wall)).toBeUndefined();
});

it('keeps the original repeat, gives the mortar depth across the boundary and leaves the source intact', () => {
  const wall = surface();
  const before = wall.pixels.slice();
  const maps = masonry(wall)!;
  const { width, height, rgba, normal, orm } = maps;
  expect(width / height).toBe(2);
  expect(width).toBe(16);
  expect(rgba[4]).toBeLessThan(rgba[4 * 10]);
  expect(orm[4]).toBeLessThan(orm[4 * 10]);
  expect(normal[4 * (width - 1)]).toBeGreaterThan(128);
  expect(normal[4 * 4]).toBeLessThan(128);
  for (const data of [rgba, normal, orm]) {
    expect(data).toHaveLength(width * height * 4);
    expect(data.every((v, i) => i % 4 !== 3 || v === 255)).toBe(true);
  }
  expect(normal.every((v, i) => i % 4 !== 2 || v >= 128)).toBe(true);
  expect(masonry(wall)).toEqual(maps);
  expect(wall.pixels).toEqual(before);
});

it('distinguishes damp slate, timber and stone from ironwork in the ORM channels', () => {
  const [stone, wood, slate, iron] = [
    'tile_wood01',
    'tile_wood02',
    'tile_wood03',
    'copra_gate',
  ].map((name) => masonry(surface(name))!.orm);
  for (const data of [stone, wood, slate]) expect(data[2]).toBe(0);
  expect(iron[2]).toBeGreaterThan(100);
  expect(slate[1]).toBeLessThan(wood[1]);
  expect(wood[1]).toBeLessThan(stone[1]);
});

it('damp fortress stone retains separate wet streaks and rough crust on a uniform source', () => {
  const wall = surface('bridge_01');
  const pixels = new Uint8Array(64 * 64 * 4).fill(143);
  for (let i = 3; i < pixels.length; i += 4) pixels[i] = 255;
  const { rgba, orm } = masonry({ ...wall, width: 64, height: 64, pixels })!;
  let wet = 0,
    rough = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    if (orm[i + 1] < 96) wet++;
    if (orm[i + 1] > 131 && rgba[i + 1] > rgba[i] + 3) rough++;
  }
  expect(wet).toBeGreaterThan(0);
  expect(rough).toBeGreaterThan(0);
});

it('adds close-range coursing to the shop surface without recutting footings sharing the same map', () => {
  const s = surface('tile_ston04');
  s.width = s.height = 128;
  s.pixels = new Uint8Array(128 * 128 * 4).fill(255);
  const footing = masonry(s, Float32Array.of(140, 1.89, -145.19))!;
  const shop = masonry(s, Float32Array.of(142.409, 2.26, -145.19))!;
  expect(footing.width).toBe(256);
  expect(shop.width).toBe(512);
  expect(shop.orm.some((v, i) => i % 4 === 0 && v < 200)).toBe(true);
  expect(s.pixels.every((v) => v === 255)).toBe(true);
});
