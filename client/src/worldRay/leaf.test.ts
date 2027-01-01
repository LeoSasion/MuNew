import { expect, it } from 'vitest';
import { canScatterLeaves, foliageMaterial, leafThickness, wrapLeafNormals } from './leaf';
import { shoots, grow } from './flora';
import { variations } from './vegetation';

it('reserves backlighting only for leaf tissue on a capable pipeline', () => {
  for (const species of ['pine', 'fern', 'sedge', 'thorn'] as const) {
    const m = foliageMaterial(species, true);
    expect(m.lobes?.scatter).toBeGreaterThan(0);
    expect(m.lobes?.thickness).toBeGreaterThan(0);
    expect(m.lobes?.thickness).toBeLessThan(0.002);
    expect(m.emissive).toBeUndefined();
    expect(m.lobes?.transmission).toBeUndefined();
    const fallback = foliageMaterial(species, false);
    expect(fallback.lobes).toBeUndefined();
    expect(fallback.cutoff).toBe(m.cutoff);
    expect(fallback.doubleSided).toBe(true);
  }
  for (const species of ['oak', 'stump'] as const)
    expect(foliageMaterial(species, true).lobes).toBeUndefined();
});
it('matches the scatter atlas to the cutout and lets more light through sedge edges than stems', () => {
  for (const species of ['pine', 'fern', 'sedge', 'thorn'] as const) {
    const { rgba, n } = shoots(species);
    const map = leafThickness(species, rgba, n);
    for (let i = 0; i < map.length; i += 4) {
      if (map[i + 3] !== rgba[i + 3] || (map[i] > 0 && map[i + 1] > 0) !== rgba[i + 3] > 0)
        throw Error('Inconsistent foliage mask');
    }
    if (species === 'sedge') {
      const stem = 4 * (n * 64 + 28),
        edge = 4 * (n * 64 + 41),
        tip = 4 * (n * 226 + 41);
      expect(map[stem + 1]).toBeGreaterThan(map[edge + 1]);
      expect(map[edge + 1]).toBeGreaterThan(map[tip + 1]);
      expect(map[stem]).toBeLessThan(map[edge]);
      expect(map[edge]).toBeLessThan(map[tip]);
    }
  }
});
it('keeps differently arched fronds inside the forest floor exclusion radius', () => {
  for (let j = 0; j < variations.fern; j++) {
    const { positions: p } = grow('fern', j).leaves;
    let r = 0;
    for (let i = 0; i < p.length; i += 3) r = Math.max(r, Math.hypot(p[i], p[i + 2]));
    expect(r * 1.09).toBeLessThan(1.09);
  }
});

it('requires both reserved lobes and usable programs for thin leaves', () => {
  const available = { refused: 0, missing: 0 };
  expect(canScatterLeaves(true, available)).toBe(true);
  expect(canScatterLeaves(false, available)).toBe(false);
  for (const status of [
    undefined,
    null,
    { ...available, missing: 1 },
    { ...available, refused: 1 },
  ])
    expect(canScatterLeaves(true, status)).toBe(false);
});

it('retains the leaf silhouette, UVs, cutout and fold on both sides without copying wood', () => {
  const mesh = {
    positions: [0, 0, 0, 0, 0, 1, 1, 0, 0, 1, 1, 1, 1, 2, 1, 1, 1, 2],
    normals: [0, 1, 0, 0, 1, 0, 0.8, 0.6, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0],
    uvs: [0, 0, 0, 1, 0.4, 1, 0.8, 0, 0.8, 1, 1, 1],
    colours: Array.from({ length: 6 }, () => [0.9, 0.8, 0.7, 0.5]).flat(),
    indices: [0, 1, 2, 3, 4, 5],
  };
  const front = mesh.positions.slice();
  wrapLeafNormals(mesh, 0.75);
  expect(mesh.indices).toEqual([0, 1, 2, 3, 4, 5, 6, 8, 7]);
  expect(mesh.positions).toEqual([...front, ...front.slice(0, 9)]);
  expect(mesh.normals.slice(9, 18)).toEqual([1, 0, 0, 1, 0, 0, 1, 0, 0]);
  expect(mesh.normals[6]).toBeGreaterThan(0);
  expect(mesh.normals[24]).toBeLessThan(0);
  expect(mesh.uvs.slice(12)).toEqual(mesh.uvs.slice(0, 6));
  expect(mesh.colours.every((v, i) => (i % 4 === 3 ? v === 0.5 : v <= 1))).toBe(true);
  for (const i of [0, 1, 2, 6, 7, 8]) {
    expect(mesh.normals[i * 3 + 1]).toBeGreaterThan(0.3);
    expect(Math.hypot(...mesh.normals.slice(3 * i, 3 * i + 3))).toBeCloseTo(1, 6);
  }
});

it('keeps each woodland leaf chart intact when scattering is unavailable', () => {
  for (const species of ['pine', 'fern', 'sedge', 'thorn'] as const) {
    const { leaves } = grow(species, 0);
    const count = leaves.indices.length;
    wrapLeafNormals(leaves);
    expect(leaves.indices.length).toBe(count * 2);
    const half = leaves.positions.length / 6;
    expect(leaves.positions.slice(half * 3)).toEqual(leaves.positions.slice(0, half * 3));
    expect(leaves.uvs.slice(half * 2)).toEqual(leaves.uvs.slice(0, half * 2));
    expect(leaves.normals.every(Number.isFinite)).toBe(true);
  }
});
