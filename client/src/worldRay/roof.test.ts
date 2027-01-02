import { expect, it } from 'vitest';
import { Joinery } from './joinery';
import { pitch, ridge, type RoofFrame, type SlateRoof } from './roof';

const small: SlateRoof = {
  run: 0.6,
  rise: 0.8,
  length: 1.5,
  base: 4,
  width: 0.375,
  exposure: 0.25,
  columns: 8,
  rows: 10,
  slate: 'ink',
  timber: 'walnut',
  seam: 'iron',
};
const frame: RoofFrame = (x, y, z) => [x, y, z];
function build(side: 1 | -1, p = frame) {
  const mesh = new Joinery();
  pitch(mesh, p, small, side);
  return mesh.batches.get('ink')!;
}

it('stagger-cuts the first and last stones, with no open corners beyond the end walls', () => {
  const g = build(1);
  // Every course spans four full tile widths, alternating with two half tiles.
  expect(g.indices.length / 3).toBe((4 + 5 + 4 + 5) * 9);
  const p = g.positions;
  const widths = [];
  for (let i = 0; i < g.indices.length; i += 27) {
    const start = 3 * g.indices[i],
      end = 3 * g.indices[i + 4];
    widths.push(p[start + 2] - p[end + 2]);
  }
  expect(widths[4]).toBeLessThan(0.25);
  expect(widths[8]).toBeLessThan(0.25);
  expect(widths[0]).toBeGreaterThan(0.27);
  expect(widths[3]).toBeGreaterThan(0.27);
  const z = p.filter((_, i) => i % 3 === 2);
  expect(Math.max(...z)).toBeCloseTo(small.length / 2 - 0.0026, 5);
  expect(Math.min(...z)).toBeCloseTo(-small.length / 2 + 0.0026, 5);
});
it('faces both slopes outwards, lets light reach individual bevels and varies each building deterministically', () => {
  for (const side of [1, -1] as const) {
    const g = build(side);
    const angles = new Set<number>();
    for (let i = 0; i < g.indices.length; i += 27) {
      const k = 3 * g.indices[i + 3];
      expect(g.normals[k] * side).toBeGreaterThan(0);
      expect(g.normals[k + 1]).toBeGreaterThan(0);
      angles.add(g.normals[k + 1]);
    }
    expect(angles.size).toBeGreaterThan(10);
    expect(g.positions).toEqual(build(side).positions);
    expect(g.uvs).not.toEqual(build(side, (x, y, z) => [x + 14, y, z + 12]).uvs);
  }
});
it('fits a variable-length segmented ridge above the roof join and inside its end allowances', () => {
  const b = new Joinery();
  const turn: RoofFrame = (x, y, z) => [12 + z, y, -3 - x];
  ridge(b, turn, small);
  const p = b.batches.get('ink')!.positions;
  const x = p.filter((_, i) => i % 3 === 0),
    y = p.filter((_, i) => i % 3 === 1);
  expect(Math.min(...x)).toBeCloseTo(12 - small.length / 2 - 0.071, 5);
  expect(Math.max(...x)).toBeCloseTo(12 + small.length / 2 + 0.071, 5);
  expect(Math.min(...y)).toBeLessThan(small.base + small.rise);
  expect(Math.max(...y)).toBeGreaterThan(small.base + small.rise);
  expect(b.batches.has('iron')).toBe(true);
});
