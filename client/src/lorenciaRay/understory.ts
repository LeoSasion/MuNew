import type { PbrMaps } from '../worldRay/image';
import type { Renderer } from 'raysynapse';
import { partitionGround, type GroundDraw } from '../worldRay/ground';
import { hash, variation, tileNormals } from '../worldRay/material';
import { spawnGroundDetail, type GroundDetail } from '../worldRay/detail';

// Map coordinates use positive rows. Fade out before the boundary of the
// reserved tiles, even with three texels of padding at the lowest density.
export const wellApron = {
  cell: (x: number, z: number) => x >= 141 && x < 153 && z >= 110 && z < 119,
  cover(x: number, z: number, noise: number) {
    const d = Math.hypot((x - 146.9) / 5.7, (z - 116.35) / 6.1);
    const inner = fade((1 - d + (noise - 0.5) * 0.14) * 3.1);
    const rim = Math.min(x - 141, 153 - x, z - 110, 119 - z);
    return inner * fade((rim - 0.2) * 1.5);
  },
};
const forest: GroundDetail = {
  soil: wellApron,
  layers: [0, 1],
  span: 12,
  tint: [119, 119, 103],
  detailName: 'Lorencia / forest floor',
  landName: 'Lorencia / terrain',
  road: {
    name: 'Lorencia / rain-worn lanes',
    setts: 2,
    slabs: 3,
    density: 48,
    nearDensity: 96,
    maxSide: 4096,
    // Leave the inn, timber threshold, sanctuary and their contact masks on the atlas.
    exclude: (x, z) => x >= 120 && x <= 129 && z >= 120 && z <= 137,
  },
  makeTexture: (span) => litter(1536, span),
};
const sat = (v: number) => Math.max(0, Math.min(1, v));
const byte = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
const fade = (v: number) => sat(v) ** 2 * (3 - 2 * sat(v));

// A single repeat of the forest floor, in metres. Fine relief is independent
// of the original terrain chart and its capture focus. Large-scale colour
// and contact shading are sampled from the actual ground on each vertex.
export function litter(n = 1536, span = forest.span) {
  const rgba = new Uint8Array(4 * n * n),
    orm = new Uint8Array(rgba.length),
    heights = new Float32Array(n * n);
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const k = j * n + i,
        b = k * 4,
        u = (i + 0.5) / n,
        v = (j + 0.5) / n;
      const broad = variation(u, v, 8, 10),
        water = variation(u + 0.013 * broad, v, 17, 23);
      const clump = variation(u, v, 61, 63),
        grit = variation(u, v, 317, 411);
      const sand = variation(u, v, 1083, 991) - 0.5;
      const broken = variation(u + 0.003 * grit, v + 0.003 * sand, 172, 154);
      const wet = fade((0.56 * water + 0.31 * broad + 0.13 * clump - 0.38) * 3.4);
      const pool = fade((0.75 * water + 0.25 * clump - 0.74) * 7.5) * wet;
      const moss = fade((0.52 * clump + 0.25 * grit + 0.23 * broken - 0.42) * 4.8) * (1 - pool);
      const pore = fade((0.34 - broken - 0.13 * sand) * 8);
      const f =
        (136 +
          43 * (clump - 0.5) +
          39 * (broken - 0.5) +
          37 * (grit - 0.5) +
          34 * sand -
          28 * pore) *
        (1 - 0.18 * wet);
      let red = f + 5 - 15 * moss,
        green = f + 14 * moss,
        blue = f - 7 - 26 * moss;
      let rough = 214 - 68 * wet - 97 * pool + 18 * sand + 20 * moss,
        ao = 245 - 63 * pore;
      let h =
        ((clump - 0.5) * 0.027 +
          (broken - 0.5) * 0.009 +
          (grit - 0.5) * 0.006 +
          0.0032 * sand -
          0.002 * pore) *
        (1 - 0.87 * pool);
      // One stone or fallen leaf per 25 cm pocket. Keep the whole shape inside
      // the cell, including its shadow. Modulo counts give a continuous repeat.
      const x = u * 48,
        z = v * 48,
        a = Math.floor(x),
        c = Math.floor(z);
      const seed = hash(a + 138, c + 70),
        choice = hash(c + 9, a + 27);
      if (seed < 0.07 + 0.59 * clump) {
        const theta = hash(a + 184, c) * 6.2831853,
          cs = Math.cos(theta),
          sn = Math.sin(theta);
        const dx = x - a - 0.39 - 0.22 * hash(c, a),
          dz = z - c - 0.39 - 0.22 * hash(a, c + 15);
        const t = (dx * cs + dz * sn) / (0.17 + 0.17 * hash(c + 17, a));
        const q = dz * cs - dx * sn;
        const isLeaf = choice < 0.44;
        const offset = q - (isLeaf ? 0.059 * t * t : 0);
        const dist = isLeaf
          ? Math.abs(t) ** 1.65 + Math.abs(offset) * 8.6
          : t * t + offset * offset * (23 + 45 * seed);
        const edge = dist + 0.21 * (grit - 0.5) + 0.18 * sand;
        const mask = fade((1.19 - edge) * 3.4);
        const shade = fade((1.75 - edge) * 2.1) * (1 - mask);
        const vein = isLeaf ? fade((0.037 - Math.abs(offset)) * 34) : 0;
        const tone =
          (isLeaf ? 105 : 135) + 55 * seed + 25 * sand + 26 * (1 - sat(edge)) + 32 * vein;
        const dark = (1 - mask) * (1 - 0.39 * shade);
        red = red * dark + mask * tone * (isLeaf ? 1.23 : 1);
        green = green * dark + mask * tone * (isLeaf ? 0.74 : 0.98);
        blue = blue * dark + mask * tone * (isLeaf ? 0.36 : 0.955);
        h +=
          mask *
          (isLeaf
            ? 0.0038 + 0.002 * vein + 0.013 * Math.abs(offset)
            : 0.004 + 0.008 * sat(1 - edge) + 0.002 * sand);
        rough += mask * ((isLeaf ? 140 : 166) - rough);
        ao -= 75 * shade;
      }
      heights[k] = h;
      rgba[b] = byte(red);
      rgba[b + 1] = byte(green);
      rgba[b + 2] = byte(blue);
      orm[b] = byte(ao);
      orm[b + 1] = byte(rough);
      orm[b + 2] = 0;
      rgba[b + 3] = orm[b + 3] = 255;
    }

  return { width: n, height: n, rgba, normal: tileNormals(heights, span), orm };
}

export function divideGround(d: GroundDraw, rgb: Uint8Array) {
  return partitionGround(d, rgb, forest);
}

export async function forestMaterial(r: Renderer, d: GroundDraw, maps: PbrMaps) {
  return spawnGroundDetail(r, d, maps.rgba, forest, maps);
}
