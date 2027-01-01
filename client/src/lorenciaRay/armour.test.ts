import { expect, it } from 'vitest';
import { armour } from './armour';
import type { Surface } from './material';

function piece(name: string, pixels = [80, 39, 22, 255]): Surface {
  return {
    name,
    key: name,
    pixels: Uint8Array.from(pixels),
    width: pixels.length / 4,
    height: 1,
    character: true,
    blended: false,
    emissive: false,
    alpha: 1,
    cutout: false,
    cutoff: 0,
    doubleSided: false,
  };
}

it('leaves skin, wings, effects and non-character uses of the same atlas alone', () => {
  for (const key of ['level_man01', 'skin_barbarian_01', 'NewingEl', 'FShoots_R', 'staff']) {
    expect(armour(piece(key))).toBeUndefined();
  }
  expect(armour({ ...piece('upper_03_m'), character: false })).toBeUndefined();
  expect(armour({ ...piece('FArmor'), emissive: true })).toBeUndefined();
  expect(armour({ ...piece('af'), blended: true })).toBeUndefined();
});

it('keeps the cutout aligned, with no colour or light borrowed from invisible texels', () => {
  const s = { ...piece('af', [160, 160, 160, 255, 255, 0, 0, 0]), cutout: true, cutoff: 0.25 };
  const before = s.pixels.slice();
  const maps = armour(s)!;
  expect(maps.width).toBe(maps.height * 2);
  expect(maps.rgba[3]).toBe(255);
  expect(maps.rgba[7 * 4 + 3]).toBe(0);
  expect(maps.rgba[4 * 4]).toBe(maps.rgba[4 * 4 + 1]);
  expect(maps.emissive.some(Boolean)).toBe(false);
  expect(armour(s)).toEqual(maps);
  expect(s.pixels).toEqual(before);
});

it('separates cast trim from leather and restricts emission to raised scarlet details', () => {
  const leather = armour(piece('gloves_03'))!;
  const gilt = armour(piece('head_03', [240, 185, 103, 255]))!;
  expect(gilt.orm[2]).toBeGreaterThan(leather.orm[2] + 150);
  expect(gilt.orm[1]).toBeLessThan(leather.orm[1]);
  expect(gilt.emissive.some(Boolean)).toBe(false);

  const dark = [33, 15, 14, 255];
  const raised = armour(piece('upper_03_m', [...dark, 255, 23, 12, 255, ...dark]))!;
  expect(raised.emissive[5 * 4 + 3]).toBeGreaterThan(0);
  expect(raised.emissive[3]).toBe(0);
  expect(raised.normal[2 * 4]).toBeLessThan(128);
  expect(raised.normal[9 * 4]).toBeGreaterThan(128);
  expect(armour(piece('FArmor', [255, 23, 12, 255]))!.emissive.some(Boolean)).toBe(false);
});
