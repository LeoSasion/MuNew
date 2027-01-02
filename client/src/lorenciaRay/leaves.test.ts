import { expect, it } from 'vitest';
import { leafBatch } from './leaves';
import type { Draw } from './pipeline';
import { sourceGeometry } from '../worldRay/source';
import { LEAF_BACK } from '../worldRay/leaf';

it('separates the S6 canopy cards from bark, bales, gear, effects and incomplete batches', () => {
  const surface = {
    name: 'tree_04',
    cutoff: 0.25,
    width: 64,
    height: 64,
    alpha: 1,
    cutout: true,
    doubleSided: true,
  };
  const card = {
    name: 'tree_04',
    indices: new Uint32Array(360),
    positions: new Float32Array(1080),
    surface,
  } as Draw;
  if (!card.surface) throw Error('Missing test atlas');
  expect(leafBatch(card)).toBe('canopy');
  for (const change of [
    { cutout: false },
    { character: true },
    { blended: true },
    { emissive: true },
    { name: 'grass_01' },
    { width: 32 },
    { height: 128 },
  ])
    expect(leafBatch({ ...card, surface: { ...card.surface, ...change } })).toBeUndefined();
  expect(
    leafBatch({ ...card, indices: new Uint32Array(18), positions: new Float32Array(54) })
  ).toBeUndefined();
  expect(
    leafBatch({ ...card, name: 'grass_01', surface: { ...card.surface, name: 'grass_01' } })
  ).toBeUndefined();
});

it('rebuilds the two sides on field upload or an updated canopy without changing live source ranges', () => {
  const draw = {
    name: 'Grass',
    indices: Uint32Array.of(0, 1, 2),
    positions: Float32Array.of(0, 0, 0, 0, 1, 0, 0, 1, 1),
    normals: Float32Array.of(1, 0, 0, 1, 0, 0, 1, 0, 0),
    uvs: Float32Array.of(0, 0, 0, 1, 1, 1),
    colors: new Float32Array(12).fill(0.75),
  };
  expect(leafBatch(draw)).toBe('field');
  for (const foliage of ['field', 'canopy'] as const) {
    const d = { ...draw, foliage, colors: foliage === 'field' ? draw.colors : undefined };
    const first = sourceGeometry(d);
    d.positions[0] += 2;
    const next = sourceGeometry(d);
    expect([...next.indices]).toEqual([0, 1, 2, 3, 5, 4]);
    expect(next.positions[9]).toBe(first.positions[0] + 2);
    expect(next.colours?.[12]).toBeCloseTo((d.colors?.[0] ?? 1) * LEAF_BACK, 6);
    expect(next.colours?.[15]).toBe(d.colors?.[3] ?? 1);
    expect(d.positions).toHaveLength(9);
  }
});
