import { expect, it } from 'vitest';
import type { Shot } from './capture';
import { closedDoors, refit } from './carpentry';
import { Joinery } from '../worldRay/joinery';
import { hatchFrames } from '../worldRay/fittings';
import { drawWell } from '../worldRay/well';
import { wall } from '../worldRay/facade';
import { wildflowers } from '../worldRay/border';

function draw(name: string, positions: Float32Array): Shot['draws'][number] {
  return {
    name,
    positions,
    indices: Uint32Array.from({ length: positions.length / 3 }, (_, i) => i),
    normals: new Float32Array(positions.length),
    uvs: new Float32Array((positions.length / 3) * 2),
    surface: {
      name,
      key: name,
      character: false,
      cutout: false,
      blended: false,
      emissive: false,
      doubleSided: false,
      cutoff: 0,
      alpha: 1,
      width: 128,
      height: 128,
      pixels: new Uint8Array(128 * 128 * 4),
    },
  };
}
function crown(east: boolean) {
  const p = east ? wall(143.012, -109.668, 1, 0) : wall(141.692, -145.534, 0, 1);
  const h = east ? 3.707 : 3.689,
    x = east ? 0.468 : 0.5;
  const v = [
    p(-0.715, 1.65, 0),
    p(0.715, 1.65, 0),
    p(0.715, 3.441, 0),
    p(x, h, 0),
    p(0, 3.862, 0),
    p(-x, h, 0),
    p(-0.715, 3.441, 0),
  ];
  return Float32Array.from([0, 1, 2, 0, 2, 6, 6, 2, 3, 6, 3, 5, 5, 3, 4].flatMap((i) => v[i]));
}
it('checks the whole arch and its site, including a second panel sharing the batch', () => {
  const d = draw('tile_house01', Float32Array.from([...crown(false), ...crown(true)]));
  expect(closedDoors(d.positions)?.map((v) => v.pair)).toEqual([false, true]);
  const b = new Joinery();
  expect(refit(b, [d])).toEqual(new Set([0]));
  expect(b.batches.get('iron')!.positions.length).toBeGreaterThan(0);
  const mismatch = new Joinery();
  d.positions[d.positions.length - 1] += 1.25;
  expect(refit(mismatch, [d]).size).toBe(0);
  expect(mismatch.batches.size).toBe(0);
});
it('never retires characters, transparent surfaces, partial captures or a different set of indices', () => {
  const d = draw('tile_house01', crown(false));
  const variants = [
    { character: true },
    { alpha: 0.7 },
    { emissive: true },
    { blended: true },
    { cutout: true },
    { width: 64 },
  ].map((change) => ({ ...d, surface: { ...d.surface!, ...change } }));
  const b = new Joinery();
  expect(
    refit(b, [
      ...variants,
      { ...d, indices: d.indices.slice().reverse() },
      draw('tile_house01', d.positions.slice(6)),
    ]).size
  ).toBe(0);
  expect(b.batches.size).toBe(0);
});
it('reconstructs the hinge line of a tilted panel and rejects an incomplete skin', () => {
  const coords = (x: number, y: number, z: number) => [
    129.414 + y * -0.866 + z * 0.5,
    3.858 + y * 0.5 + z * 0.866,
    -130 - x,
  ];
  const vertices = [
    coords(-0.457, -0.866, 0),
    coords(0.457, -0.866, 0),
    coords(0.457, 0, 0),
    coords(-0.457, 0, 0),
    coords(-0.457, -0.866, -0.096),
    coords(0.457, -0.866, -0.096),
    coords(0.457, 0, -0.096),
    coords(-0.457, 0, -0.096),
  ];
  const indices = [
    0, 1, 2, 0, 2, 3, 4, 5, 1, 4, 1, 0, 5, 6, 2, 5, 2, 1, 6, 7, 3, 6, 3, 2, 7, 4, 0, 7, 0, 3,
  ];
  const d = draw('tile_ston06', Float32Array.from(indices.flatMap((i) => vertices[i])));
  const hatch = hatchFrames(d.positions, d.indices)![0];
  expect(hatch.frame(0, hatch.h, 0.039)[0]).toBeCloseTo(129.414, 4);
  expect(refit(new Joinery(), [d])).toEqual(new Set([0]));
  d.positions[88] += 0.3;
  expect(hatchFrames(d.positions, d.indices)).toBeUndefined();
});
it('keeps the windlass, rope and rounded masonry in the surveyed envelope', () => {
  const b = new Joinery();
  drawWell(b, wall(0, 0, Math.sqrt(3), -1));
  for (const key of ['flax', 'limestone', 'basalt', 'pool', 'slate'] as const)
    expect(b.batches.has(key)).toBe(true);
  for (const g of b.batches.values()) {
    const p = g.positions;
    for (let i = 0; i < p.length; i += 3)
      if (!(p[i + 1] >= 0 && p[i + 1] < 2.82 && Math.hypot(p[i], p[i + 2]) < 1.36))
        throw Error('Outside the well');
  }
});
it('builds finite float32 surfaces and non-singular UV charts for the well, flower border and arch', () => {
  const b = new Joinery();
  refit(b, [draw('tile_house01', crown(false))]);
  drawWell(b, wall(146.995, -116.997, Math.sqrt(3), -1));
  wildflowers(b, wall(136, -133, 0, 1), 21, 0.82, 3);
  for (const [key, g] of b.batches) {
    const p = Float32Array.from(g.positions),
      uv = Float32Array.from(g.uvs);
    expect(g.normals.every(Number.isFinite)).toBe(true);
    for (let k = 0; k < g.indices.length; k += 3) {
      const [a, b, c] = g.indices.slice(k, k + 3);
      const det = (v: Float32Array, n: number, i: number, j: number) =>
        (v[b * n + i] - v[a * n + i]) * (v[c * n + j] - v[a * n + j]) -
        (v[b * n + j] - v[a * n + j]) * (v[c * n + i] - v[a * n + i]);
      const area = Math.hypot(det(p, 3, 0, 1), det(p, 3, 1, 2), det(p, 3, 2, 0));
      if (!(area > 1e-10 && Math.abs(det(uv, 2, 0, 1)) > 1e-10))
        throw Error('Degenerate triangle in ' + key);
    }
  }
});

it('replaces a whole ladder, but leaves a detached rung in its original batch', () => {
  const pos: number[] = [];
  for (let i = 0; i < 2; i++) {
    if (i === 1)
      for (let j = 9; j > 0; j--)
        for (let n = 0; n < 18; n++) {
          pos.push(n % 2 ? 0.7 : 0.05, 1.65 + j * 0.32 + (n % 2 ? 0.029 : -0.029), -144 - 0.06 * j);
        }
    for (let j = 0; j < 36; j++)
      pos.push(
        0.75 * i + (j % 2 ? 0.045 : -0.045),
        j % 4 > 1 ? 1.65 : 4.85,
        j % 4 > 1 ? -144 : -144.6
      );
  }
  const d = draw('tile_wood01', Float32Array.from(pos));
  expect(refit(new Joinery(), [d])).toEqual(new Set([0]));
  d.positions[3 * 36 + 2] += 1;
  expect(refit(new Joinery(), [d]).size).toBe(0);
});
