import { expect, it } from 'vitest';
import { kerb, kerbMaps } from './kerb';

const bed = [
  [135.1, 1.63, -132.1],
  [136.9, 1.63, -132.1],
  [136.9, 1.63, -134.9],
  [135.1, 1.63, -134.9],
] as const;

// Normals and UVs split vertices on face boundaries. Check the actual seam
// after float32 upload by matching directed edges by position.
function verify(m: ReturnType<typeof kerb>) {
  const p = Float32Array.from(m.positions),
    uv = Float32Array.from(m.uvs),
    n = m.normals;
  expect(m.indices.length).toBeGreaterThan(0);
  expect(p.length).toBe(n.length);
  expect(uv.length * 3).toBe(p.length * 2);
  expect(m.colours.length).toBe(uv.length * 2);
  expect(m.colours.every((x, i) => (i % 4 === 3 ? x === 1 : x > 0 && x <= 1))).toBe(true);
  const unmatched = new Set<string>();
  const key = (j: number) => p.subarray(j * 3, j * 3 + 3).join(',');
  let volume = 0;
  for (let k = 0; k < m.indices.length; k += 3) {
    const a = m.indices[k],
      b = m.indices[k + 1],
      c = m.indices[k + 2];
    for (const [from, to] of [
      [a, b],
      [b, c],
      [c, a],
    ]) {
      const forward = key(from) + '/' + key(to),
        reverse = key(to) + '/' + key(from);
      if (unmatched.has(forward)) throw Error('Duplicate directed edge');
      if (!unmatched.delete(reverse)) unmatched.add(forward);
    }
    const d = (i: number, j: number) => p[i * 3 + j] - p[a * 3 + j];
    const cross = (i: number, j: number) => d(b, i) * d(c, j) - d(b, j) * d(c, i);
    const x = cross(1, 2),
      y = cross(2, 0),
      z = cross(0, 1),
      area = Math.hypot(x, y, z);
    if (!(area > 1e-8)) throw Error('Degenerate kerbstone');
    for (const i of [a, b, c]) {
      const dot = n[3 * i] * x + n[3 * i + 1] * y + n[3 * i + 2] * z;
      if (
        !(
          Math.abs(Math.hypot(n[3 * i], n[3 * i + 1], n[3 * i + 2]) - 1) < 1e-6 &&
          dot > 0.999 * area
        )
      )
        throw Error('Invalid face normals');
    }
    const u = (j: number, i: number) => uv[j * 2 + i] - uv[a * 2 + i];
    if (!(Math.abs(u(b, 0) * u(c, 1) - u(c, 0) * u(b, 1)) > 1e-8)) throw Error('UV singularity');
    volume += (x * p[a * 3] + y * p[a * 3 + 1] + z * p[a * 3 + 2]) / 6;
  }
  expect(unmatched.size).toBe(0);
  return volume;
}

it('closes the four mitres in either winding, including a repeated final survey point', () => {
  for (const corners of [bed, [...bed].reverse(), [...bed, bed[0]]]) {
    const m = kerb(corners, 0.16, 0.19, 23, true);
    const fraction = verify(m) / (0.16 * 0.19 * 9.2);
    expect(fraction).toBeGreaterThan(0.9);
    expect(fraction).toBeLessThan(1.11);
    const cuts = m.positions.filter(
      (_, i) =>
        i % 3 === 0 &&
        Math.abs(m.positions[i + 2] + 132.1) < 0.09 &&
        Math.abs(m.positions[i] - 135.1) < 0.09 &&
        Math.abs(m.positions[i + 2] + 132.1 + (m.positions[i] - 135.1)) < 1e-6
    );
    expect(cuts.length).toBeGreaterThan(4);
  }
});

it('ends both sides of a sloping open run and repeats chips by seed', () => {
  const line = [
    [147, 1.65, -117],
    [148.67, 1.84, -117],
    [150, 1.8, -115.95],
  ] as const;
  const m = kerb(line, 0.17, 0.185, 17, false);
  expect(verify(m)).toBeGreaterThan(0.08);
  expect(m.positions).toEqual(kerb(line, 0.17, 0.185, 17, false).positions);
  expect(m.positions).not.toEqual(kerb(line, 0.17, 0.185, 18, false).positions);
});

it('skips invalid paths atomically, avoiding partial or inverted corners', () => {
  for (const points of [
    [],
    [bed[0], bed[0]],
    [bed[0], bed[1], bed[0]],
    [bed[0], bed[1], [136.9, 1.63, -132.14]],
    [bed[0], [1, NaN, 2]],
  ] as const)
    expect(kerb(points, 0.16, 0.17, 4, false).positions).toHaveLength(0);
});

it('pairs damp limestone with dielectric occlusion, roughness and unit tangent normals', () => {
  const n = 128,
    { normal, orm, rgba } = kerbMaps(n);
  let foot = 0,
    top = 0,
    roughMin = 255,
    roughMax = 0,
    relief = 0;
  for (let i = 0; i < 4 * n * n; i += 4) {
    if (orm[i + 2] !== 0 || orm[i + 3] !== 255 || rgba[i + 3] !== 255 || normal[i + 3] !== 255)
      throw Error('Invalid channels');
    const x = normal[i] - 127.5,
      y = normal[i + 1] - 127.5,
      z = normal[i + 2] - 127.5;
    if (!(Math.abs(Math.hypot(x, y, z) - 127.5) < 1 && z > 0)) throw Error('Invalid relief');
    relief += Math.abs(x) + Math.abs(y);
    roughMin = Math.min(roughMin, orm[i + 1]);
    roughMax = Math.max(roughMax, orm[i + 1]);
    if (i < 4 * n * 12) {
      foot += rgba[i + 1];
      top += rgba[4 * n * (n / 2 - 6) + i + 1];
    }
  }
  expect(foot).toBeLessThan(0.86 * top);
  expect(roughMax - roughMin).toBeGreaterThan(55);
  expect(relief / (n * n)).toBeGreaterThan(2);
});
