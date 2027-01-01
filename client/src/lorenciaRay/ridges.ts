import type { Renderer } from 'raysynapse';
import { hash, stoneNoise as noise } from './moor';
import { slope, variation } from './oak';
import { image } from './pipeline';

const edge = 1024;
const stride = edge + 1;
const depth = 60;
const sat = (v: number) => Math.max(0, Math.min(1, v));
const fold = (v: number) => 1 - Math.abs(2 * v - 1);
const mesh = () => ({
  positions: [] as number[],
  normals: [] as number[],
  indices: [] as number[],
  uvs: [] as number[],
  colours: [] as number[],
});

// The first row tucks under the outside edge of World1. The duplicate
// column has identical positions, colours and normals at the closing seam.
function rim(i: number) {
  const t = (i % edge) / 256,
    s = (t % 1) * 2 - 1;
  return t < 1 ? [s, -1] : t < 2 ? [1, s] : t < 3 ? [-s, 1] : [-1, -s];
}

// Piecewise planar noise for jointed rock. Interpolating each half cell
// separately preserves sharp breaks in slope along the fracture planes.
function fracture(s: number, t: number) {
  const i = Math.floor(s),
    j = Math.floor(t);
  const u = s - i,
    v = t - j;
  return (
    hash(i, j) * (1 - Math.max(u, v)) +
    hash(i + 1, j + 1) * Math.min(u, v) +
    (u > v ? hash(i + 1, j) * (u - v) : hash(i, j + 1) * (v - u))
  );
}

// A broad dominant divide is broken by passes and opposing escarpments.
// Measure position around the rim, not in Cartesian noise cells. This
// keeps the drainage channels continuous where two sides meet.
function relief(u: number, v: number, row: number, column: number) {
  const apron = noise(u * 6.1 + 3.3, v * 6.1 - 1.3);
  const radius = 128 + (row ? 0.36 + (row - 1) * (1.87 + 0.28 * apron) : 0);
  const x = radius * u,
    z = radius * v;
  if (row < 2) return [x, row ? 0.23 : -1.45, z];

  const basin = noise(3.5 * u - 1.6, 3.5 * v + 2.1);
  const cut = noise(x * 0.032, z * 0.032) - 0.5;
  const drift = (noise(u * 5.1, v * 5.1) - 0.5) * 15 + 5 * cut;
  const s = (column % edge) * ((2 * Math.PI) / edge);
  const spur = sat(1 - Math.abs(row - 8 - 4 * cut) / 10);
  const shelf = sat(1 - Math.abs(row - 25 - drift) / 18);
  const divide = sat(1 - Math.abs(row - 51 - drift * 0.72) / 24);
  const saddles = 0.5 - 0.5 * Math.cos(s * 8 + 3.8 * (basin - 0.78) + 0.7 * Math.sin(s * 19));
  const spine = 8 + 15 * saddles + 7 * basin + 2.9 * Math.sin(15 * s - 0.2);
  const flanks = Math.max(
    spur * (1.3 + 5.8 * apron),
    shelf * (4.8 + 11.7 * noise(9.2 * u + 1.7, 9.2 * v - 2.4)),
    divide * spine
  );

  // Oblique beds run across the faults. Short tributaries merge into
  // longer gullies below the shoulder instead of piercing the skyline.
  const a = 24 * u + 2.2 * cut + row * 0.083;
  const b = 24 * v - 1.4 * cut + row * 0.072;
  const buttress = fold(fracture(a, b)) - 0.5;
  const gully = sat(1 - 4.1 * Math.abs(fracture(a * 2.54 + 2.3, b * 2.54) - 0.37));
  const joint = fracture(4.7 * a + 0.13 * row, 4.7 * b - 0.31 * row);
  const bed = flanks + 0.12 * x - 0.22 * z + 1.8 * cut;
  const ledge = Math.floor(bed / 2.9) * 2.9 - bed + 1.45;
  const crag =
    (0.4 + 0.6 * sat((row - 8) / 14)) *
    (buttress * (2.3 + 3.7 * divide) -
      gully * (0.8 + 2.25 * divide) +
      (joint - 0.45) * (1 + 1.65 * divide) +
      0.48 * ledge);
  const rock = 0.23 + sat((row - 1) / 4) * (1.1 + row * 0.055 + flanks + crag);
  return [x, Math.max(0.26, rock), z];
}

export function ridges() {
  const hills = mesh();
  const { positions, normals, indices, uvs, colours } = hills;
  for (let j = 0; j <= depth; j++)
    for (let i = 0; i < stride; i++) {
      const [u, v] = rim(i);
      const [x, y, z] = relief(u, v, j, i);
      positions.push(128 + x, y, -128 + z);
      // Unwrap around the rim so the beds follow the slope on each side.
      // The last column meets the first after 48 complete tiles.
      uvs.push((i / edge) * 48, j / 16);
      if (!i || !j) continue;
      const d = j * stride + i,
        a = d - stride - 1,
        b = a + 1,
        c = d - 1;
      // Pick the shallower diagonal. This avoids a regular sawtooth at
      // the heads of gullies and keeps the same winding on all four sides.
      const rise = (m: number, n: number) => Math.abs(positions[m * 3 + 1] - positions[n * 3 + 1]);
      if (rise(a, d) < rise(b, c)) indices.push(a, b, d, a, d, c);
      else indices.push(a, b, c, c, b, d);
    }
  for (let j = 0; j <= depth; j++)
    for (let i = 0; i < stride; i++) {
      const k = j * stride + i;
      const a = i === 0 ? k + edge - 1 : k - 1;
      const b = i === edge ? k - edge + 1 : k + 1;
      const c = j ? k - stride : k,
        d = j === depth ? k : k + stride;
      const diff = (s: number, t: number, idx: number) =>
        positions[s * 3 + idx] - positions[t * 3 + idx];
      const ax = diff(b, a, 0),
        ay = diff(b, a, 1),
        az = diff(b, a, 2);
      const bx = diff(d, c, 0),
        by = diff(d, c, 1),
        bz = diff(d, c, 2);
      const x = ay * bz - az * by,
        y = az * bx - ax * bz,
        z = ax * by - ay * bx;
      const gain = 1 / Math.hypot(x, y, z);
      normals.push(x * gain, y * gain, z * gain);

      const px = positions[3 * k],
        h = positions[3 * k + 1],
        pz = positions[3 * k + 2];
      const chips = fracture(px * 0.37, pz * 0.29);
      const bedding = fold(fracture((h + 0.12 * px - 0.22 * pz) * 0.34, pz * 0.039));
      // Thin snowfields collect on sheltered ledges. Convex edges and
      // steep rock faces shed snow. Crevices get less diffuse skylight.
      const curvature = 0.24 * (diff(a, k, 1) + diff(b, k, 1) + diff(c, k, 1) + diff(d, k, 1));
      const hollow = sat(curvature);
      const up = y * gain;
      const shelter = 2.8 * hollow - 1.7 * sat(-curvature) + 1.8 * z * gain;
      const snowline = 22.8 + 4.2 * noise(px * 0.056, pz * 0.056) - shelter;
      const snow = sat((h - snowline + 4.4 * chips - 2 * bedding) / 2.6) * sat((up - 0.52) * 4);
      const granite = (0.035 + 0.115 * bedding + 0.103 * chips) * (1 - 0.78 * hollow);
      const stone = granite * sat(j / 26) + 0.018 + snow * 0.645;
      const haze = 0.084 * (j / depth) ** 2;
      colours.push(0.79 * stone + 0.74 * haze, 0.88 * stone + 0.89 * haze, stone + haze, 1);
    }
  return hills;
}

// Irregular low-poly spruce clusters break the line between the playable
// forest and the far cliffs. Every root is anchored to a foothill vertex.
export function treeline(hills: ReturnType<typeof ridges>) {
  const wood = mesh();
  const profile = [0.16, 1, 0.49, 0.9, 0.4, 0.68, 0.24, 0.45, 0.14, 0.27, 0.009];
  const { positions, normals, indices, uvs, colours } = wood;
  for (let row = 4; row <= 15; row++) {
    for (let i = 0; i < edge; i++) {
      const k = (row * stride + i) * 3;
      const x = hills.positions[k],
        z = hills.positions[k + 2];
      // Colonies follow gentle, sheltered slopes; gaps expose the scree.
      const soil = sat((hills.normals[k + 1] - 0.64) * 3.6);
      const grove = sat(
        (noise(x * 0.032, z * 0.032) + 0.49 * noise(x * 0.091, z * 0.091) - 0.62) * 2.3
      );
      if (hash(i, row) > 0.31 * soil * grove) continue;
      const height = 2.3 + 1.27 * grove + hash(row, i) * 2.89;
      const y = hills.positions[k + 1] - 0.19 * height;
      const angle = 6.28 * hash(k, 731);
      const w = height * (0.09 + hash(405, k) * 0.075);
      const lean = height * (hash(k, 44) - 0.5) * 0.14;
      // Two crossed, notched profiles stay visible at grazing angles.
      for (let f = 0; f < 2; f++) {
        const a = angle + f * Math.PI * 0.5;
        const dx = Math.cos(a),
          dz = Math.sin(a);
        const root = positions.length / 3;
        for (let l = 0; l < profile.length; l++) {
          const t = l / (profile.length - 1);
          const spread = profile[l];
          for (const sign of [-1, 1]) {
            const seed = hash(k + l * 3 + sign, f);
            const r = sign * w * spread * (0.73 + 0.42 * seed);
            positions.push(x + dx * r + t * lean, y + height * t, z + dz * r);
            normals.push(-dz * 0.96, 0.28, dx * 0.96);
            uvs.push(sign, t);
            const shade = 0.025 + (0.035 + seed * 0.042) * t;
            colours.push(shade * 0.59, shade, shade * 0.94, 1);
          }
          if (l) {
            const b = root + l * 2;
            indices.push(b - 2, b - 1, b, b - 1, b + 1, b);
          }
        }
      }
    }
  }
  return wood;
}

// One roughly 32 m square of dipping strata. A finer joint set cuts
// across the beds. All domain warps and phase shifts wrap at the tile.
export function strata() {
  const n = 256;
  const rgba = new Uint8Array(4 * n * n);
  const normal = new Uint8Array(rgba.length);
  const elevation = new Float32Array(n * n);
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      const u = x / n,
        v = y / n,
        i = y * n + x;
      const fault = variation(u, v, 7, 8);
      const rubble = variation(u, v, 42, 39);
      const j = u + 0.045 * fault + 0.006 * rubble;
      const k = v + 0.038 * variation(u, v, 10, 13) + 0.013 * rubble;
      const bed = 5 * j + 13 * k;
      const plane = bed - Math.floor(bed);
      const margin = sat(1 - 6 * Math.min(plane, 1 - plane));
      const joint = sat(1 - 8 * Math.abs(variation(j, k - j, 21, 5) - 0.5));
      const grain = variation(j, k, 84, 96);
      const recess = 0.75 * joint + margin * (0.3 + 0.8 * fault);
      const shade = Math.min(255, 201 + 33 * grain + 32 * rubble + 25 * plane - 83 * recess);
      rgba.set([shade, shade, shade, 255], 4 * i);
      elevation[i] = 0.28 * grain + 0.58 * rubble + 0.6 * plane - 0.54 * recess;
    }
  const sample = (x: number, y: number) => elevation[((y + n) % n) * n + ((x + n) % n)];
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++)
      slope(
        normal,
        (y * n + x) * 4,
        sample(x - 1, y) - sample(x + 1, y),
        sample(x, y + 1) - sample(x, y - 1)
      );
  return { n, rgba, normal };
}

export async function highlands(r: Renderer) {
  const hills = ridges();
  const massif = r.createMesh({
    ...hills,
    name: 'Lorencia / mountains beyond the marches',
    material: { roughness: 0.88, doubleSided: true, emissive: [0.003, 0.006, 0.008] },
  });
  const { n, rgba, normal } = strata();
  await massif.setTexture('surface', image(rgba, n, n));
  await massif.setTexture('surface', image(normal, n, n), 'normal');
  r.spawn(massif);
  r.spawn(
    r.createMesh({
      ...treeline(hills),
      name: 'Lorencia / foothill spruce',
      material: { roughness: 0.97, doubleSided: true },
    })
  );
}
