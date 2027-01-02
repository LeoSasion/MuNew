import type { MeshInput } from 'raysynapse';
import type { Species } from './flora';

export function canScatterLeaves(
  reserved: boolean,
  programs?: { refused: number; missing: number } | null
) {
  return reserved && programs?.refused === 0 && programs.missing === 0;
}

// Use the renderer's thin-surface lobe, not refraction or emission. A
// cutout still casts a shadow, and there is no backlight without a lamp
// or a sun. Optical distances are in metres, longest in green.
export function foliageMaterial(
  species: Species,
  scatter: boolean
): NonNullable<MeshInput['material']> {
  const pine = species === 'pine',
    grass = species === 'sedge';
  const base = {
    roughness:
      species === 'stump' ? 0.84 : pine ? 0.51 : grass ? 0.56 : species === 'fern' ? 0.69 : 0.59,
    cutoff: pine ? 0.29 : 0.32,
    doubleSided: species === 'stump' || species === 'oak',
  };
  if (!scatter || species === 'stump' || species === 'oak') return base;
  return {
    ...base,
    lobes: {
      scatter: pine ? 0.47 : grass ? 0.66 : species === 'fern' ? 0.52 : 0.72,
      thickness: pine ? 0.00118 : grass ? 0.00058 : 0.00076,
      scatterDistance: pine ? [0.0004, 0.00064, 0.00025] : [0.00029, 0.00046, 0.00017],
      specular: pine ? 0.78 : 0.56,
    },
  };
}

// RaySynapse's linear scatter map stores scattering fraction in R and
// thickness in G. The root and central stem transmit less light than the
// blade. Sample alpha on both axes so a narrow leaflet stays thin even
// when it lies beside another. The left sedge chart holds single blades.
export function leafThickness(species: Species, rgba: Uint8Array, n: number) {
  const map = new Uint8Array(rgba.length);
  const has = (x: number, y: number) =>
    x >= 0 && y >= 0 && x < n && y < n && rgba[4 * (x + n * y) + 3] > 0 ? 1 : 0;
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      if (!has(x, y)) continue;
      const u = (x + 0.5) / n,
        v = (y + 0.5) / n,
        i = (x + n * y) * 4;
      const blade = species === 'sedge' && u < 0.25;
      const rib =
        species === 'sedge'
          ? blade
            ? Math.exp(-Math.abs(u - 0.11) * 130)
            : 0
          : Math.exp(-Math.abs(u - 0.5) * 57);
      const coverage = (has(x - 2, y) + has(x + 2, y) + has(x, y - 2) + has(x, y + 2)) * 0.25;
      const tissue = 0.48 * rib + 0.25 * coverage + 0.27 * (1 - v);
      map[i] = Math.round(254 - 167 * tissue);
      map[i + 1] = Math.round(46 + 209 * tissue);
      map[i + 3] = 255;
    }
  return map;
}

// One reflectance rule for every living leaf. Colours here are linear;
// this is a ratio of pigments, not a clamp on the final, lit pixels.
export const LEAF_BACK = 0.8;

type BladeMesh = {
  positions: ArrayLike<number>;
  normals: ArrayLike<number>;
  colours: ArrayLike<number>;
  uvs: ArrayLike<number>;
  indices: ArrayLike<number>;
};

type LeafKind =
  Exclude<Species, 'oak' | 'stump'> | 'rosette' | 'bush' | 'tuft' | 'ivy' | 'field' | 'canopy';

// A double-sided material flips the entire normal, including its sky term.
// Keep the same UVs and coverage but give each winding its own normal and
// albedo. Each prototype is built once, including on the scattering path.
// Wood uses a disjoint chart. World-space batches have no local crown axis.
export function leafFaces(mesh: BladeMesh, kind: LeafKind, woodU = Infinity) {
  const { positions: p, normals: n, colours: c, uvs: uv, indices: src } = mesh;
  const count = p.length / 3;
  const mixed = Number.isFinite(woodU);
  const reverse = mixed ? new Int32Array(count).fill(-1) : undefined;
  let size = count;
  if (reverse) {
    for (let i = 0; i < count; i++) if (uv[i * 2] < woodU) reverse[i] = size++;
  } else size *= 2;
  const positions = new Float32Array(3 * size),
    normals = new Float32Array(3 * size),
    colours = new Float32Array(4 * size),
    uvs = new Float32Array(2 * size),
    indices = new Uint32Array(2 * src.length);
  positions.set(p);
  normals.set(n);
  colours.set(c);
  uvs.set(uv);
  indices.set(src);
  const local = kind !== 'ivy' && kind !== 'field' && kind !== 'canopy';
  const rosette = kind === 'rosette';
  // Low moonlight and lanterns graze upright leaves. Bend a thin blade
  // toward the sky while keeping the fold and its changing azimuth.
  // Retain more of the original slope in the larger, woody crowns.
  const lift = kind === 'pine' || kind === 'canopy' ? 1.12 : kind === 'thorn' ? 1.49 : 1.94;
  for (let i = 0; i < count; i++) {
    const back = reverse ? reverse[i] : count + i;
    if (back < 0) continue;
    const k = i * 3,
      j = back * 3;
    const x = n[k],
      y = n[k + 1],
      z = n[k + 2];
    const spread = local ? 0.13 / Math.max(0.075, Math.hypot(p[k], p[k + 2])) : 0;
    const dx = local ? p[k] * spread : 0,
      dz = local ? p[k + 2] * spread : 0;
    const v = uv[2 * i + 1];
    const thin = kind === 'fern' || rosette ? v * (2 - v) : 1;
    const sky = 0.51 + (lift - 0.51) * thin;
    // A rosette has a sheltered cup and exposed, upright tips. Keep
    // more of the front's varying slope to reveal folds under lamps.
    const top = (rosette ? 1.01 + 0.57 * v : sky) + 0.74 * Math.max(0, y);
    const under = (rosette ? 1.41 + 1.82 * thin : sky * 1.21) + 0.44 * Math.max(0, -y);
    const a = 1 / Math.hypot(x + dx, top, z + dz);
    const b = 1 / Math.hypot(dx - x, under, dz - z);
    normals[k] = (x + dx) * a;
    normals[k + 1] = top * a;
    normals[k + 2] = (z + dz) * a;
    normals[j] = (dx - x) * b;
    normals[j + 1] = under * b;
    normals[j + 2] = (dz - z) * b;
    for (let t = 0; t < 3; t++) {
      positions[j + t] = p[k + t];
      const at = 4 * i + t;
      // Preserve the green pinnae gradient on both sides of a fern.
      if (kind === 'fern') {
        const weight = (t === 1 ? 0.39 : 0.25) * thin * (1 - Math.abs(y));
        colours[at] += weight * (1 - c[at]);
      }
      colours[4 * back + t] = colours[at] * LEAF_BACK;
    }
    colours[4 * back + 3] = c[4 * i + 3];
    uvs[2 * back] = uv[2 * i];
    uvs[2 * back + 1] = v;
  }
  let end = src.length;
  for (let i = 0; i < src.length; i += 3) {
    const a = reverse ? reverse[src[i]] : count + src[i];
    const b = reverse ? reverse[src[i + 1]] : count + src[i + 1];
    const c = reverse ? reverse[src[i + 2]] : count + src[i + 2];
    if (a < 0 || b < 0 || c < 0) continue;
    indices[end++] = a;
    indices[end++] = c;
    indices[end++] = b;
  }
  return { positions, normals, uvs, colours, indices: indices.subarray(0, end) };
}
