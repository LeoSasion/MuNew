import { describe, expect, it } from 'vitest';
import { planVegetation, type VegetationProfile } from './vegetation';

function layer(name: string, cutout: boolean, ...xs: number[]) {
  const positions = Float32Array.from(
    xs.flatMap((x) => [x - 0.5, 0, -130, x + 0.5, 0, -130, x + 0.5, 3, -130])
  );
  return {
    name,
    positions,
    indices: Uint32Array.from({ length: positions.length / 3 }, (_, i) => i),
    surface: { cutout, character: false, blended: false },
  };
}

// Synthetic map signatures. These coordinates happen to be inside Lorencia's
// tavern, so accidentally reusing that map's exclusions would fail the test.
const ridge: VegetationProfile = {
  accept: (p) => p.y > 10,
  pairDistance: 0.45,
  rules: [
    {
      name: 'fir',
      stride: 3,
      cutout: false,
      rootBand: 0.1,
      pair: { name: 'needles', stride: 3, cutout: true },
      species: 'pine',
      size: (p) => p.height / 3,
    },
  ],
};
const ground = () => 13;

describe('map-specific vegetation', () => {
  it('takes material names, species and exclusions only from the active profile', () => {
    const draws = [layer('fir', false, 125), layer('needles', true, 125), layer('reed', true, 127)];
    const a = planVegetation(draws, ground, ridge);
    const bank: VegetationProfile = {
      accept: (p) => p.x > 126,
      pairDistance: 0.2,
      rules: [{ name: 'reed', stride: 3, cutout: true, species: 'sedge', size: () => 0.8 }],
    };
    const b = planVegetation(draws, ground, bank);
    expect(a.hidden).toEqual(new Set([0, 1]));
    expect(a.plants[0]).toMatchObject({
      species: 'pine',
      transform: { position: [125, 13, -130] },
    });
    expect(b.hidden).toEqual(new Set([2]));
    expect(b.plants[0]).toMatchObject({
      species: 'sedge',
      transform: { position: [127, 13, -130] },
    });
    expect(planVegetation(draws, () => 8, ridge).hidden.size).toBe(0);
    expect(planVegetation(draws, ground, ridge)).toEqual(a);
  });

  it('does not consume a companion twice or pair a source with itself', () => {
    const trunk = layer('fir', false, 125);
    const pair = layer('needles', true, 125);
    expect(planVegetation([trunk, trunk, pair], ground, ridge).hidden).toEqual(new Set([0, 2]));
    const same = { name: 'fir', stride: 3, cutout: false };
    const rules = [{ ...ridge.rules[0], pair: same }];
    expect(planVegetation([trunk], ground, { ...ridge, rules }).hidden.size).toBe(0);
  });

  it('keeps both source batches intact if even one placement is uncertain', () => {
    const trunk = layer('fir', false, 125, 126);
    const leaf = layer('needles', true, 125, 126);
    const keep = (other: typeof leaf, profile = ridge) => {
      expect(planVegetation([trunk, other], ground, profile)).toEqual({
        hidden: new Set(),
        plants: [],
      });
    };
    keep(layer('needles', true, 125, 126.5));
    keep(layer('needles', true, 125));
    keep(leaf, { ...ridge, rules: [{ ...ridge.rules[0], size: (p) => (p.x < 126 ? 1 : NaN) }] });
    keep(leaf, { ...ridge, rules: [{ ...ridge.rules[0], stride: 0 }] });
    keep({ ...leaf, surface: { ...leaf.surface, character: true } });
    keep({ ...leaf, surface: { ...leaf.surface, blended: true } });
    expect(
      planVegetation([trunk, leaf], (x) => (x > 125 ? undefined : 13), ridge).hidden.size
    ).toBe(0);
    leaf.indices[3] = 0;
    keep(leaf);
  });
});
