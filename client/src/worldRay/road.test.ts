import { expect, it } from 'vitest';
import { roadLayout, roadAtlas, waterCover, verge, type RoadProfile } from './road';
import { partitionGround } from './ground';
const ground = { span: 1, tint: [100, 100, 100] as const, layers: [8] };
const rules: RoadProfile = {
  name: 'coast',
  slabs: 6,
  setts: 4,
  density: 48,
  maxSide: 512,
  exclude: (x) => x === 5,
};
function scene(z = 0) {
  const moor = new Uint8Array(256 * 256 * 6).fill(255);
  const positions: number[] = [],
    uvs: number[] = [],
    indices: number[] = [];
  for (const [x, a, b] of [
    [0, 8, 255],
    [1, 8, 4],
    [2, 4, 255],
    [3, 6, 4],
    [4, 5, 6],
    [5, 6, 255],
  ]) {
    moor.set([a, b, 0, 255, 255, 0], (x + 256 * z) * 6);
    positions.push(x, 1, -z, x + 1, 1, -z, x + 1, 1, -z - 1, x, 1, -z - 1);
    const k = x * 4;
    indices.push(k, k + 1, k + 2, k + 3, k, k + 2);
    uvs.push(x / 6, 0, (x + 1) / 6, 0, (x + 1) / 6, 1, x / 6, 1);
  }
  const t = (channels: number[]) => Uint8Array.from({ length: 6 * 4 }, (_, i) => channels[i % 4]);
  const atlas = {
    width: 6,
    height: 1,
    rgba: t([93, 93, 93, 255]),
    orm: t([240, 120, 0, 255]),
    normal: t([128, 128, 255, 255]),
  };
  const field = { ...atlas, rgba: t([32, 108, 44, 255]) };
  const d = {
    positions: Float32Array.from(positions),
    normals: Float32Array.from(positions, (_, k) => +(k % 3 === 1)),
    indices: Uint32Array.from(indices),
    paving: { ...atlas, moor, uvs: Float32Array.from(uvs) },
  };
  const { land } = partitionGround(d, atlas.rgba, ground)!;
  return { land, moor, field, atlas };
}
it('splits road triangles once and excludes authored blended water and interior floors', () => {
  const { land, moor, field, atlas } = scene();
  const before = land.uvs.slice();
  const result = roadAtlas(land, moor, atlas, field, ground, rules)!;
  const { mesh, maps } = result;
  expect(land.uvs).toEqual(before);
  expect(result.land.positions).toEqual(land.positions.slice(36));
  expect(result.land.uvs).toEqual(land.uvs.slice(24));
  expect(mesh.positions).toEqual(land.positions.slice(0, 36));
  expect(mesh.indices.length + result.land.indices.length).toBe(land.indices.length);
  expect(result.land.indices.slice(0, 6)).toEqual(Uint32Array.of(0, 1, 2, 3, 0, 2));
  expect((mesh.uvs[2] - mesh.uvs[0]) * maps.width).toBeCloseTo(48, 4);
  // Left edge of the first mixed tile starts on the original forest texture.
  const p = 4 * (maps.width * 26 + 3);
  expect(Array.from(maps.rgba.slice(p, p + 4))).toEqual([32, 108, 44, 255]);
  const q = p + 4 * 47;
  expect(maps.rgba[q]).toBeGreaterThan(32);
  expect(maps.orm[q + 2]).toBe(0);
  expect(
    Math.abs(127.5 - Math.hypot(...Array.from(maps.normal.slice(q, q + 3), (v) => v - 127.5)))
  ).toBeLessThan(1);
});
it('preserves the source at low atlas budgets or when an unrelated map provides different layer IDs', () => {
  const { land, moor, field, atlas } = scene();
  const plan = (profile: Partial<RoadProfile>) =>
    roadAtlas(land, moor, atlas, field, ground, { ...rules, ...profile });
  expect(plan({ maxSide: 40 })).toBeUndefined();
  expect(plan({ maxSide: 80 })?.density).toBe(34);
  expect(plan({ setts: 1, slabs: 2 })).toBeUndefined();
  expect(plan({ setts: 8 })).toBeUndefined();
  for (const v of [0, 1]) for (const x of [0, 0.45, 1]) expect(verge(v, x, 1 - x)).toBe(v);
});

it('keeps the source focus sharp and packs both scales without clipping a gutter', () => {
  const { land, moor, field, atlas } = scene();
  const fill = (data: Uint8Array) =>
    Uint8Array.from({ length: 80 * 80 * 4 }, (_, i) => data[i % 4]);
  const maps = {
    width: 80,
    height: 80,
    rgba: fill(atlas.rgba),
    normal: fill(atlas.normal),
    orm: fill(atlas.orm),
  };
  land.uvs.set([0, 0, 1, 0, 1, 1, 0, 1], 8);
  const profile = { ...rules, nearDensity: 96 };
  const result = roadAtlas(land, moor, maps, field, ground, profile)!;
  const uv = result.mesh.uvs;
  expect(result.focused).toBe(1);
  for (const [i, n] of [48, 96, 48].entries()) {
    const x = uv[i * 8] * result.maps.width,
      y = uv[i * 8 + 1] * result.maps.height;
    expect(uv[i * 8 + 4] * result.maps.width - x).toBeCloseTo(n, 3);
    expect(uv[i * 8 + 5] * result.maps.height - y).toBeCloseTo(n, 3);
    expect(Math.min(x, y, result.maps.width - x - n, result.maps.height - y - n)).toBeGreaterThan(
      2.99
    );
  }
  expect(roadAtlas(land, moor, maps, field, ground, { ...profile, maxSide: 128 })).toBeUndefined();
});

it('fits every focus footprint up to a full 25 by 25 window in a 3342 cell road network', () => {
  for (let high = 0; high <= 625; high++) {
    const layout = roadLayout(3342 - high, high, 48, 96, 4096)!;
    expect(layout.width).toBeLessThanOrEqual(4096);
    expect(layout.height).toBeLessThanOrEqual(4096);
    expect(layout.basePitch).toBe(54);
    if (high) expect(layout.nearPitch).toBe(102);
  }
});

it('fills lowered joints first and feathers the shoreline over the bed', () => {
  expect(waterCover(0, -0.011, 1)).toBe(1);
  expect(waterCover(0, 0.005, 1)).toBe(0);
  expect(waterCover(0, -0.0005, 1)).toBeCloseTo(0.5, 6);
  expect(waterCover(0.001, -0.01, 0)).toBe(0);
});

it('flattens pooled reflections across joints and drains the same stretch of sloped street', () => {
  // Move the test strip through a broad low point of the moisture field.
  const { land, moor, atlas, field } = scene(2);
  const flat = roadAtlas(land, moor, atlas, field, ground, rules)!;
  for (let i = 1; i < land.positions.length; i += 3)
    land.positions[i] += land.positions[i - 1] * 0.25;
  const sloped = roadAtlas(land, moor, atlas, field, ground, rules)!;
  let reflections = 0,
    flatRelief = 0,
    roughRelief = 0;
  const normalOffset = (n: Uint8Array, i: number) => Math.hypot(n[i] - 127.5, n[i + 1] - 127.5);
  for (let i = 0; i < flat.maps.orm.length; i += 4) {
    if (!flat.maps.orm[i + 3] || flat.maps.orm[i + 1] > 42) continue;
    reflections++;
    if (sloped.maps.orm[i + 1] < 50) throw Error('A steep tile retained a puddle');
    flatRelief += normalOffset(flat.maps.normal, i);
    roughRelief += normalOffset(sloped.maps.normal, i);
  }
  expect(reflections).toBeGreaterThan(15);
  expect(flatRelief).toBeLessThan(roughRelief * 0.25);
  expect(flat.maps.width * flat.maps.height).toEqual(108 * 108);
  expect(sloped.mesh.uvs).toEqual(flat.mesh.uvs);
});

it('filters narrow source charts across adjacent texel centres at the authored border', () => {
  const { land, moor, atlas, field } = scene();
  // At the lower edge of the strip, the source occlusion is preserved.
  // Stepping from black to white must take most of a 48px destination cell.
  atlas.orm[4] = 0;
  atlas.orm[8] = 255;
  const { mesh, maps } = roadAtlas(land, moor, atlas, field, ground, rules)!;
  const x = Math.round(mesh.uvs[8] * maps.width),
    z = Math.round(mesh.uvs[9] * maps.height);
  const sample = (j: number) => maps.orm[4 * (x + j + z * maps.width)];
  expect(sample(0)).toBeGreaterThan(110);
  expect(sample(0)).toBeLessThan(150);
  expect(sample(8)).toBeGreaterThan(sample(0) + 31);
  expect(sample(23)).toBeGreaterThan(245);
});

it('restores square detail on stretched mixed cells even when every land cell is a lane', () => {
  const { land, moor, field, atlas } = scene();
  // Five road tiles and no water, indoor floor or other residual surface.
  moor.set([6, 8, 255, 255, 0, 0], 6);
  moor.set([6, 255], 4 * 6);
  const uvs = land.uvs;
  uvs.set([0, 0, 1, 0, 1, 9 / 80, 0, 9 / 80], 0);
  uvs.set([0, 0, 1, 0, 1, 1, 0, 1], 8);
  const expand = (src: Uint8Array) =>
    Uint8Array.from({ length: 80 * 80 * 4 }, (_, i) => src[i % 4]);
  const source = {
    width: 80,
    height: 80,
    rgba: expand(atlas.rgba),
    normal: expand(atlas.normal),
    orm: expand(atlas.orm),
  };
  const settings = { ...rules, exclude: () => false, nearDensity: 96 };
  const r = roadAtlas(land, moor, source, field, ground, settings)!;
  expect(r.land.indices.length).toBe(0);
  expect(r.mesh.indices).toEqual(land.indices);
  expect(r.focused).toBe(2);
  const uv = r.mesh.uvs;
  expect((uv[4] - uv[0]) * r.maps.width).toBeCloseTo(96, 3);
  expect((uv[5] - uv[1]) * r.maps.height).toBeCloseTo(96, 3);
  const tight = roadAtlas(land, moor, source, field, ground, {
    ...settings,
    maxSide: 188,
    exclude: rules.exclude,
  })!;
  expect(tight.focused).toBe(1);
  expect(tight.mesh.positions).toEqual(land.positions.slice(0, 48));
});
