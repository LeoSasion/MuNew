import { expect, it } from 'vitest';
import { bramble, brambleMaps } from './bramble';

const habits = [
  ['bush', 0.5, 0.7],
  ['rosette', 0.27, 0.32],
  ['tuft', 0.18, 0.38],
] as const;

it('grows within the footprint used for scatter and roots every habit in the soil', () => {
  for (const [habit, radius, height] of habits) {
    const fixed = bramble(0, habit);
    expect(fixed.positions).toEqual(bramble(0, habit).positions);
    expect(fixed.positions).not.toEqual(bramble(17, habit).positions);
    for (const seed of [0, 1, 5, 9, 21, 83, 142, 990, -1]) {
      const m = bramble(seed, habit);
      const { positions: p, normals: n, uvs, colours } = m;
      let base = Infinity,
        top = -Infinity,
        reach = 0;
      expect(n.length).toBe(p.length);
      expect(uvs.length).toBe((p.length / 3) * 2);
      expect(colours.length).toBe((p.length / 3) * 4);
      expect(uvs.every((v) => v > 0 && v < 1)).toBe(true);
      expect(colours.every((v, i) => (i % 4 === 3 ? v === 1 : v > 0 && v <= 1))).toBe(true);
      for (let i = 0; i < p.length; i += 3) {
        base = Math.min(base, p[i + 1]);
        top = Math.max(top, p[i + 1]);
        reach = Math.max(reach, Math.hypot(p[i], p[i + 2]));
        if (!(Math.abs(Math.hypot(n[i], n[i + 1], n[i + 2]) - 1) < 1e-6))
          throw Error('Invalid plant normal');
      }
      expect(top).toBeGreaterThan(height * 0.58);
      expect(top).toBeLessThanOrEqual(height + 1e-7);
      expect(reach).toBeGreaterThan(radius * 0.6);
      expect(reach).toBeLessThanOrEqual(radius + 1e-7);
      expect(base).toBeLessThan(-0.01);
      expect(base).toBeGreaterThan(-0.046);
    }
  }
});

it('retains nonzero surface and UV area after float32 upload', () => {
  for (const [habit] of habits) {
    const m = bramble(71, habit);
    const p = Float32Array.from(m.positions),
      uv = Float32Array.from(m.uvs);
    expect(m.indices.every((i) => Number.isInteger(i) && i >= 0 && i < p.length / 3)).toBe(true);
    for (let j = 0; j < m.indices.length; j += 3) {
      const [a, b, c] = m.indices.slice(j, j + 3);
      const d = (id: number, axis: number) => p[id * 3 + axis] - p[a * 3 + axis];
      const cross = (u: number, v: number) => d(b, u) * d(c, v) - d(b, v) * d(c, u);
      const tex = (id: number, axis: number) => uv[id * 2 + axis] - uv[a * 2 + axis];
      const area = Math.hypot(cross(0, 1), cross(1, 2), cross(2, 0));
      const chart = Math.abs(tex(b, 0) * tex(c, 1) - tex(b, 1) * tex(c, 0));
      if (!(area > 1e-8 && chart > 1e-7)) throw Error('Collapsed plant triangle');
    }
  }
});

it('packs opaque, non-metallic leaves and bark with independent roughness', () => {
  const { width, height, rgba, normal, orm } = brambleMaps();
  expect([width, height, rgba.length, normal.length, orm.length]).toEqual([
    256, 256, 262144, 262144, 262144,
  ]);
  let leaf = 0,
    wood = 0;
  for (let y = 0; y < height; y++) {
    leaf += orm[4 * (width * y + 50) + 1];
    wood += orm[4 * (width * y + 207) + 1];
  }
  expect(leaf).toBeLessThan(wood * 0.8);
  for (let i = 0; i < rgba.length; i += 4) {
    if (
      rgba[i + 3] !== 255 ||
      orm[i + 2] !== 0 ||
      normal[i + 2] <= 127 ||
      normal[i + 3] !== 255 ||
      orm[i + 3] !== 255
    )
      throw Error('Invalid bramble map channels');
  }
  expect(() => brambleMaps(8)).toThrow(RangeError);
});
