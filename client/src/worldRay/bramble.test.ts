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

it('gives the three planted shrubs distinct silhouettes and foliage heights', () => {
  const crowns = [301, 372, 443].map((seed) => {
    const { positions, uvs } = bramble(seed, 'bush');
    let height = 0,
      radius = 0,
      leaves = 0,
      low = 0;
    for (let i = 0; i < positions.length / 3; i++) {
      if (uvs[i * 2] > 0.73) continue;
      const y = positions[i * 3 + 1];
      height = Math.max(height, y);
      radius = Math.max(radius, Math.hypot(positions[i * 3], positions[i * 3 + 2]));
      leaves++;
      if (y < 0.15) low++;
    }
    return { height, aspect: height / radius, low: low / leaves };
  });
  const heights = crowns.map((c) => c.height).sort((a, b) => a - b);
  expect(heights[1] - heights[0]).toBeGreaterThan(0.06);
  expect(heights[2] - heights[1]).toBeGreaterThan(0.06);
  const [spreading, , upright] = crowns.sort((a, b) => a.aspect - b.aspect);
  expect(upright.aspect).toBeGreaterThan(spreading.aspect * 1.35);
  expect(spreading.low).toBeGreaterThan(upright.low + 0.04);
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

it('reserves scattering for tissue and attenuates it at the midrib and base', () => {
  expect(brambleMaps(32).scatter).toBeUndefined();
  const { scatter: s, width: w } = brambleMaps(256, true);
  const at = (u: number, v: number) => 4 * (Math.floor(w * u) + w * Math.floor(w * v));
  const vein = at(0.262, 0.78),
    rim = at(0.46, 0.78),
    base = at(0.262, 0.05);
  expect(s![vein]).toBeLessThan(s![rim]);
  expect(s![vein + 1]).toBeGreaterThan(s![rim + 1]);
  expect(s![base + 1]).toBeGreaterThan(s![vein + 1]);
  for (let y = 0; y < w; y++) {
    for (let x = 0; x < w; x++) {
      const i = 4 * (x + y * w);
      if ((x + 0.5) / w > 0.728 ? s![i] !== 0 : s![i] === 0 || s![i + 1] === 0)
        throw Error('Invalid tissue mask');
    }
  }
});
