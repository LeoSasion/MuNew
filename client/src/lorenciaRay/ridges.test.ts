import { expect, it, vi } from 'vitest';
import { ridges, strata, treeline } from './ridges';

vi.mock('raysynapse', () => ({}));

const hills = ridges();

it('closes all the lit contours and keeps pale deposits on high, shallow slopes', () => {
  const { positions, colours, normals } = hills;
  let snow = 0;
  let darkRock = 0;
  for (let k = 0; k < positions.length / 3; k++) {
    if (k % 1025 === 0) {
      const end = k + 1024;
      expect(normals.slice(3 * k, 3 * k + 3)).toEqual(normals.slice(3 * end, 3 * end + 3));
      expect(colours.slice(4 * k, 4 * k + 4)).toEqual(colours.slice(4 * end, 4 * end + 4));
    }
    const height = positions[k * 3 + 1],
      blue = colours[k * 4 + 2];
    if (blue > 0.55) {
      if (height < 15 || normals[k * 3 + 1] < 0.44) throw Error('snow below treeline or on cliff');
      snow++;
    } else if (height > 20 && blue < 0.32) darkRock++;
  }
  expect(snow).toBeGreaterThan(400);
  expect(darkRock).toBeGreaterThan(400);
  expect(colours.every((v) => v >= 0 && v <= 1)).toBe(true);
});

it('uses one indexed forest beyond the playfield with nondegenerate profile triangles', () => {
  const { indices, positions, normals, uvs } = treeline(hills);
  expect(indices.length / 3).toBeGreaterThan(12000);
  expect(indices.length / 3).toBeLessThan(70000);
  expect(normals.length).toEqual(positions.length);
  for (let k = 0; k < positions.length; k += 3) {
    const edge = Math.max(Math.abs(positions[k] - 128), Math.abs(positions[k + 2] + 128));
    if (!(edge > 128 && edge < 168)) throw Error('tree outside foothills');
    if (!(Math.abs(Math.hypot(normals[k], normals[k + 1], normals[k + 2]) - 1) < 1e-5))
      throw Error('bad normal');
  }
  for (let i = 0; i < indices.length; i += 3) {
    const a = 2 * indices[i],
      b = 2 * indices[i + 1],
      c = 2 * indices[i + 2];
    const det =
      (uvs[b] - uvs[a]) * (uvs[c + 1] - uvs[a + 1]) - (uvs[b + 1] - uvs[a + 1]) * (uvs[c] - uvs[a]);
    if (!(Math.abs(det) > 1e-6)) throw Error('invalid tree tangent');
  }
});

it('leaves both open passes and snow-capped summits in every quadrant', () => {
  for (let side = 0; side < 4; side++) {
    const crest = [];
    for (let i = 256 * side; i < 256 * (side + 1); i++) {
      let height = 0;
      for (let k = i * 3 + 1; k < hills.positions.length; k += 1025 * 3)
        height = Math.max(height, hills.positions[k]);
      crest.push(height);
    }
    expect(Math.max(...crest)).toBeGreaterThan(28);
    expect(Math.min(...crest)).toBeLessThan(19);
  }
});

it('wraps the strata at the seam and keeps detail maps opaque with forward normals', () => {
  for (let k = 0; k < hills.uvs.length; k += 1025 * 2) {
    expect(hills.uvs[k + 2048] - hills.uvs[k]).toBe(48);
    expect(hills.uvs[k + 2049]).toBe(hills.uvs[k + 1]);
  }
  const { n, normal, rgba } = strata();
  for (const map of [normal, rgba]) {
    expect(map.length).toBe(4 * n * n);
    expect(map.every((v, i) => i % 4 !== 3 || v === 255)).toBe(true);
  }
  expect(normal.every((v, i) => i % 4 !== 2 || v > 127)).toBe(true);
  expect(normal.some((v, i) => i % 4 === 2 && v < 220)).toBe(true);
  expect(rgba.some((v, i) => i % 4 === 0 && v < 120)).toBe(true);
});
