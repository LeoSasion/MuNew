import { rootSites, trail, type Footing, type SproutMesh } from './runners';
import type { Renderer } from 'raysynapse';
import { bindPbr, type PbrMaps } from './image';
import { leafFaces } from './leaf';
import { ivyAtlas } from './ivyAtlas';
import { hash } from './material';
import type { Ground } from './vegetation';

type StripSource = { positions: Float32Array; indices: Uint32Array; uvs: Float32Array };
type Point = [number, number, number];
const interpolate = (a: Point, b: Point, t: number): Point => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
  a[2] + (b[2] - a[2]) * t,
];
const delta = (a: Point, b: Point): Point => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const normal = (a: Point, b: Point): Point => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const chart = [0, 1, 1, 1, 1, 0, 1, 0, 0, 0, 0, 1];
const joins = [
  [4, 6],
  [2, 7],
  [0, 16],
  [1, 14],
];

// A source runner consists of three connected quads in middle, tip,
// base order. Validate the whole batch, including the two common edges.
// Never infer a placement from the name or the size of a buffer alone.
export function ivyStrips(d: StripSource, floor: Ground, perPatch: number) {
  const { positions: p, indices, uvs } = d;
  if (
    !Number.isSafeInteger(perPatch) ||
    perPatch < 1 ||
    !p.length ||
    p.length % (54 * perPatch) ||
    indices.length * 3 !== p.length ||
    uvs.length !== indices.length * 2
  )
    return;
  const repeated = (a: number, b: number) =>
    p[a] === p[b] && p[a + 1] === p[b + 1] && p[a + 2] === p[b + 2];
  const strips: Point[][] = [];
  for (let i = 0; i < p.length; i += 54) {
    for (let k = 0; k < 18; k++) {
      const v = i / 3 + k;
      if (
        indices[v] !== v ||
        uvs[2 * v] !== chart[2 * (k % 6)] ||
        uvs[2 * v + 1] !== chart[2 * (k % 6) + 1]
      )
        return;
      if (!Number.isFinite(p[v * 3] + p[v * 3 + 1] + p[v * 3 + 2])) return;
    }
    for (let j = i; j < i + 54; j += 18)
      if (!repeated(j, j + 15) || !repeated(j + 6, j + 9)) return;
    for (const [a, b] of joins) if (!repeated(i + 3 * a, i + 3 * b)) return;
    const strip: Point[] = [];
    for (const v of [12, 13, 0, 1, 4, 2, 10, 8]) {
      const j = i + v * 3,
        a: Point = [p[j], p[j + 1], p[j + 2]];
      if (!Number.isFinite(floor(a[0], a[2]))) return;
      if (strip.length % 2) {
        const span = Math.hypot(...delta(a, strip[strip.length - 1]));
        if (span < 0.06 || span > 0.85) return;
      }
      if (strip.length >= 2) {
        const run = Math.hypot(...delta(a, strip[strip.length - 2]));
        if (run < 0.06 || run > 0.85) return;
      }
      strip.push(a);
    }
    strips.push(strip);
  }
  return strips;
}

// Classify a whole patch before bending any stems. Wall ivy keeps its
// world-space attachment, even when its lowest leaves touch the ground.
function support(patch: Point[][], ground: Ground) {
  let x0 = Infinity,
    z0 = Infinity,
    x1 = -Infinity,
    z1 = -Infinity,
    low = Infinity,
    high = -Infinity,
    top = -Infinity;
  for (const strip of patch)
    for (const [x, y, z] of strip) {
      const h = y - ground(x, z)!;
      low = Math.min(low, h);
      high = Math.max(high, h);
      x0 = Math.min(x0, x);
      x1 = Math.max(x1, x);
      z0 = Math.min(z0, z);
      z1 = Math.max(z1, z);
      top = Math.max(top, y);
    }
  if (high < -0.04) {
    // Prove burial against all grid corners, including the interior.
    for (let x = Math.floor(x0); x <= Math.ceil(x1); x++)
      for (let z = Math.floor(z0); z <= Math.ceil(z1); z++)
        if (!((ground(x, z) ?? -Infinity) > top + 0.04)) return 'wall';
    return 'buried';
  }
  return low >= -0.24 && low <= 0.04 && high <= 0.46 ? 'ground' : 'wall';
}

export function growIvy(
  strips: Point[][],
  ground: Ground,
  perPatch: number,
  edges: readonly Footing[] = [],
  group = 1
) {
  if (
    !Number.isSafeInteger(perPatch) ||
    perPatch < 1 ||
    !Number.isSafeInteger(group) ||
    group < 1 ||
    perPatch % group ||
    strips.length % perPatch ||
    strips.some((row) => row.length !== 8)
  )
    return;
  const positions: number[] = [],
    normals: number[] = [],
    indices: number[] = [],
    uvs: number[] = [],
    colours: number[] = [];
  const grass: SproutMesh = { positions: [], normals: [], indices: [], uvs: [], colours: [] };
  const mesh = { positions, normals, indices, uvs, colours, grass };
  const stats = { ground: 0, wall: 0, buried: 0 };
  for (let start = 0; start < strips.length; start += perPatch) {
    const patch = strips.slice(start, start + perPatch),
      kind = support(patch, ground);
    stats[kind]++;
    if (kind === 'buried') continue;
    if (kind === 'ground') {
      for (const root of rootSites(patch, group, edges))
        if (!trail(mesh, grass, ground, root)) return;
      continue;
    }
    // Allow the margins to overlap, but not two whole sprays in the
    // same space. Compare 3D centres so separate wall layers survive.
    const occupied: { center: Point; radius: number }[] = [];
    for (const row of patch) {
      // Two opposing sprays share a root. Each follows the outer portion
      // of the original runner. The seed is independent of batching order.
      const seed = Math.round(row[0][0] * 1000) ^ Math.imul(Math.round(row[0][2] * 1000), 73856093);
      const junction = 0.36 + 0.28 * hash(seed, 1);
      const left = interpolate(row[2], row[4], junction),
        right = interpolate(row[3], row[5], junction);
      for (const end of [0, 6]) {
        const flip = end === 0 ? 1 : 0;
        const tint = hash(seed, 11 + end),
          f = 0.035 + hash(seed, 3 + end) * 0.097;
        const tip = (i: number) => interpolate(row[end + i], row[(end === 0 ? 2 : 4) + i], f);
        const root = flip ? [right, left] : [left, right];
        const points = [...root, tip(1 - flip), tip(flip)];
        const atlas = Math.floor(2 * hash(seed, 17 + end));
        const [a, b, c, d] = points;
        const center = interpolate(interpolate(a, b, 0.5), interpolate(c, d, 0.5), 0.55);
        const radius = 0.39 * Math.hypot(...delta(a, b));
        if (
          occupied.some((q) => {
            const x = center[0] - q.center[0],
              y = center[1] - q.center[1],
              z = center[2] - q.center[2];
            return x * x + y * y + z * z < (radius + q.radius) ** 2;
          })
        )
          continue;
        occupied.push({ center, radius });
        const face = normal(delta(b, a), delta(c, a)),
          other = normal(delta(c, a), delta(d, a));
        const winding = face[1] + other[1] < 0 ? -1 : 1;
        const l = Math.hypot(...face),
          m = Math.hypot(...other);
        if (!(l > 1e-5 && m > 1e-5)) return;
        const k = positions.length / 3;
        for (let j = 0; j < 4; j++) {
          const point = points[j],
            u = j === 1 || j === 2 ? 1 : 0,
            v = j < 2 ? 1 : 0;
          positions.push(...point);
          uvs.push(((atlas & 1) + 0.01 + 0.98 * u) * 0.5, ((atlas >> 1) + 0.01 + 0.98 * v) * 0.5);
          const lift = (j < 2 ? 0.68 : 1) * (0.73 + 0.24 * hash(seed, 31 + end));
          colours.push(
            lift * (0.68 + 0.29 * tint),
            Math.min(1, lift * (1.08 - 0.08 * tint)),
            lift * (0.83 - 0.32 * tint),
            1
          );
          const n = interpolate(face, other, j === 1 ? 0 : j === 3 ? 1 : 0.5);
          const scale = winding / Math.max(1e-7, Math.hypot(...n));
          const x = n[0] * scale + 0.44 * (point[0] - (a[0] + b[0]) * 0.5),
            y = n[1] * scale + 0.35,
            z = n[2] * scale + 0.44 * (point[2] - (a[2] + b[2]) * 0.5);
          const length = Math.hypot(x, y, z);
          normals.push(x / length, y / length, z / length);
        }
        if (winding > 0) indices.push(k, k + 1, k + 2, k, k + 2, k + 3);
        else indices.push(k, k + 2, k + 1, k, k + 3, k + 2);
      }
    }
  }
  return { mesh, stats };
}

// Only the lower right quadrant is needed by the grass draw.
function grassMaps(maps: PbrMaps) {
  const n = maps.width / 2;
  const crop = (source: Uint8Array) => {
    const dest = new Uint8Array(n * n * 4);
    for (let j = 0; j < n; j++) {
      const start = 4 * ((n + j) * maps.width + n);
      dest.set(source.subarray(start, start + 4 * n), j * 4 * n);
    }
    return dest;
  };
  return {
    width: n,
    height: n,
    rgba: crop(maps.rgba),
    normal: crop(maps.normal),
    orm: crop(maps.orm),
  };
}

export async function plantIvy(
  r: Renderer,
  mesh: NonNullable<ReturnType<typeof growIvy>>['mesh'],
  name: string
) {
  if (!mesh.indices.length) return;
  const { grass } = mesh;
  const m = r.createMesh({
    ...leafFaces(mesh, 'ivy'),
    name,
    material: { doubleSided: false, roughness: 1, cutoff: 0.32 },
  });
  let fan: typeof m | undefined;
  try {
    const atlas = ivyAtlas();
    await bindPbr(m, atlas);
    if (grass.indices.length) {
      fan = r.createMesh({
        ...grass,
        name: name + ' / grass',
        material: { doubleSided: false, roughness: 1, cutoff: 0.27 },
      });
      await bindPbr(fan, grassMaps(atlas));
      r.spawn(fan, { pickable: false });
    }
    return r.spawn(m, { pickable: false });
  } catch (error) {
    fan?.unload();
    m.unload();
    throw error;
  }
}
