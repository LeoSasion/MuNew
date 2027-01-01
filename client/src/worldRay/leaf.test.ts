import { expect, it } from 'vitest';
import { foliageMaterial, leafThickness } from './leaf';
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
