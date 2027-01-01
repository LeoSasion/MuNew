import { expect, it, vi } from 'vitest';
import { crossings, quay } from './quay';
import { pavers, rainstone } from './causeway';
import { ridges } from './ridges';
import { banks } from './pall';

vi.mock('raysynapse', () => ({}));

function inspect({
  positions,
  indices,
  uvs,
  normals,
}: {
  positions: number[];
  indices: number[];
  uvs: number[];
  normals: number[];
}) {
  const count = positions.length / 3;
  expect(normals).toHaveLength(count * 3);
  expect(uvs).toHaveLength(count * 2);
  expect(positions.every(Number.isFinite)).toBe(true);
  expect(indices.every((i) => Number.isInteger(i) && i >= 0 && i < count)).toBe(true);
  for (let n = 0; n < count * 3; n += 3) {
    if (!(Math.abs(Math.hypot(normals[n], normals[n + 1], normals[n + 2]) - 1) < 0.04))
      throw Error('wrong normal');
  }
  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i] * 2,
      b = indices[i + 1] * 2,
      c = indices[i + 2] * 2;
    const det =
      (uvs[b] - uvs[a]) * (uvs[c + 1] - uvs[a + 1]) - (uvs[c] - uvs[a]) * (uvs[b + 1] - uvs[a + 1]);
    if (!(Math.abs(det) > 1e-10)) throw Error('invalid tangent basis at triangle ' + i / 3);
  }
}
it('keeps the four roadways open, with symmetric suspended lights above the curbs', () => {
  const { glass, g } = quay();
  expect(glass).toHaveLength(30);
  for (const group of g.batches.values()) inspect(group);
  for (const [x, z, dx, dz] of crossings) {
    const nearby = glass.filter(([a, , b]) => {
      const length = (a - x) * dx + (b - z) * dz;
      return length >= 0 && length <= 16 && Math.abs((a - x) * dz - (b - z) * dx) < 3;
    });
    expect(nearby).toHaveLength(4);
    expect(nearby.every(([, h]) => h > 3.8)).toBe(true);
  }
  const { positions } = g.batches.get('iron')!;
  for (let k = 0; k < positions.length; k += 3) {
    const a = positions[k],
      b = positions[k + 2];
    if (a > 120 && a < 129.6 && b < -121 && b > -137.5) throw Error('indoor fixture');
    if (positions[k + 1] > 3.2) continue;
    for (const [x, z, dx, dz] of crossings) {
      const t = (a - x) * dx + (b - z) * dz;
      if (t >= 0 && t <= 16 && Math.abs((a - x) * dz - (b - z) * dx) < 2.35)
        throw Error('roadway obstructed');
    }
  }
});
it('seats the stones on the original 1.65 m bridge decks, with varied wetness', () => {
  const slabs = pavers();
  expect(slabs.colours.every((v) => v >= 0 && v <= 1)).toBe(true);
  inspect(slabs);
  expect(slabs.positions.every((v, i) => i % 3 !== 1 || (v >= 1.647 && v < 1.684))).toBe(true);
  const { orm, rgba, normal } = rainstone();
  expect(orm.some((v, i) => i % 4 === 1 && v < 70)).toBe(true);
  expect(orm.some((v, i) => i % 4 === 1 && v > 125)).toBe(true);
  for (const buf of [orm, rgba, normal])
    expect(buf.every((v, i) => i % 4 !== 3 || v === 255)).toBe(true);
});
it('closes the mountain perimeter outside the original grid', () => {
  const hills = ridges();
  inspect(hills);
  for (let k = 0; k < hills.positions.length; k += 3) {
    const [x, , z] = hills.positions.slice(k, k + 3);
    if (Math.max(Math.abs(x - 128), Math.abs(z + 128)) < 128)
      throw Error('mountains enter the playable area');
    if (k % (1025 * 3) === 0)
      expect(hills.positions.slice(k, k + 3)).toEqual(hills.positions.slice(k + 3072, k + 3075));
  }
});
it('keeps dense water mist below the walkways and thins the edges of all banks', () => {
  expect(banks.slice(0, 4).every((v) => v.center[1] < 1.65)).toBe(true);
  expect(
    banks.every((v) => v.extinction > 0 && v.falloff > 0 && v.size.every((k) => k >= v.falloff))
  ).toBe(true);
});
