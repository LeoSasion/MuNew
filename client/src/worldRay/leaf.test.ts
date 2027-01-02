import { expect, it } from 'vitest';
import { canScatterLeaves, foliageMaterial, leafThickness, leafFaces, LEAF_BACK } from './leaf';
import { bramble, BARK_U } from './bramble';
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
    expect(fallback.doubleSided).toBe(false);
    expect(m.doubleSided).toBe(false);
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
  const original = structuredClone(mesh);
  const out = leafFaces(mesh, 'bush', 0.75);
  expect(mesh).toEqual(original);
  expect([...out.indices]).toEqual([0, 1, 2, 3, 4, 5, 6, 8, 7]);
  expect([...out.positions]).toEqual([...mesh.positions, ...mesh.positions.slice(0, 9)]);
  expect([...out.normals.slice(9, 18)]).toEqual([1, 0, 0, 1, 0, 0, 1, 0, 0]);
  expect(out.normals[6]).toBeGreaterThan(0);
  expect(out.normals[24]).toBeLessThan(0);
  expect(out.uvs.slice(12)).toEqual(out.uvs.slice(0, 6));
  expect(out.colours.every((v, i) => (i % 4 === 3 ? v === 0.5 : v <= 1))).toBe(true);
  for (const i of [0, 1, 2, 6, 7, 8]) {
    expect(out.normals[i * 3 + 1]).toBeGreaterThan(0.82);
    expect(Math.hypot(...out.normals.slice(3 * i, 3 * i + 3))).toBeCloseTo(1, 6);
  }
});

it('keeps both faces coincident with a darker linear underside across cultivars and atlases', () => {
  expect(LEAF_BACK).toBeGreaterThanOrEqual(0.72);
  expect(LEAF_BACK).toBeLessThanOrEqual(0.88);
  for (const kind of ['rosette', 'bush', 'tuft', 'fern', 'thorn', 'sedge', 'pine'] as const) {
    const garden = kind === 'rosette' || kind === 'bush' || kind === 'tuft';
    for (let i = 0; i < (garden ? 3 : variations[kind]); i++) {
      const m = garden ? bramble(301 + 71 * i, kind) : grow(kind, i).leaves;
      const cut = garden ? BARK_U : Infinity;
      const { indices, normals, positions, uvs, colours } = leafFaces(m, kind, cut);
      let back = m.positions.length / 3;
      let faces = m.indices.length;
      for (let j = 0; j < m.indices.length; j += 3) {
        if (m.uvs[m.indices[j] * 2] >= cut) continue;
        for (const k of [0, 2, 1]) {
          const a = m.indices[j + k],
            b = indices[faces++];
          if (
            b < m.positions.length / 3 ||
            positions[3 * a] !== positions[3 * b] ||
            positions[3 * a + 1] !== positions[3 * b + 1] ||
            positions[3 * a + 2] !== positions[3 * b + 2]
          )
            throw Error('Broken reverse winding: ' + kind);
        }
      }
      expect(faces).toBe(indices.length);
      for (let j = 0; j < m.positions.length / 3; j++) {
        if (m.uvs[2 * j] >= cut) {
          if (
            colours[j * 4] !== Math.fround(m.colours[j * 4]) ||
            normals[j * 3 + 1] !== Math.fround(m.normals[j * 3 + 1])
          )
            throw Error('Changed bark');
          continue;
        }
        for (let ch = 0; ch < 4; ch++) {
          const scale = ch === 3 ? 1 : LEAF_BACK;
          if (colours[back * 4 + ch] !== Math.fround(colours[j * 4 + ch] * scale))
            throw Error('Back pigment or alpha: ' + kind);
        }
        if (uvs[back * 2] !== uvs[j * 2] || uvs[back * 2 + 1] !== uvs[j * 2 + 1])
          throw Error('Back UV: ' + kind);
        for (const id of [j, back]) {
          const n = id * 3;
          const len = Math.hypot(normals[n], normals[n + 1], normals[n + 2]);
          if (!(Math.abs(len - 1) < 1e-6 && normals[n + 1] > (kind === 'rosette' ? 0.66 : 0.35)))
            throw Error('Invalid sky normal: ' + kind);
        }
        back++;
      }
      expect(positions.length).toBe(3 * back);
    }
  }
});

it('keeps the base of an upright rosette shaded without blacking out its tip', () => {
  const m = leafFaces(
    {
      positions: [0, 0, 0, 0, 1, 0, 0, 1, 1],
      normals: [1, 0, 0, 1, 0, 0, 1, 0, 0],
      uvs: [0, 0, 0, 1, 0.5, 1],
      colours: new Float32Array(12).fill(1),
      indices: [0, 1, 2],
    },
    'rosette'
  );
  const sky = (i: number) => m.normals[i * 3 + 1];
  expect(sky(1) - sky(0)).toBeGreaterThan(0.1);
  expect(sky(4) - sky(3)).toBeGreaterThan(0.1);
  expect(sky(4)).toBeGreaterThan(0.9);
  expect(m.colours[16]).toBeCloseTo(LEAF_BACK);
});

it('keeps world-space blades independent of their distance from the map origin', () => {
  for (const kind of ['field', 'ivy', 'canopy'] as const) {
    const m = {
      positions: Float32Array.of(0, 0, 0, 0, 1, 0, 0, 1, 1),
      indices: Uint32Array.of(0, 1, 2),
      normals: Float32Array.of(1, 0, 0, 1, 0, 0, 1, 0, 0),
      colours: new Float32Array(12).fill(1),
      uvs: Float32Array.of(0, 0, 0, 1, 1, 1),
    };
    const a = leafFaces(m, kind);
    const b = leafFaces(
      { ...m, positions: m.positions.map((v, i) => v + (i % 3 === 0 ? 125 : -132)) },
      kind
    );
    expect(b.normals).toEqual(a.normals);
    expect(b.colours[12]).toBeCloseTo(LEAF_BACK);
    expect(b.colours[15]).toBe(1);
    expect([...b.indices]).toEqual([0, 1, 2, 3, 5, 4]);
  }
});
