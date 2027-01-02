import { expect, it } from 'vitest';
import { grow, shoots } from './flora';
import { exclusionMask, understory } from './grove';
import { SIDE, STRIDE } from './ground';
import { type Plant, variations } from './vegetation';

const obstacles = [
  {
    positions: Float32Array.of(3, 0, -2, 3, 1, -4, 5, 0, -4, 22, 1, -7, 22, 1, -8, 23, 3, -8),
    indices: Uint32Array.of(0, 1, 2, 3, 4, 5),
  },
];

it('protects the actual footprints of batched obstacles and leaves gaps between them', () => {
  const blocked = exclusionMask(obstacles);
  expect(blocked(3, -2, 0)).toBe(true);
  expect(blocked(23.6, -8, 0.75)).toBe(true);
  expect(blocked(10, -5, 1)).toBe(false);
  expect(blocked(23.6, -8, 0.25)).toBe(false);
});

it('obeys per-map grass, slope, exclusion and extent rules with stable repeatable placements', () => {
  const map = new Uint8Array(SIDE * SIDE * STRIDE);
  for (let i = 0; i < map.length; i += STRIDE) {
    map[i] = 7;
    map[i + 1] = 255;
  }
  const scatter = (grass: number, seed: number) => {
    const plants: Plant[] = [];
    understory(
      plants,
      (x, z) => (x >= 0 && x < 30 && z <= 0 && z > -30 ? (x >= 12 ? 2 : 4) : undefined),
      map,
      obstacles,
      { grass, soil: 6, maxStep: 0.08, seed, allowed: (x, y, z) => z > -23 && y > 1 }
    );
    return plants;
  };
  const a = scatter(7, 42);
  expect(a.length).toBeGreaterThan(10);
  expect(a).toEqual(scatter(7, 42));
  expect(a).not.toEqual(scatter(7, 25));
  expect(scatter(0, 42)).toEqual([]);
  const blocked = exclusionMask(obstacles);
  for (const p of a) {
    const [x, y, z] = p.transform.position as readonly number[];
    const r = 0.88 * (p.transform.scale as readonly number[])[1];
    expect(blocked(x, z, r)).toBe(false);
    expect(x + r < 12 || x - r >= 12).toBe(true);
    expect(z - r).toBeGreaterThan(-23);
    expect(y).toBe(x >= 12 ? 2 : 4);
  }
});

it('grows tapered blades on an opaque atlas strip inside the measured root clearance', () => {
  const { n, rgba } = shoots('sedge');
  for (let v = 0; v < variations.sedge; v++) {
    const { leaves: b } = grow('sedge', v);
    let blades = 0;
    for (let j = 0; j < b.positions.length; j += 3) {
      const distance = Math.hypot(b.positions[j], b.positions[j + 2]);
      expect(distance * 1.09).toBeLessThan(0.88);
      const k = (j / 3) * 2,
        u = b.uvs[k],
        t = b.uvs[k + 1];
      if (u >= 0.25) continue;
      expect(rgba[4 * (Math.floor(t * n) * n + Math.floor(u * n)) + 3]).toBe(255);
      if (t < 0.1) expect(b.positions[j + 1]).toBeLessThan(0);
      if (t > 0.9) blades++;
    }
    expect(blades).toBeGreaterThan(18);
  }
});

it('keeps dense mature pine canopies asymmetric with real upturned tips', () => {
  for (let v = 0; v < variations.pine; v++) {
    const { leaves } = grow('pine', v);
    const count = leaves.positions.length / 18;
    expect(count).toBeGreaterThan(420);
    let up = 0,
      down = 0;
    for (let k = 0; k < leaves.positions.length; k += 18) {
      const p = leaves.positions;
      const rise = (p[k + 13] + p[k + 16] - p[k + 1] - p[k + 4]) * 0.5;
      if (rise > 0.08) up++;
      if (rise < -0.09) down++;
    }
    expect(up).toBeGreaterThan(count / 5);
    expect(down).toBeGreaterThan(count / 5);
  }
});
