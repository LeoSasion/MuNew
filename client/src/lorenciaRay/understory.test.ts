import { expect, it, vi } from 'vitest';
import { divideGround, litter } from './understory';
import type { Shot } from './capture';
vi.mock('raysynapse', () => ({}));

function terrain() {
  const positions: number[] = [],
    uvs: number[] = [],
    indices: number[] = [];
  const moor = new Uint8Array(6 * 256 * 256).fill(255);
  for (const [x, z, a, b] of [
    [251, 255, 0, 255],
    [252, 255, 0, 1],
    [253, 255, 1, 5],
    [254, 255, 3, 255],
    [255, 255, 1, 255],
  ]) {
    moor.set([a, b, 0, 127, 248, 32], 6 * (z * 256 + x));
    const i = positions.length / 3;
    indices.push(i, i + 1, i + 2, i + 3, i, i + 2);
    for (const [dx, dz] of [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
    ]) {
      positions.push(x + dx, (x + dx) * 0.03125, -z - dz);
      uvs.push((x + dx - 251) / 5, dz);
    }
  }
  const rgba = new Uint8Array(20 * 4 * 4).fill(108);
  const paving = { width: 20, height: 4, moor, rgba, uvs: Float32Array.from(uvs) };
  return {
    name: 'Lorencia',
    positions: Float32Array.from(positions),
    indices: Uint32Array.from(indices),
    uvs: paving.uvs,
    normals: Float32Array.from(positions, (_, k) => (k % 3 === 1 ? 1 : 0)),
    paving,
  } satisfies Shot['draws'][number];
}
it('uses the same terrain triangles exactly once, including the final map cell and mixed shores', () => {
  const d = terrain(),
    before = d.positions.slice();
  const { land, floor } = divideGround(d, d.paving.rgba)!;
  expect(land.uvs).toEqual(d.uvs.slice(16, 32));
  expect(land.positions).toEqual(d.positions.slice(24, 48));
  expect(floor.positions.slice(-12)).toEqual(d.positions.slice(-12));
  expect(floor.indices.length + land.indices.length).toBe(d.indices.length);
  expect(floor.colours!.slice(4, 8)).toEqual(floor.colours!.slice(16, 20));
  expect(floor.uvs.slice(2, 4)).toEqual(floor.uvs.slice(8, 10));
  expect(1 / (floor.uvs[2] - floor.uvs[0])).toBeCloseTo(12, 3);
  expect(floor.colours!.every((v) => v >= 0 && v <= 1)).toBe(true);
  const points = (m: typeof land | typeof d) =>
    Array.from(m.indices, (i) => m.positions.slice(3 * i, 3 * i + 3).join(',')).sort();
  expect([...points(land), ...points(floor)].sort()).toEqual(points(d));
  expect(d.positions).toEqual(before);
});
it('leaves unrecognized layouts, shared indices and missing layer maps alone', () => {
  const d = terrain();
  d.indices[0] = 4;
  expect(divideGround(d, d.paving.rgba)).toBeUndefined();
  d.indices[0] = 0;
  d.positions[2] = 5;
  expect(divideGround(d, d.paving.rgba)).toBeUndefined();
  d.positions[2] = -255;
  d.paving.moor = new Uint8Array(6);
  expect(divideGround(d, d.paving.rgba)).toBeUndefined();
});
it('keeps forest litter anchored with opaque nonmetallic detail and unit normals', () => {
  const a = litter(192),
    b = litter(192);
  expect(a.rgba.every((v, i) => v === b.rgba[i])).toBe(true);
  let wet = 0,
    dry = 0;
  for (let i = 0; i < a.rgba.length; i += 4) {
    const v = a.normal;
    if (Math.abs(Math.hypot(v[i] - 127.5, v[i + 1] - 127.5, v[i + 2] - 127.5) - 127.5) > 1)
      throw Error('Invalid normal');
    if (v[i + 3] !== 255 || a.rgba[i + 3] !== 255 || a.orm[i + 3] !== 255 || a.orm[i + 2])
      throw Error('Invalid material');
    if (a.orm[i + 1] < 92) wet++;
    if (a.orm[i + 1] > 195) dry++;
  }
  expect(wet).toBeGreaterThan(30);
  expect(dry).toBeGreaterThan(300);
});
