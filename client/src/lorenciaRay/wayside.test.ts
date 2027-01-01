import { expect, it, vi } from 'vitest';
import type { Shot } from './capture';
import type { TerrainAtlas } from './terrain';
import { approaches, foundations } from './citadel';
import { contacts, stock } from './wayside';

vi.mock('raysynapse', () => ({}));

it('keeps new footings out of the four gate approaches', () => {
  const footings = foundations();
  expect(footings.batches.size).toBeGreaterThan(0);
  for (const { positions: p } of footings.batches.values()) {
    for (let i = 0; i < p.length; i += 3) {
      for (const [cx, cz, s, c] of approaches) {
        const x = p[i] - cx,
          z = p[i + 2] - cz;
        if (Math.abs(x * c - z * s) < 2.35 && Math.abs(x * s + z * c) < 3)
          throw Error('foundation in roadway');
      }
    }
  }
});

it('keeps even the rotated edges of the cargo clear of the inn threshold', () => {
  for (const [x, z, , size, angle] of stock) {
    const r = 0.57 * size * (Math.abs(Math.cos(angle)) + Math.abs(Math.sin(angle)));
    expect(x + r < 129 || x - r > 131 || z + r < -133 || z - r > -131).toBe(true);
  }
});

it('grounds only static scenery, leaving alpha and roughness, metal and adjacent pixels alone', () => {
  const sample = (character: boolean, height = 1.65, x = 64) => {
    const chart = {
      worldX: Float32Array.of(x - 1, x, x + 1),
      worldZ: Float32Array.of(123),
      width: 3,
    } as unknown as TerrainAtlas;
    const draws = [
      { name: 'drum', positions: Float32Array.of(x, height, -123), surface: { character } },
    ] as unknown as Shot['draws'];
    const out = { rgba: new Uint8Array(12).fill(244), orm: new Uint8Array(12).fill(244) };
    contacts(draws, chart, out);
    return out;
  };
  const empty = { rgba: new Uint8Array(12).fill(244), orm: new Uint8Array(12).fill(244) };
  expect(sample(true)).toEqual(empty);
  expect(sample(false, 3.4)).toEqual(empty);
  expect(sample(false, 1.65, 125)).toEqual(empty);
  const { rgba, orm } = sample(false);
  for (let i = 0; i < 12; i++) {
    if (i >= 4 && i <= 6) expect(rgba[i]).toBeLessThan(244);
    else expect(rgba[i]).toBe(244);
    if (i === 4) expect(orm[i]).toBeLessThan(244);
    else expect(orm[i]).toBe(244);
  }
});
