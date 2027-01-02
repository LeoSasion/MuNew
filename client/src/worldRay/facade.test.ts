import { expect, it } from 'vitest';
import { framing, sconce, shifted, wall } from './facade';
import { Joinery } from './joinery';
import { wildflowers } from './border';
import { trailingVine } from './creeper';

it('orients posts, lamps and passage clearances in a slanted wall frame', () => {
  expect(() => wall(1, 1, 0, 0)).toThrow();
  const p = wall(-5, 9, 3, 4),
    b = new Joinery();
  const lamp = sconce(b, shifted(p, 2, 0.25), 3.2);
  expect(lamp).toEqual(p(2, 3.2, 0.646));
  const j = new Joinery();
  framing(j, p, {
    base: 0,
    top: 3.4,
    sill: 0.7,
    posts: [-1.1, 1.1, 3.3],
    passages: [0],
    braces: [0, 1],
  });
  const points = j.batches.get('ebony')!.positions;
  const widths = [];
  for (let i = 0; i < 72; i += 3) widths.push((points[i] + 5) * 0.8 - (points[i + 2] - 9) * 0.6);
  expect(Math.max(...widths) - Math.min(...widths)).toBeCloseTo(0.158, 5);
  for (const g of j.batches.values())
    for (let i = 0; i < g.indices.length; i += 3) {
      const ids = g.indices.slice(i, i + 3).map((v) => 3 * v);
      if (ids.every((v) => g.positions[v + 1] > 2.4)) continue;
      const us = ids.map((v) => (g.positions[v] + 5) * 0.8 - (g.positions[v + 2] - 9) * 0.6);
      expect(Math.min(...us) >= 1 || Math.max(...us) <= -1).toBe(true);
    }
});
it('anchors repeatable hanging leaves to the frame and tapers them to the chosen length', () => {
  const vine = (seed: number) => {
    const b = new Joinery();
    trailingVine(b, wall(0, 0, 0, 1), 3, 1.2, seed);
    return b;
  };
  const a = vine(12);
  expect(a.batches).toEqual(vine(12).batches);
  const first = a.batches.get('leaf'),
    other = vine(13).batches.get('leaf');
  if (!first || !other) throw Error('Missing vine foliage');
  expect(first.positions).not.toEqual(other.positions);
  const y = first.positions.filter((_, i) => i % 3 === 1);
  expect(Math.min(...y)).toBeGreaterThan(1.69);
  expect(Math.max(...y)).toBeLessThan(3.04);
});

it('keeps both halves of a folded leaf facing out on a wall or up in a border', () => {
  const vine = new Joinery(),
    border = new Joinery();
  const p = wall(0, 0, 0, 1);
  trailingVine(vine, p, 3, 1.2, 12);
  wildflowers(border, p, 121, 1, 2);
  for (const name of ['leaf', 'dryLeaf'] as const) {
    const normals = vine.batches.get(name)?.normals;
    expect(normals?.every((v, i) => i % 3 !== 2 || v > 0)).toBe(true);
  }
  for (const name of ['leaf', 'sage'] as const) {
    const normals = border.batches.get(name)?.normals;
    expect(normals?.every((v, i) => i % 3 !== 1 || v > 0)).toBe(true);
  }
});
