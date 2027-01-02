import { LEAF_BACK } from './leaf';
import { clamp, hash } from './material';
import type { Ground } from './vegetation';

type Point = [number, number, number];
export type Footing = {
  x: number;
  z: number;
  dx: number;
  dz: number;
  // Horizontal outward unit normal. Absent for narrow vertical walls.
  outside?: readonly [number, number];
};
export type SproutMesh = {
  positions: number[];
  normals: number[];
  colours: number[];
  uvs: number[];
  indices: number[];
};

// Recover the lower edge of a sloped stone lip. The upper vertex tells
// which side is walkable even for a rotated border with reversed winding.
export function footings(p: Float32Array, indices: Uint32Array, ground: Ground) {
  const edges: Footing[] = [];
  for (let i = 0; i + 2 < indices.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      const a = indices[i + k] * 3,
        b = indices[i + ((k + 1) % 3)] * 3,
        c = indices[i + ((k + 2) % 3)] * 3;
      const x = p[a],
        z = p[a + 2],
        dx = p[b] - x,
        dz = p[b + 2] - z;
      const span = Math.hypot(dx, dz),
        step = p[c + 1] - p[a + 1];
      if (
        !(
          span >= 0.56 &&
          span <= 5 &&
          step > 0.09 &&
          step < 3 &&
          Math.abs(p[b + 1] - p[a + 1]) < 0.055 &&
          Math.abs((ground(x, z) ?? Infinity) - p[a + 1]) < 0.075 &&
          Math.abs((ground(x + dx, z + dz) ?? Infinity) - p[b + 1]) < 0.075
        )
      )
        continue;
      const side = ((p[c] - x) * dz - (p[c + 2] - z) * dx) / span;
      const sign = Math.sign(side);
      if (!Number.isFinite(side)) continue;
      edges.push({
        x,
        z,
        dx,
        dz,
        outside: Math.abs(side) > 0.035 ? [(-sign * dz) / span, (sign * dx) / span] : undefined,
      });
    }
  }
  return edges;
}

function nearest(x: number, z: number, edges: readonly Footing[]) {
  let best = 1.85;
  let picked:
    | { x: number; z: number; angle: number; along: number; outside: Footing['outside'] }
    | undefined;
  for (const e of edges) {
    const t = clamp(((x - e.x) * e.dx + (z - e.z) * e.dz) / (e.dx * e.dx + e.dz * e.dz));
    const u = e.x + t * e.dx,
      v = e.z + t * e.dz;
    const dx = x - u,
      dz = z - v,
      d = Math.hypot(dx, dz);
    if (!(d < best)) continue;
    const out = e.outside;
    if (out && dx * out[0] + dz * out[1] < -0.03) continue;
    const turn = out ? Math.max(0.09, 0.32 * d) : 0;
    picked = {
      x: u,
      z: v,
      angle: Math.atan2(dz + turn * (out?.[1] ?? 0), dx + turn * (out?.[0] ?? 0)),

      // Signed distance to the midpoint along the tangent, independent of edge winding.
      along: out
        ? ((-out[1] * e.dx + out[0] * e.dz > 0 ? 1 - t : t) - 0.5) * Math.hypot(e.dx, e.dz)
        : 0,

      outside: out,
    };
    best = d;
  }
  return picked;
}

// A rosette has several intersecting strips. Anchor their common growth
// at one footing. In the open use the outer end of an authored runner.
export function rootSites(patch: Point[][], group: number, edges: readonly Footing[]) {
  const sites: {
    x: number;
    z: number;
    angle: number;
    along: number;
    seed: number;
    outside: Footing['outside'];
  }[] = [];
  for (let i = 0; i < patch.length; i += group) {
    const row = patch[i];
    let cx = 0,
      cz = 0;
    for (let j = i; j < i + group; j++)
      for (const p of patch[j]) {
        cx += p[0] / (8 * group);
        cz += p[2] / (8 * group);
      }
    const edge = nearest(cx, cz, edges);
    const x = edge?.x ?? (row[0][0] + row[1][0]) / 2,
      z = edge?.z ?? (row[0][2] + row[1][2]) / 2;
    if (sites.some((s) => Math.hypot(x - s.x, z - s.z) < 0.21)) continue;
    const seed = Math.round(cx * 1000) ^ Math.imul(Math.round(cz * 1000), 73856093);
    sites.push({
      x,
      z,
      angle: edge?.angle ?? Math.atan2(cz - z, cx - x),
      along: edge?.along ?? 0,
      seed,
      outside: edge?.outside,
    });
  }
  return sites;
}

// One low, three-leaf sprig. The two upper atlas charts are reserved for walls.
export function trail(
  mesh: SproutMesh,
  fans: SproutMesh,
  ground: Ground,
  root: ReturnType<typeof rootSites>[number]
) {
  const { positions, normals, indices, uvs, colours } = mesh;
  const { x, z, seed, angle, outside } = root;
  const dir = outside ? Math.atan2(outside[1], outside[0]) : angle;
  const side = hash(seed, 38) < 0.5 ? -1 : 1;
  const span = 0.27 + 0.16 * hash(seed, 22);
  const a = dir + side * (0.62 + 0.4 * hash(seed, 24));
  const u = Math.cos(a),
    v = Math.sin(a);
  const lift = 0.031 + 0.021 * hash(seed, 12);
  const base = ground(x, z);
  if (base === undefined || !Number.isFinite(base)) return false;
  const start = positions.length / 3;
  for (let j = 0; j < 4; j++) {
    const edge = j === 1 || j === 2 ? 1 : -1,
      tip = j >= 2 ? 1 : 0;
    const px = x + tip * span * u - edge * 0.38 * span * v,
      pz = z + tip * span * v + edge * 0.38 * span * u;
    const h = ground(px, pz);
    if (h === undefined || !Number.isFinite(h)) return false;
    positions.push(px, h + 0.009 + lift * tip, pz);
    const nx = -u * 0.12 - edge * v * 0.28,
      nz = -v * 0.12 + edge * u * 0.28;
    const m = Math.hypot(nx, 1, nz);
    normals.push(nx / m, 1 / m, nz / m);
    const light = (0.86 + 0.14 * tip) * (0.91 + 0.09 * hash(seed, 56));
    colours.push(0.83 * light, light, 0.94 * light, 1);
    uvs.push(edge * side > 0 ? 0.495 : 0.005, tip ? 0.505 : 0.995);
  }
  indices.push(start, start + 1, start + 2, start, start + 2, start + 3);

  // Two loose groups run along the footing. Offset each fan separately,
  // keeping the crown above the ground even on a rising verge.
  const tangent = outside ? (root.along < -0.126 ? -1 : 1) : side;
  const dx = Math.cos(dir),
    dz = Math.sin(dir);
  const spacing = 0.154 + 0.107 * hash(seed, 61);
  for (let k = 0; k < 6; k++) {
    const second = k % 2;
    const at = Math.floor(k / 2);
    const shift = at === 0 ? 0 : at === 1 ? -0.048 : 0.089;
    const drift =
      tangent * ((second ? spacing : -0.022) + shift + 0.063 * (hash(seed, k + 201) - 0.5));
    const out = 0.023 + 0.054 * hash(seed, k + 83) + (at === 2 ? 0.079 : 0);
    const px = x + dx * out - dz * drift,
      pz = z + dz * out + dx * drift;
    const y = ground(px, pz);
    if (y === undefined || !Number.isFinite(y)) return false;
    const bearing =
      dir + side * ((second ? 0.65 : -0.56) + at * 1.32 + hash(seed, 125 + k) * 0.84 - 0.42);
    const scale = (0.87 + 0.37 * hash(seed, 31 + k)) * (at === 0 ? 1 : at === 1 ? 0.77 : 0.57);
    if (!tuft(fans, ground, px, y, pz, bearing, scale, hash(seed, 141 + k))) return false;
  }
  return true;
}

// A fan fits inside a triangle. Cull back faces and use a second winding
// with a sky-facing normal so shallow views never invert the sky lighting.
function tuft(
  mesh: SproutMesh,
  ground: Ground,
  x: number,
  y: number,
  z: number,
  a: number,
  scale: number,
  tone: number
) {
  const { positions, indices, normals, colours, uvs } = mesh;
  const u = Math.cos(a),
    v = Math.sin(a),
    lean = (0.023 + 0.11 * tone) * scale,
    reach = (0.22 + 0.068 * tone) * scale;
  const start = positions.length / 3;
  for (const edge of [0, 1, -1]) {
    const tip = Math.abs(edge);
    const px = x + tip * lean * u - edge * reach * v,
      pz = z + tip * lean * v + edge * reach * u;
    const h = ground(px, pz);
    if (h === undefined || !Number.isFinite(h)) return false;
    // Sink the transparent atlas gutter. Leave visible blades touching the
    // terrain even if a mip loses the bottom few texels of the stem.
    const py = tip
      ? Math.max(y + (0.239 + 0.038 * edge * (tone - 0.5)) * scale, h + 0.012)
      : y - 0.012 * scale;
    const light = (0.58 + 0.38 * tip) * (0.84 + 0.16 * tone);
    for (const face of [1, -1]) {
      const nx = -face * u * 0.34 - edge * v * 0.42,
        nz = -face * v * 0.34 + edge * u * 0.42;
      const d = Math.hypot(nx, 1, nz);
      normals.push(nx / d, 1 / d, nz / d);
      positions.push(px, py, pz);
      const shade = face === 1 ? light : light * LEAF_BACK;
      colours.push(shade * (0.76 + 0.22 * tone), shade, shade * (0.98 - 0.27 * tone), 1);
      uvs.push(0.5 + (tone > 0.5 ? -1 : 1) * edge * 0.492, tip ? 0.008 : 0.992);
    }
  }
  indices.push(start, start + 2, start + 4, start + 1, start + 5, start + 3);
  return true;
}
