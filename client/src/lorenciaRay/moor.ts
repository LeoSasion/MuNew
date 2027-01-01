import type { TerrainAtlas } from './terrain';

import { SIDE, STRIDE, coverage } from '../worldRay/ground';
import { hash } from '../worldRay/material';
export { coverage, packMoor } from '../worldRay/ground';
export { hash } from '../worldRay/material';

const clamp = (n: number) => Math.max(0, Math.min(1, n));
const byte = (n: number) => Math.min(255, Math.max(0, Math.round(n)));
const fade = (n: number) => n * n * (3 - 2 * n);
const smooth = (n: number) => fade(clamp(n));

export function stoneNoise(x: number, y: number) {
  const i = Math.floor(x),
    j = Math.floor(y),
    p = fade(x - i),
    q = fade(y - j);
  const a = (1 - p) * hash(i, j) + p * hash(i + 1, j);
  const b = (1 - p) * hash(i, j + 1) + p * hash(i + 1, j + 1);
  return a + (b - a) * q;
}

// Thorn leaves in sheltered pockets. A 32 cm cell holds at most one leaf.
// The rotation and taper keep the silhouette within its assigned cell.
function leaf(x: number, z: number, pocket: number) {
  const u = x * 3.125,
    v = z * 3.125;
  const a = Math.floor(u),
    b = Math.floor(v);
  const seed = hash(a, b);
  if (seed > pocket) return 0;
  const angle = hash(b, -a) * 6.283;
  const c = Math.cos(angle),
    s = Math.sin(angle);
  const dx = u - a - 0.26 - 0.48 * hash(b + 97, a);
  const dz = v - b - 0.26 - 0.48 * hash(a + 7, b);
  const t = 5.4 * (dx * c - dz * s);
  const width = 0.084 * (1 - t * t);
  return smooth((width - Math.abs(dx * s + dz * c - 0.024 * t * t)) * 42);
}

type Maps = { rgba: Uint8Array; orm: Uint8Array };

function weight(a: number, b: number, mix: number, slot: number) {
  return (a === slot ? 1 - mix : 0) + (b === slot ? mix : 0);
}

// Project the original map's material layers onto the common terrain chart.
// +Z here is the client's map row (negative RaySynapse Z). All height values
// are metres. Sharing the plaza's two scratch buffers keeps memory bounded.
export function moor(
  source: TerrainAtlas,
  { rgba, orm }: Maps,
  elevation: Float32Array,
  replacement: Uint8Array
) {
  const { width, height, worldX: xs, worldZ: zs, moor: map } = source;
  if (!map || !xs || !zs || !source.orm) return;
  for (let j = 0; j < height; j++) {
    const z = zs[j],
      iz = Math.floor(z),
      fz = z - iz;
    const dz = zs[Math.min(height - 1, j + 1)] - zs[Math.max(0, j - 1)];
    for (let i = 0; i < width; i++) {
      const x = xs[i],
        ix = Math.floor(x);
      const cell = STRIDE * (iz * SIDE + ix);
      const a = map[cell],
        b = map[cell + 1];
      if (a === 3 && (b === 3 || b > 8)) continue;
      const mix = b <= 8 && a !== b ? clamp(coverage(map, cell, x - ix, fz)) : 0;
      const grass = weight(a, b, mix, 0);
      const dirt = weight(a, b, mix, 1);
      const road = weight(a, b, mix, 2);
      const bronze = weight(a, b, mix, 4);
      const river = weight(a, b, mix, 5);
      const timber = weight(a, b, mix, 6);
      const rock = weight(a, b, mix, 7) + weight(a, b, mix, 8);
      const cover = grass + dirt + road + bronze + river + timber + rock;
      if (cover < 0.002) continue;

      const n = j * width + i,
        p = n * 4;
      const dx = xs[Math.min(width - 1, i + 1)] - xs[Math.max(0, i - 1)];
      // Drop only details smaller than the local sample spacing.
      const close = smooth((0.096 - Math.max(dx, dz)) * 16);
      const broad = stoneNoise(x * 0.21, z * 0.21);
      const rain = stoneNoise(1.31 * x + 8.5, 1.31 * z - 1.7);
      const clod = stoneNoise(x * 5.7, z * 5.7);
      const grit = close ? close * (stoneNoise(x * 27, z * 27) - 0.5) : 0;
      const r = source.rgba[p],
        g = source.rgba[p + 1],
        b0 = source.rgba[p + 2];
      const luma = r * 0.26 + g * 0.64 + b0 * 0.1;
      let red = 0,
        green = 0,
        blue = 0,
        ao = 0,
        rough = 0,
        h = 0,
        smoothNormal = 0;

      if (grass + dirt > 0) {
        const field = grass + dirt;
        const wet = smooth((0.46 * broad + 0.36 * rain + 0.18 * clod - 0.47) * 5);
        const pool = smooth((0.67 * rain + 0.21 * broad + 0.12 * clod - 0.72) * 10) * wet;
        // Cool, shaded moss in the wet hollows, dried straw on the ridges.
        const straw = smooth((broad + 0.28 * clod - 0.67) * 4);
        const leafMask = close && rain > 0.52 ? close * leaf(x, z, (rain - 0.52) * 1.05) : 0;
        const shale = smooth((clod + 0.16 * grit - 0.78) * 12);
        const value = 0.44 * luma + 29 + (rain - 0.5) * 25 + (clod - 0.5) * 24 + grit * 19;
        const moss = grass * (1 - 0.17 * wet);
        const soil = dirt * (1 - 0.22 * wet);
        const loam = 0.48 * luma + 42 + grit * 26 + (clod - 0.5) * 42 + (broad - 0.5) * 32;
        red += moss * (value + straw * 27 - 4) + soil * (loam + 12);
        green += moss * (value + straw * 9 + 9) + soil * (loam - 2);
        blue += moss * (value * 0.73 + wet * 7) + soil * (loam - 15);
        red += field * (leafMask * 80 + shale * 24);
        green += field * (leafMask * 36 + shale * 21);
        blue += field * (shale * 19 - leafMask * 5);
        const stone = 0.008 * shale + 0.003 * leafMask;
        h +=
          field *
          ((clod - 0.5) * 0.014 + (rain - 0.5) * 0.017 + grit * 0.003 + stone) *
          (1 - 0.89 * pool);
        ao += field * (0.87 + 0.11 * clod + 0.1 * shale);
        rough +=
          (0.93 * grass + 0.76 * dirt - field * (0.25 * wet + 0.04 * shale)) * (1 - 0.72 * pool);
        smoothNormal += field * (0.53 + 0.43 * pool);
      }

      if (road > 0) {
        // Chipped granite setts. Warp shared course boundaries before taking
        // the row, so both neighbours agree on the position of every joint.
        const u = x + 0.08 * (rain - 0.5) + 0.033 * (clod - 0.5) + 0.009 * grit;
        const v = z + 0.054 * (broad - 0.5) + 0.034 * (clod - 0.5) + 0.008 * grit;
        const row = Math.floor(v * 3.9);
        const s = u * (2.57 + 0.78 * hash(row, 37)) + hash(row, -47);
        const id = hash(Math.floor(s), row);
        const across = Math.abs(2 * (s - Math.floor(s)) - 1);
        const along = Math.abs(2 * (v * 3.9 - row) - 1);
        const edge = Math.max(across, along) + 0.12 * across * along;
        const set = smooth((0.998 - edge) * (5 + close * 6));
        const peak = 1 - 0.46 * (along * along + across * across);
        const rainFilm = smooth((0.47 * rain + 0.37 * broad + 0.16 * clod - 0.5) * 6);
        const sediment = (1 - set) * (1 - 0.27 * rainFilm);
        const stone =
          (0.19 * luma + 86 + 44 * (id - 0.5) + 21 * grit + 20 * (clod - 0.5) + peak * 12) *
          (1 - 0.44 * sediment - 0.18 * rainFilm);
        red += road * (stone + 3);
        green += road * (stone + sediment * 7);
        blue += road * (stone - 4 - sediment * 14);
        h +=
          road *
          ((set - 1) * 0.012 + set * (peak * 0.008 + id * 0.007) + 0.0026 * grit) *
          (1 - 0.56 * rainFilm);
        rough += road * (0.56 + 0.21 * sediment - 0.34 * rainFilm + 0.07 * grit);
        ao += road * (0.96 - 0.44 * sediment);
        smoothNormal += 0.84 * road;
      }

      if (river > 0) {
        // Interference between two swells and short wind ripples. A fixed
        // phase keeps glints anchored on stream rebuild and in photo mode.
        const drift = broad * 2.4 + rain * 0.62;
        const swell = Math.sin(x * 4.2 + z * 7.7 + drift);
        const cross = Math.sin(x * 8.3 - z * 5.3 + rain * 1.24 + swell * 0.57);
        const ripple = Math.sin(x * 12.7 + z * 21.8 + clod * 0.74 + cross * 1.16);
        const crest = smooth((swell + 0.48 * cross + 0.37 * ripple - 1.16) * 2.4);
        const foam =
          smooth((0.69 - river) * 2) * smooth((clod + 0.22 * ripple + 0.15 * grit - 0.52) * 5);
        const fleck = foam * 63 + crest * 14 + (rain - 0.5) * 6;
        red += river * (9 + r * 0.26 + fleck);
        green += river * (33 + g * 0.36 + fleck);
        blue += river * (37 + b0 * 0.4 + fleck);
        h += river * (swell * 0.012 + cross * 0.0061 + ripple * 0.0029 + grit * 0.00065);
        ao += river;
        rough += river * (0.123 + 0.06 * rain + 0.14 * foam + 0.028 * crest);
        smoothNormal += river * 0.95;
      }

      if (rock + bronze + timber > 0) {
        // Keep the game's embossed motifs and plank orientation. Split the
        // cliffs into darker mineral seams with olive growth in low pockets.
        const seam = smooth(
          (0.058 - Math.abs(rain + (clod - 0.5) * 0.18 + grit * 0.047 - 0.53)) * 27
        );
        const moss = smooth((broad + 0.31 * clod - 0.76) * 5);
        const wet = smooth((0.58 * rain + 0.42 * broad - 0.45) * 4);
        const slate =
          rock * (luma * 0.59 + 33 + (clod - 0.5) * 25 + 14 * grit - 24 * seam - 20 * wet);
        const detail = (1 - 0.16 * wet) * (timber + bronze);
        red += slate + detail * r * 0.99 + bronze * 13;
        green += slate + rock * moss * 9 + detail * g + bronze * 9;
        blue += slate + rock * (6 - 20 * moss) + detail * b0 * 1.11 + bronze * 5;
        h += rock * ((clod - 0.5) * 0.028 + (rain - 0.5) * 0.04 - seam * 0.014 + grit * 0.004);
        h += (timber + bronze) * ((luma - 86) * 0.000059 + grit * 0.0013);
        rough +=
          rock * (0.76 - 0.24 * wet) + timber * (0.68 - 0.24 * wet) + bronze * (0.54 - 0.27 * wet);
        ao += rock * (0.96 - 0.28 * seam) + (timber + bronze) * (0.72 + 0.28 * clamp(luma / 115));
        smoothNormal += 0.38 * rock + 0.19 * (timber + bronze);
      }
      // flagstone() already blended plaza coverage. Add only the change
      // relative to the source so the mixed strip isn't attenuated twice.
      rgba[p] = byte(rgba[p] - cover * r + red);
      rgba[p + 1] = byte(rgba[p + 1] - cover * g + green);
      rgba[p + 2] = byte(rgba[p + 2] - cover * b0 + blue);
      orm[p] = byte(orm[p] - cover * source.orm[p] + 255 * ao);
      orm[p + 1] = byte(orm[p + 1] - cover * source.orm[p + 1] + 255 * rough);
      elevation[n] += h;
      replacement[n] = byte(replacement[n] + 255 * smoothNormal);
    }
  }
}
