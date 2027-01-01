import { expect, it } from 'vitest';
import { frontages } from './frontage';
import type { Shot } from './capture';

function marker(name: string, x: number, z: number): Shot['draws'][number] {
  return {
    name,
    positions: Float32Array.of(x, 3, z),
    normals: new Float32Array(3),
    indices: new Uint32Array(),
    uvs: new Float32Array(2),
  };
}
const inn = marker('tile_wood01', 129.36, -131);
it('limits scenery to matching opaque static walls present in the capture', () => {
  const wrong = [
    marker('tile_wood01', 130, -130),
    marker('other', 129.36, -131),
    { ...inn, surface: { character: true, blended: false } },
    { ...inn, surface: { character: false, blended: true } },
  ];
  expect(frontages(wrong).b.batches.size).toBe(0);
  const fixture = frontages([inn, inn]);
  expect(fixture.lamps).toHaveLength(2);
  expect(fixture.spill).toHaveLength(2);
  for (const g of fixture.b.batches.values()) {
    const p = g.positions;
    for (let k = 0; k < g.indices.length; k += 3) {
      const ids = g.indices.slice(k, k + 3).map((i) => 3 * i);
      if (ids.every((i) => p[i] < 129.35) || ids.every((i) => p[i + 1] >= 3.7)) continue;
      const z = ids.map((i) => p[i + 2]);
      for (const door of [-124, -132]) {
        if (Math.min(...z) < door + 1 && Math.max(...z) > door - 1)
          throw Error('Blocked inn passage at ' + door);
      }
    }
  }
});
it('builds finite, non-degenerate fittings, glass and ivy after the GPU float conversion', () => {
  const { b, lamps, spill, present } = frontages([
    inn,
    marker('tile_ston04', 140.98, -145.19),
    marker('tile_ston04', 150.29, -145.16),
    marker('c_wall04', 143.45, -110.38),
    marker('tile_ston04', 120.25, -144.29),
    marker('tile_wood01', 81.4, -155.03),
  ]);
  expect(present).toEqual(Array(6).fill(true));
  expect(lamps).toHaveLength(7);
  expect(spill).toHaveLength(5);
  for (const [finish, g] of b.batches) {
    expect(g.normals.length).toBe(g.positions.length);
    expect(g.normals.every(Number.isFinite)).toBe(true);
    const p = Float32Array.from(g.positions),
      u = Float32Array.from(g.uvs);
    for (let i = 0; i < g.indices.length; i += 3) {
      const [a, b, c] = g.indices.slice(i, i + 3);
      const area = (v: Float32Array, n: number, j: number, k: number) =>
        (v[n * b + j] - v[n * a + j]) * (v[n * c + k] - v[n * a + k]) -
        (v[n * b + k] - v[n * a + k]) * (v[n * c + j] - v[n * a + j]);
      const uv = Math.abs(area(u, 2, 0, 1));
      const xyz = Math.hypot(area(p, 3, 0, 1), area(p, 3, 1, 2), area(p, 3, 2, 0));
      if (!(uv > 1e-10 && xyz > 1e-10)) throw Error('Degenerate ' + finish + ' triangle ' + i / 3);
    }
  }
});
