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
type Mesh = {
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
    | { x: number; z: number; angle: number; distance: number; outside: Footing['outside'] }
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
      distance: d,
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
    span: number;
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
      span: edge ? Math.min(1.57, 0.77 + edge.distance * 0.62) : 0.91 + 0.39 * hash(seed, 51),
      seed,
      outside: edge?.outside,
    });
  }
  return sites;
}

// All coordinates are in metres. The central ribbon is continuous and
// each blade has its own azimuth, inclination and petiole at a stem node.
export function trail(mesh: Mesh, ground: Ground, root: ReturnType<typeof rootSites>[number]) {
  const { positions, normals, indices, uvs, colours } = mesh;
  const { x, z, seed, angle, span } = root;
  const turn = hash(seed, 67) < 0.5 ? -1 : 1;
  for (let arm = 0; arm < 2; arm++) {
    const count = arm ? 4 : 6;
    const reach = arm ? span * 0.69 : span;
    const bearing = angle + (arm ? turn * (0.59 + hash(seed, 77) * 0.57) : -0.19 * turn);
    const phase = hash(seed, 70 + arm) * 6.28;
    let px = x,
      pz = z,
      previous = -1;
    for (let k = 0; k <= count; k++) {
      const t = k / count,
        id = k + arm * 27;
      let a = bearing + 0.49 * Math.sin(t * 6.72 + phase) + 0.27 * (hash(seed, id) - 0.5);
      // Keep a forking shoot on the exposed side. At an oblique
      // footing the side branch may otherwise turn into the masonry.
      if (k && root.outside) {
        const [u, v] = root.outside;
        const offset = (px - x) * u + (pz - z) * v;
        const step = Math.cos(a) * u + Math.sin(a) * v;
        if (offset + (step * reach) / count < 0.012) {
          const turn = Math.cos(a) * v - Math.sin(a) * u;
          a = Math.atan2(v, u) + (turn > 0 ? -1 : 1) * 1.38;
        }
      }
      const dx = Math.cos(a),
        dz = Math.sin(a);
      if (k) {
        px += (dx * reach) / count;
        pz += (dz * reach) / count;
      }
      const h = ground(px, pz);
      if (h === undefined || !Number.isFinite(h)) return false;
      const py = h + (k ? 0.024 + 0.048 * hash(id, seed) * (1 - t * 0.6) : 0.009);
      const at = positions.length / 3;
      const radius = 0.011 - 0.006 * t;
      for (const side of [-1, 1]) {
        positions.push(px - side * dz * radius, py, pz + side * dx * radius);
        normals.push(-0.6 * side * dz, 0.8, 0.6 * side * dx);
        colours.push(0.86, 0.65, 0.32, 1);
        uvs.push(0.25 + side * 0.012, 0.75 + 0.014 * (k % 2));
      }
      if (previous >= 0) indices.push(previous, previous + 1, at + 1, previous, at + 1, at);
      previous = at;
      const sign = k % 2 ? 1 : -1;
      const blades = (k === 1 || k === 3) && !arm ? 2 : 1;
      for (let b = 0; b < blades; b++) {
        const key = id + 100 * b;
        const theta =
          a + (k === count ? 0.13 : sign * (b ? -1 : 1) * (0.65 + 0.87 * hash(seed, key + 90)));
        const u = Math.cos(theta),
          v = Math.sin(theta);
        const size = (0.174 + 0.084 * hash(key + 30, seed)) * (1 - 0.41 * t * t) * (arm ? 0.87 : 1);
        const lift = size * (0.21 + 0.49 * hash(seed, key + 163));
        const tilt = 0.42 * (hash(key + 54, seed) - 0.5);
        const width = size * (0.38 + 0.117 * hash(key + 85, seed));
        const chart = hash(seed, key + 92) < 0.5 ? 0 : 1;
        const start = positions.length / 3;
        const pale = hash(seed, key + 71) * 0.24 + 0.13 * t;
        for (const j of [0, 1, 2, 3]) {
          const tip = j >= 2 ? 1 : 0,
            side = j === 1 || j === 2 ? 1 : -1;
          const qx = px + tip * u * size - side * width * v,
            qz = pz + tip * v * size + side * width * u;
          const base = ground(qx, qz);
          if (base === undefined || !Number.isFinite(base)) return false;
          const y = Math.max(
            base + 0.008,
            py + tip * lift + side * tilt * width * (tip ? 1 : 0.27)
          );
          positions.push(qx, y, qz);
          const slope = tip ? 0.14 : -lift / size;
          const nx = slope * u + (tilt - side * 0.29) * v,
            nz = slope * v - (tilt - side * 0.29) * u;
          const length = Math.hypot(nx, 1, nz);
          normals.push(nx / length, 1 / length, nz / length);
          const light = 0.73 + 0.2 * tip + pale * 0.3;
          colours.push(clamp(light * (0.71 + pale)), clamp(light), light * (0.8 + 0.12 * t), 1);
          uvs.push((chart + (side > 0 ? 0.99 : 0.01)) * 0.5, tip ? 0.51 : 0.985);
        }
        indices.push(start, start + 1, start + 2, start, start + 2, start + 3);
      }
    }
  }
  return true;
}
