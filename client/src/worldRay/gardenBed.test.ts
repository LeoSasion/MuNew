import { expect, it } from 'vitest';
import { gardenBed, type GardenBed } from './gardenBed';

const patch: GardenBed = {
  seed: 12,
  level: 1.65,
  bounds: [-2, -2, 2, 2],
  edge: [
    [-2, -2],
    [2, -2],
  ],
  width: 0.36,
  closed: false,
  pockets: [[0, 0, 1, 1]],
};

it('interleaves shallow soil and exposed ground outside the planting pocket', () => {
  const { positions, colours, normals } = gardenBed(patch).soil;
  let exposed = 0,
    covered = 0;
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i],
      y = positions[i + 1] - patch.level,
      z = positions[i + 2];
    const r = Math.hypot(x, z);
    if (r < 1.06 || r > 1.16) continue;
    if (y < -0.001) exposed++;
    if (y > 0.001) covered++;
    const k = (4 * i) / 3;
    if (!(Math.abs(y) < 0.03 && normals[i + 1] > 0.8 && colours[k + 1] > colours[k + 2]))
      throw Error('Expected a shallow mossy fringe');
  }
  expect(exposed).toBeGreaterThan(20);
  expect(covered).toBeGreaterThan(20);
});

it('buries clipped edges and preserves root positions and interior relief', () => {
  // Closing the same line changes only the soil profile, not the distance to stone.
  const open = gardenBed(patch);
  const enclosed = gardenBed({ ...patch, closed: true });
  expect(open.plants.length).toBeGreaterThan(0);
  expect(open.plants).toEqual(enclosed.plants);
  expect(open.soil.indices).toEqual(enclosed.soil.indices);
  const clipped = gardenBed({ ...patch, pockets: [[0, 0, 3, 3]] }).soil;
  const p = open.soil.positions;
  for (let i = 0; i < p.length; i += 3) {
    const x = p[i],
      z = p[i + 2];
    if (Math.abs(x) === 2 || Math.abs(z) === 2)
      expect(clipped.positions[i + 1]).toBeLessThan(patch.level);
    if (Math.hypot(x, z) < 0.65) expect(p[i + 1]).toBe(enclosed.soil.positions[i + 1]);
  }
});
