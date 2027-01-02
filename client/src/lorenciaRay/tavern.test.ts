import { expect, it } from 'vitest';
import { stands, candleFire, inRoom, duplicate } from './lantern';
import { floorboards, oak } from './oak';
import { underFurniture } from './footprints';
import type { Surface } from './material';

it('keeps three wick sources per stand inside the gas bounds', () => {
  expect(stands).toHaveLength(5);
  stands.forEach((_, i) => {
    const f = candleFire(i);
    expect(f.sources).toHaveLength(3);
    for (const s of f.sources!)
      for (const p of [s.a, s.b]) {
        for (let k = 0; k < 3; k++) {
          const v = (p as readonly number[])[k];
          expect(v - s.radius!).toBeGreaterThan((f.lower as readonly number[])[k]);
          expect(v + s.radius!).toBeLessThan((f.upper as readonly number[])[k]);
        }
      }
  });
});

it('adapts at eye level and overhead and leaves the plaza unchanged', () => {
  expect(inRoom([124, 3, -132], [0, 0, -1])).toBe(1);
  expect(inRoom([131, 9, -132], [-0.707, -0.707, 0])).toBe(1);
  expect(inRoom([138.755, 5.702, -124.417], [-0.39, -0.358, -0.848])).toBe(0);
  const threshold = inRoom([128.7, 3, -132], [1, 0, 0]);
  expect(threshold).toBeGreaterThan(0);
  expect(threshold).toBeLessThan(1);
});

it('only suppresses pooled emitters matching a dedicated static lamp', () => {
  expect(duplicate([125.331, 3.153, -122.532], [])).toBe(true);
  expect(
    duplicate([143, 2.81, -139.8], [{ position: [143.07, 2.81, -139.82], kind: 'street' }])
  ).toBe(true);
  expect(duplicate([143, 2.81, -139.8], [])).toBe(false);
  expect(duplicate([135.5, 2.55, -131.5], [])).toBe(false);
});

it('does not spill the new ground maps onto the doorstep or change UVs', () => {
  const worldX = Float32Array.of(120, 121, 123, 126, 129, 130);
  const worldZ = Float32Array.of(120, 123, 124, 132, 137, 138);
  const width = 6,
    height = 6,
    uvs = Float32Array.of(0.1, 0.5);
  const bytes = () => new Uint8Array(4 * 36).fill(78);
  const src = { width, height, worldX, worldZ, uvs, rgba: bytes() };
  const dst = { width, height, rgba: bytes(), orm: bytes(), normal: bytes() };
  floorboards(dst, src);
  expect(src.rgba).toEqual(bytes());
  expect(uvs).toEqual(Float32Array.of(0.1, 0.5));
  for (const arr of [dst.rgba, dst.orm, dst.normal]) {
    for (let y = 0; y < 6; y++)
      for (let x = 0; x < 6; x++)
        expect(arr[4 * (y * 6 + x) + 3]).toBe(x === 0 || x === 5 || y === 0 || y === 5 ? 78 : 255);
  }
});
it('retains the original prop textures, cutouts and user replacements', () => {
  const wood = {
    name: 'bookshelf',
    width: 128,
    height: 128,
    alpha: 1,
    cutoff: 0,
    pixels: new Uint8Array(65536),
  } as Surface;
  const maps = oak(wood)!;
  expect(maps.width).toBe(512);
  expect(maps.normal.some((n, i) => !(i % 4) && n < 116)).toBe(true);
  expect(wood.pixels.every((x) => !x)).toBe(true);
  expect(oak({ ...wood, cutout: true })).toBeUndefined();
  expect(oak({ ...wood, width: 256 })).toBeUndefined();
  expect(oak({ ...wood, name: 'tile_wood01' })).toBeUndefined();
});

it('grounds static furniture without baking actors or touching the source mesh', () => {
  const tri = {
    name: 'bookshelf',
    positions: Float32Array.of(124, 1.66, -130, 125, 1.66, -130, 124, 1.66, -131),
    indices: Uint32Array.of(0, 1, 2),
    normals: new Float32Array(9),
    uvs: new Float32Array(6),
  };
  const before = tri.positions.slice();
  const visibility = underFurniture([tri])!;
  expect(visibility(124.25, 130.25)).toBeLessThan(0.25);
  expect(visibility(128, 124)).toBe(1);
  expect(tri.positions).toEqual(before);
  expect(underFurniture([{ ...tri, name: 'armour' }])).toBeUndefined();
});
