// Coordinates in metres, Y up. The border can be an open polyline.
// Clearance disks reserve the full crown, not just a root or a pivot.
type Point = readonly [x: number, z: number];
type Disk = readonly [x: number, z: number, radius: number];
export interface GardenBed {
  seed: number;
  level: number;
  bounds: readonly [minX: number, minZ: number, maxX: number, maxZ: number];
  edge: readonly Point[];
  closed: boolean;
  width: number;
  /** Union of planting pockets. Bare edges recede into the underlying ground. */
  pockets?: readonly (readonly [x: number, z: number, rx: number, rz: number])[];
  clearance?: readonly Disk[];
  contacts?: readonly Disk[];
}
type Habit = 'bush' | 'rosette' | 'tuft';
interface Plant {
  habit: Habit;
  variant: number;
  x: number;
  y: number;
  z: number;
  angle: number;
  scale: number;
  radius: number;
  warmth: number;
}
const clamp = (n: number) => Math.min(1, Math.max(0, n));
const smooth = (v: number) => {
  const t = clamp(v);
  return t * t * (3 - 2 * t);
};
function stream(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}
function distance(x: number, z: number, disks: readonly Disk[] = []) {
  let d = Infinity;
  for (const [u, v, r] of disks) d = Math.min(d, Math.hypot(x - u, z - v) - r);
  return d;
}

export function gardenBed(b: GardenBed) {
  const {
    level,
    bounds: [x0, z0, x1, z1],
    edge,
    closed,
    width,
    seed,
  } = b;
  const rand = stream(seed),
    plants: Plant[] = [];
  const spans = edge.slice(closed ? 0 : 1).map(([x, z], i) => {
    const [u, v] = edge[(closed ? i + edge.length - 1 : i) % edge.length],
      dx = x - u,
      dz = z - v;
    return { u, v, dx, dz, length2: dx * dx + dz * dz };
  });
  const wall = (x: number, z: number) => {
    let d = Infinity;
    for (const { u, v, dx, dz, length2 } of spans) {
      const t = clamp(((x - u) * dx + (z - v) * dz) / length2);
      d = Math.min(d, (x - u - t * dx) ** 2 + (z - v - t * dz) ** 2);
    }
    return Math.sqrt(d) - width * 0.475;
  };
  function inside(x: number, z: number) {
    let d = Math.min(x - x0, x1 - x, z - z0, z1 - z);
    if (b.pockets) {
      let reach = -Infinity;
      for (const [u, v, rx, rz] of b.pockets)
        reach = Math.max(reach, (1 - Math.hypot((x - u) / rx, (z - v) / rz)) * Math.min(rx, rz));
      d = Math.min(
        d,
        reach + 0.066 * Math.sin(7.7 * x - 3.2 * z) + 0.033 * Math.cos(18 * z + 6 * x)
      );
    }
    return d;
  }
  const drift = (x: number, z: number) =>
    Math.sin(x * 3.6 + z * 1.78 + seed) * Math.cos(2.94 * z - x) + 0.45 * Math.sin(7.8 * z + 4 * x);
  function rise(x: number, z: number) {
    const h =
      0.056 +
      0.016 * drift(x, z) +
      0.007 * Math.cos(19 * z + 7 * x) * Math.sin(12 * x - z) +
      0.004 * Math.sin(31 * x + 13 * z);
    const packed = 1 - 0.47 * smooth(1 - distance(x, z, b.contacts) / 0.24);
    return level - 0.026 + (0.026 + h * packed) * smooth(inside(x, z) / (closed ? 0.075 : 0.18));
  }
  const area = (x1 - x0) * (z1 - z0);
  function place(habit: Habit, x: number, z: number, scale: number) {
    const radius = { bush: 0.5, rosette: 0.27, tuft: 0.18 }[habit] * scale;
    if (
      inside(x, z) < Math.max(0.19, radius * 0.81) ||
      wall(x, z) < 0.04 + radius * 0.53 ||
      distance(x, z, b.clearance) < radius
    )
      return;
    if (
      plants.some(
        (p) =>
          (p.x - x) ** 2 + (p.z - z) ** 2 <
          ((radius + p.radius) * (habit === 'bush' ? 0.83 : 0.63)) ** 2
      )
    )
      return;
    const plant = {
      habit,
      x,
      y: rise(x, z) - 0.005,
      z,
      radius,
      scale,
      variant: Math.floor(rand() * 3),
      angle: rand() * 2 * Math.PI,
      warmth: rand(),
    };
    plants.push(plant);
    return plant;
  }
  // Local colonies leave channels of visible soil. Keep the near-stem region open.
  for (let i = 0; i < area * 3; i++) {
    const x = x0 + rand() * (x1 - x0),
      z = z0 + rand() * (z1 - z0);
    if (rand() > 0.54 + 0.27 * drift(x, z)) continue;
    place('bush', x, z, 0.58 + 0.65 * rand());
    if (plants.length >= area * 0.53) break;
  }
  const crowns = plants.slice();
  for (const p of crowns) {
    const start = rand() * Math.PI * 2;
    for (let i = 0; i < 8; i++) {
      const a = start + rand() * 3.7,
        d = p.radius * (0.66 + 0.83 * rand());
      place(
        i < 3 ? 'rosette' : 'tuft',
        p.x + Math.cos(a) * d,
        p.z + Math.sin(a) * d,
        0.48 + 0.65 * rand()
      );
    }
  }
  for (let i = 0; i < area * 16; i++) {
    const x = x0 + (x1 - x0) * rand(),
      z = z0 + (z1 - z0) * rand();
    if (rand() > 0.32 + drift(x, z) * 0.26) continue;
    place(rand() < 0.36 ? 'rosette' : 'tuft', x, z, 0.37 + 0.63 * rand());
  }
  const positions: number[] = [],
    normals: number[] = [],
    indices: number[] = [],
    uvs: number[] = [],
    colours: number[] = [];
  const nx = Math.ceil((x1 - x0) / 0.05),
    nz = Math.ceil((z1 - z0) / 0.05);
  for (let j = 0; j <= nz; j++)
    for (let i = 0; i <= nx; i++) {
      const x = x0 + ((x1 - x0) * i) / nx,
        z = z0 + ((z1 - z0) * j) / nz,
        k = positions.length / 3;
      const h = rise(x, z),
        dx = rise(x - 0.025, z) - rise(x + 0.025, z),
        dz = rise(x, z - 0.025) - rise(x, z + 0.025),
        inv = 1 / Math.hypot(dx, 0.05, dz);
      positions.push(x, h, z);
      normals.push(dx * inv, 0.05 * inv, dz * inv);
      uvs.push(
        (x - x0 + 0.053 * Math.sin(3 * z) + (seed % 7)) / 2.3,
        (z0 - z + 0.064 * Math.cos(x * 2.4)) / 2.3
      );
      const skirt = smooth(1 - wall(x, z) / 0.23),
        foot = smooth(1 - distance(x, z, b.contacts) / 0.2);
      let root = 0;
      for (const p of plants) {
        const sq = (p.x - x) ** 2 + (p.z - z) ** 2;
        root = Math.max(root, 1 - sq / (0.04 + p.radius * 0.58) ** 2);
      }
      const shade =
        (1 - 0.59 * skirt) * (1 - 0.65 * foot) * (1 - 0.45 * root) * (0.86 + 0.09 * drift(x, z));
      colours.push(shade * (1 - 0.18 * skirt), shade, shade * 0.92, 1);
      if (i && j) indices.push(k - nx - 2, k - 1, k, k - nx - 2, k, k - nx - 1);
    }
  return { plants, soil: { positions, normals, indices, uvs, colours } };
}
