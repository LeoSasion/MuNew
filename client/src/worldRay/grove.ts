import { dice } from './flora';
import { coverage, SIDE, STRIDE } from './ground';
import { clamp, ease, variation } from './material';
import { place, seedAt, type Ground, type Plant } from './vegetation';

type Mesh = { positions: Float32Array; indices: Uint32Array };
type Cover = {
  grass: number;
  soil: number;
  allowed: (x: number, y: number, z: number) => boolean;
  maxStep: number;
  seed: number;
};

function components(v: NonNullable<Plant['transform']['position']>) {
  return 'x' in v ? ([v.x, v.y, v.z] as const) : v;
}

// A cooler green understory stays legible beneath the canopy. Resolve this
// once on the complete planting plan, before any view-dependent culling.
// Use the strongest canopy only so overlapping trees never stack gains.
export function canopyFerns(plants: Plant[]) {
  const trees = [];
  for (const { species, transform } of plants) {
    if (species !== 'pine' && species !== 'oak') continue;
    const { position, scale = 1 } = transform;
    if (!position) continue;
    const [sx, height, sz] = typeof scale === 'number' ? [scale, scale, scale] : components(scale);
    const width = Math.max(sx, sz);
    if (width > 0 && height > 0) trees.push({ q: components(position), width, height });
  }
  for (const plant of plants) {
    if (plant.species !== 'fern') continue;
    const { position, tint } = plant.transform;
    if (!position || !tint) continue;
    const p = components(position);
    let cover = 0;
    for (const { q, width, height } of trees) {
      if (p[1] < q[1] - 1 || p[1] > q[1] + 3 * height) continue;
      const d = Math.hypot(p[0] - q[0], p[2] - q[2]) / width;
      cover = Math.max(cover, ease(clamp((5.2 - d) / 2.75)));
      if (cover === 1) break;
    }
    if (cover > 0) {
      const [r, g, b] = components(tint);
      // Diffuse transmission is missing under dense canopies on the
      // fallback path. Scale the whole frond, preserving the same lower
      // reflectance underneath. Leave native scattering and clearings alone.
      const colour = (shade: number): [number, number, number] => [
        r * (1 + 0.53 * cover + 1.16 * shade),
        g * (1 + 0.83 * cover + 2.01 * shade),
        b * (1 + 0.69 * cover + 1.51 * shade),
      ];
      plant.transform = { ...plant.transform, tint: colour(0) };
      plant.wrappedTint = colour(cover * cover);
    }
  }
}

// Stamp projected triangle bounds at quarter-metre resolution, never an
// entire batched mesh's extent. A single batch can span the whole world.
export function exclusionMask(obstacles: readonly Mesh[]) {
  const width = SIDE * 4;
  const occupied = new Uint8Array(width * width);
  const pixel = (x: number) => Math.max(0, Math.min(width - 1, Math.floor(x * 4)));
  for (const { positions: p, indices: idx } of obstacles) {
    for (let j = 0; j + 2 < idx.length; j += 3) {
      const a = idx[j] * 3,
        b = idx[j + 1] * 3,
        c = idx[j + 2] * 3;
      const left = pixel(Math.min(p[a], p[b], p[c])),
        right = pixel(Math.max(p[a], p[b], p[c]));
      const top = pixel(-Math.max(p[a + 2], p[b + 2], p[c + 2])),
        bottom = pixel(-Math.min(p[a + 2], p[b + 2], p[c + 2]));
      for (let y = top; y <= bottom; y++) occupied.fill(1, y * width + left, y * width + right + 1);
    }
  }
  return (x: number, z: number, r: number) => {
    const left = pixel(x - r),
      right = pixel(x + r);
    const end = pixel(-z + r);
    for (let i = pixel(-z - r); i <= end; i++)
      for (let j = left; j <= right; j++) if (occupied[i * width + j]) return true;
    return false;
  };
}

// The caller owns material IDs, protected areas and altitude bands. An
// accepted point must support a whole clump, including its outermost tips.
export function understory(
  plants: Plant[],
  ground: Ground,
  map: Uint8Array,
  obstacles: readonly Mesh[],
  profile: Cover
) {
  const blocked = exclusionMask(obstacles);
  function tuft(x: number, z: number, species: 'sedge' | 'fern', size: number, minGrass: number) {
    const y = ground(x, z);
    if (y === undefined) return;
    const extent = (species === 'fern' ? 1.09 : 0.88) * size;
    if (blocked(x, z, extent)) return;
    for (const dx of [-extent, 0, extent]) {
      for (const dz of [-extent, 0, extent]) {
        const s = x + dx,
          t = -z + dz,
          h = ground(s, -t);
        if (
          h === undefined ||
          !profile.allowed(s, h, -t) ||
          Math.abs(y - h) > Math.min(profile.maxStep, 0.119 * size)
        )
          return;
        const k = STRIDE * (Math.floor(t) * SIDE + Math.floor(s));
        const q = map[k + 1] === 255 ? 0 : coverage(map, k, s % 1, t % 1);
        const weight = (id: number) => (map[k] === id ? 1 - q : 0) + (map[k + 1] === id ? q : 0);
        const cover = weight(profile.grass);
        if (cover + weight(profile.soil) < 0.995 || cover < minGrass) return;
      }
    }
    place(plants, species, { x, y, z }, size);
  }

  // Feather mature plants in asymmetric patches rather than a ring.
  for (const tree of plants.slice()) {
    const [x, , z] = tree.transform.position as readonly number[];
    const low = tree.species === 'stump',
      scrub = tree.species === 'thorn' || tree.species === 'fern';
    if (!low && !scrub && tree.species !== 'pine' && tree.species !== 'oak') continue;
    const random = dice(seedAt(x, z) ^ profile.seed);
    const heading = random() * Math.PI * 2;
    const count = low ? 9 : scrub ? 2 + Math.floor(random() * 4) : 5 + Math.floor(random() * 5);
    for (let j = 0; j < count; j++) {
      const a = heading + j * 2.4 + random() * 0.76;
      const r = low
        ? 0.35 + random() * 0.49
        : scrub
          ? 0.35 + random() * 0.98
          : 0.54 + random() * 1.77;
      const s = x + r * Math.cos(a),
        t = z + r * Math.sin(a);
      if (scrub) {
        tuft(s, t, 'sedge', 0.38 + random() * 0.37, 0.69);
        continue;
      }
      tuft(
        s,
        t,
        !low && j % 2 ? 'fern' : 'sedge',
        low ? 0.27 + random() * 0.23 : 0.51 + random() * 0.42,
        low ? 0.16 : 0.46
      );
      if (!low && j % 3 === 0)
        tuft(s + 0.29 * Math.sin(a), t - 0.29 * Math.cos(a), 'sedge', 0.36 + random() * 0.19, 0.46);
      if (!low && j % 2) {
        const patch = dice(seedAt(s, t));
        for (const sign of [-1, 1]) {
          const run = sign * (0.27 + patch() * 0.32);
          tuft(s + run * Math.cos(a), t + run * Math.sin(a), 'sedge', 0.29 + patch() * 0.32, 0.46);
        }
      }
    }
  }
  // Soil moisture is correlated over several cells. Patches grow along
  // a long axis, with variable gaps where the grass is drier.
  for (let v = 0; v < SIDE; v += 5)
    for (let u = 0; u < SIDE; u += 5) {
      const random = dice(seedAt(u, v) ^ profile.seed);
      const moisture = variation(u / SIDE, v / SIDE, 17, 21);
      if (random() > 0.25 + moisture * 0.46) continue;
      const a = u + 5 * random(),
        b = v + 5 * random(),
        yaw = random() * Math.PI;
      const count = 2 + Math.floor(random() * 2 + 2 * moisture);
      for (let j = 0; j < count; j++) {
        const run = (random() - 0.5) * 2.1,
          across = random() - 0.5;
        const x = a + run * Math.cos(yaw) - across * Math.sin(yaw),
          z = -b + run * Math.sin(yaw) + across * Math.cos(yaw);
        tuft(x, z, 'sedge', 0.42 + moisture * 0.3 + 0.29 * random(), 0.92);
      }
    }
}
