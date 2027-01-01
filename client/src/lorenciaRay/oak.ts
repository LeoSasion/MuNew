import type { Surface } from './material';
import type { TerrainAtlas } from './terrain';

import type { PbrMaps as Maps } from '../worldRay/image';
import { byte, clamp, ease, frac, rand, slope, variation } from '../worldRay/material';
export { slope, variation } from '../worldRay/material';
const edge = (x: number) => 0.5 - Math.abs(frac(x) - 0.5);
// Relief in metres. Growth rings and open pores run around knots. The
// recesses retain a matte finish, the raised faces take a rubbed sheen.
function cut(
  m: Maps,
  k: number,
  u: number,
  v: number,
  boards: number,
  wear: number,
  floor: boolean
) {
  const r = Math.floor(u * boards),
    cell = rand(r, 71),
    grain = variation(u, v, boards * 5, 7);
  const t = frac(u * boards),
    dx = t - 0.21 - 0.57 * rand(r, 81);
  const dy = (frac(v + rand(r, 38)) - 0.5) * 7.5;
  const knot = Math.exp(-29 * (dx * dx + dy * dy)) * clamp(2.25 * cell);
  const warp =
    u + (0.12 * (grain - 0.5) + 0.1 * variation(u, v, boards * 2, 3) + dx * knot * 0.97) / boards;
  const stripes = variation(warp, v, boards * 24, 9);
  const streak = variation(warp, v, boards * 83, 31);
  const pores = clamp((0.31 - streak) * 3.8);
  const noise = variation(u, v, 811, 827);
  const flecks = clamp((variation(u, v, boards * 4, 355) - 0.84) * 8);
  const rings = 0.5 + 0.5 * Math.sin((warp * boards * 9 + stripes * 0.61) * Math.PI * 2);
  const lip = edge(u * boards) + 0.008 * (noise - 0.5);
  const end = floor ? edge(v * 3 + cell) * 9 : 1;
  const gap = Math.min(lip, end);
  const joint = 1 - ease(clamp((gap - 0.003) / 0.033));
  const bevel = 1 - ease(clamp(gap / 0.075));
  const nail = floor ? clamp((0.045 - Math.hypot(end - 0.175, lip - 0.166)) * 80) : 0;
  const open = pores * (1 - wear * 0.44);
  const light =
    (0.32 +
      0.139 * cell +
      0.092 * grain +
      0.126 * (stripes - 0.5) +
      0.04 * (noise - 0.5) +
      0.067 * (rings - 0.5) -
      0.132 * open -
      0.188 * knot +
      0.036 * wear +
      0.054 * flecks) *
    (1 - 0.61 * joint + 0.085 * (bevel - joint));
  const { rgba, orm } = m;
  rgba[k] = byte(light - 0.106 * nail);
  rgba[k + 1] = byte(light * (0.657 + 0.12 * cell + 0.085 * wear) - 0.075 * nail);
  rgba[k + 2] = byte(light * (0.443 + 0.095 * cell + 0.125 * wear) - 0.04 * nail);
  rgba[k + 3] = 255;
  orm[k] = byte(1 - 0.56 * joint - 0.084 * open);
  orm[k + 1] = byte(
    0.47 + 0.088 * grain + 0.107 * open + 0.202 * joint - 0.193 * wear + 0.05 * (noise - 0.5)
  );
  orm[k + 2] = byte(0.74 * nail);
  orm[k + 3] = 255;
  return (
    -0.0034 * bevel -
    0.0013 * joint +
    0.0008 * cell +
    0.00038 * grain +
    0.00046 * stripes +
    0.00035 * rings +
    0.00014 * noise -
    0.00063 * open -
    0.00034 * knot -
    0.00088 * nail
  );
}
export function oak(s: Surface): Maps | undefined {
  const desk = s.name === 'desk_big';
  if (
    (!desk && s.name !== 'bookshelf') ||
    s.character ||
    s.emissive ||
    s.blended ||
    s.cutout ||
    s.cutoff > 0 ||
    s.alpha !== 1 ||
    s.width !== 128 ||
    s.height !== 128
  )
    return;
  const width = desk ? 1024 : 512,
    height = width,
    size = width * height;
  const m = {
    width,
    height,
    rgba: new Uint8Array(4 * size),
    normal: new Uint8Array(4 * size),
    orm: new Uint8Array(4 * size),
  };
  const h = new Float32Array(size);
  for (let j = 0; j < height; j++)
    for (let i = 0; i < width; i++) {
      const u = (i + 0.5) / width,
        v = (j + 0.5) / height;
      const wear = (desk ? 0.49 : 0.14) + 0.42 * variation(u, v, 9, 12);
      h[j * width + i] = cut(m, 4 * (j * width + i), u, v, desk ? 8 : 5, wear, false);
    }
  for (let j = 0; j < height; j++)
    for (let i = 0; i < width; i++) {
      const a = j * width + i;
      const dx = h[j * width + ((i + width - 1) % width)] - h[j * width + ((i + 1) % width)];
      const dy = h[((j + height - 1) % height) * width + i] - h[((j + 1) % height) * width + i];
      slope(m.normal, 4 * a, (dx * width) / 3.45, (dy * height) / 5.4);
    }
  return m;
}

// Only replace the part of the existing ground atlas inside the pub's
// sill. A strip polished by footsteps leads to the bar from the street.
export function floorboards(m: Maps, atlas: TerrainAtlas) {
  const { worldX: x, worldZ: z } = atlas;
  if (!x || !z) return;
  const a = x.findIndex((t) => t >= 121),
    b = x.findLastIndex((t) => t <= 129);
  const c = z.findIndex((t) => t >= 121),
    d = z.findLastIndex((t) => t <= 137);
  if (a < 0 || c < 0 || b < a || d < c) return;
  const span = b - a + 3,
    h = new Float32Array(span * (d - c + 3));
  for (let j = c; j <= d; j++)
    for (let i = a; i <= b; i++) {
      const u = (z[j] - 121) / 16,
        v = (x[i] - 121) / 8;
      const path = Math.exp(-0.37 * (z[j] - 132.33) ** 2) * clamp((x[i] - 123) / 4);
      const buff = variation(u, v, 23, 7);
      const wear = clamp(0.8 * path + 0.63 * buff);
      h[(j - c + 1) * span + (i - a + 1)] = cut(m, 4 * (j * m.width + i), u, v, 57, wear, true);
    }
  for (let j = c; j <= d; j++)
    for (let i = a; i <= b; i++) {
      const k = 4 * (j * m.width + i),
        p = (j - c + 1) * span + (i - a + 1);
      const dx = i === a || i === b ? 0 : (h[p - 1] - h[p + 1]) / (x[i + 1] - x[i - 1]);
      const dy = j === c || j === d ? 0 : (h[p - span] - h[p + span]) / (z[j + 1] - z[j - 1]);
      slope(m.normal, k, dx, dy);
    }
}
