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
    doubleSided: true,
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

type BladeMesh = {
  positions: number[];
  normals: number[];
  colours: number[];
  uvs: number[];
  indices: number[];
};

// Software WebGPU has no scattering pass. With doubleSided the shader
// inverts the entire normal on a back face, making an overhead sky light
// a horizontal leaf from only one side. Give each side its own shading
// normal instead. The two windings need back-face culling, not an offset.
// Mutate only a fresh, unshared prototype. Each chart must be disjoint.
export function wrapLeafNormals(mesh: BladeMesh, woodU = Infinity) {
  const { positions: p, normals: n, colours: c, uvs: uv, indices } = mesh;
  const reverse = new Int32Array(p.length / 3).fill(-1);
  for (let i = 0; i < reverse.length; i++) {
    if (uv[2 * i] >= woodU) continue;
    const k = i * 3,
      j = i * 4,
      x = n[k],
      y = n[k + 1],
      z = n[k + 2];
    // Blend the local fold with the outside of the crown. The underside
    // is more diffuse, and slightly paler where it catches skylight.
    const spread = 0.18 / Math.max(0.075, Math.hypot(p[k], p[k + 2]));
    const side = (sign: number) => {
      const a = sign * x + p[k] * spread,
        b = 0.46 + 0.58 * Math.max(0, y * sign) + 0.15 * Math.abs(y),
        d = sign * z + p[k + 2] * spread;
      const s = 1 / Math.hypot(a, b, d);
      return [a * s, b * s, d * s] as const;
    };
    [n[k], n[k + 1], n[k + 2]] = side(1);
    reverse[i] = p.length / 3;
    p.push(p[k], p[k + 1], p[k + 2]);
    n.push(...side(-1));
    uv.push(uv[2 * i], uv[2 * i + 1]);
    c.push(
      Math.min(1, c[j] * 1.08),
      Math.min(1, c[j + 1] * 1.12),
      Math.min(1, c[j + 2] * 1.18),
      c[j + 3]
    );
  }
  const count = indices.length;
  for (let i = 0; i < count; i += 3) {
    const a = reverse[indices[i]],
      b = reverse[indices[i + 1]],
      c = reverse[indices[i + 2]];
    if (a >= 0 && b >= 0 && c >= 0) indices.push(a, c, b);
  }
}

// Fern charts run from the thick base at V=0 to the thin tip at V=1.
// Apply once to a wrapped prototype. Let both sides see some sky while
// preserving the horizontal fold and the darker overlapping stems.
export function softenFernBacklight(mesh: BladeMesh) {
  const { normals, colours, uvs } = mesh;
  const count = normals.length / 3;
  for (let i = 0; i < count; i++) {
    const v = uvs[i * 2 + 1];
    if (!v) continue;
    const k = i * 3,
      j = i * 4;
    const back = i >= count / 2;
    const thin = v * (2 - v);
    const wrap = thin * (back ? 1 : 0.72) * (1 - normals[k + 1]);
    const y = normals[k + 1] + 2.25 * wrap;
    const length = Math.hypot(normals[k], y, normals[k + 2]);
    normals[k] /= length;
    normals[k + 1] = y / length;
    normals[k + 2] /= length;

    // Compress the dark end of the vertex gradient. Leave the brightest
    // tips alone and favour green so warm lamps do not bleach the blade.
    colours[j] += 0.56 * wrap * (1 - colours[j]);
    colours[j + 1] += 0.94 * wrap * (1 - colours[j + 1]);
    colours[j + 2] += 0.64 * wrap * (1 - colours[j + 2]);
  }
}
