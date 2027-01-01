import { expect, it, vi } from 'vitest';
import { Joinery } from './joinery';
import { occlusion, slabs, tableFaces } from './worktops';
import { patina, brocade } from './patina';
import type { Draw } from './pipeline';
vi.mock('raysynapse', () => ({}));

it('keeps the material atlas islands disjoint and pads all four sides for filtering', () => {
  const used = new Uint8Array(2048 * 1024);
  for (const { u, v, density: d, w, h } of slabs) {
    expect(u).toBeGreaterThan(9);
    expect(v).toBeGreaterThan(9);
    const right = u + Math.ceil(w * d) + 9,
      bottom = v + Math.ceil(h * d) + 9;
    expect(right).toBeLessThanOrEqual(2048);
    expect(bottom).toBeLessThanOrEqual(1024);
    for (let y = v - 9; y < bottom; y++) {
      const row = used.subarray(y * 2048 + u - 9, y * 2048 + right);
      if (row.includes(1)) throw Error('overlapping islands');
      row.fill(1);
    }
  }
});

it('uses only horizontal inside faces and fixed tableware, even for a shared draw', () => {
  const plane = (x: number, y: number, z: number) => [x, y, z, x + 0.16, y, z, x, y, z - 0.12];
  const make = (name: string, positions: number[], character = false) =>
    ({
      name,
      positions: Float32Array.from(positions),
      indices: Uint32Array.from({ length: positions.length / 3 }, (_, i) => i),
      surface: { character },
    }) as Draw;
  const { tops, props } = tableFaces(
    [
      make('desk_big', [
        ...plane(122.1, 2.704, -134.34),
        ...plane(122.25, 2.666, -134.34),
        ...plane(135, 2.704, -134.34),
      ]),
      make('bottle', [...plane(122.2, 2.732, -134.37), ...plane(118, 2.732, -134.37)]),
      make('bottle', plane(122.5, 2.74, -134.37), true),
      make('candle2', plane(122.5, 3.01, -134.37)),
    ],
    new Joinery()
  );
  expect(tops.flat()).toHaveLength(1);
  expect(props.flat()).toHaveLength(1);
  expect(props[0][0][0][0]).toBeCloseTo(122.2);
});

it('grounds stationary vessels and projects the cast shadow away from the light', () => {
  const s = { ...slabs[0], x: 0, z: 0, w: 1, h: 1, floor: 0, lamps: [[0.1, 0.62, 0.5] as const] };
  const shade = occlusion(s, [
    [
      [0.36, 0.001, 0.44],
      [0.5, 0.001, 0.44],
      [0.43, 0.001, 0.58],
    ],
    [
      [0.36, 0.24, 0.44],
      [0.5, 0.24, 0.44],
      [0.43, 0.24, 0.58],
    ],
  ]);
  expect(shade(0.43, 0.49)).toBeLessThan(0.76);
  expect(shade(0.62, 0.49)).toBeLessThan(shade(0.21, 0.49) - 0.18);
  expect(shade(0, 0)).toEqual(1);
  expect(shade(1, 1)).toEqual(1);
});

it('reduces albedo and sheen at joints, retaining a nonmetal oak surface', () => {
  const rgb = new Uint8Array(16),
    orm = new Uint8Array(16);
  patina(rgb, orm, 0, 122.4, 134.58, 0.085, 1, false);
  patina(rgb, orm, 4, 122.4, 134.58, 0, 1, false);
  patina(rgb, orm, 8, 122.4, 134.58, 0.085, 0.46, false);
  brocade(rgb, orm, 12, 0.3, 0.1, 1);
  expect(rgb[0]).toBeGreaterThan(rgb[4]);
  expect(orm[5]).toBeGreaterThan(orm[1]);
  expect(orm[2]).toEqual(0);
  expect(rgb[8]).toBeLessThan(rgb[0] * 0.5);
  expect(orm[8]).toBeLessThan(orm[0]);
  expect(orm[13]).toBeGreaterThan(orm[1]);
});
