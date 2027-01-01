// Ground contact for stationary scenery. The coarse world map receives only
// recognised footings, never skinned parts, NPCs, shadows, or particles.
import type { Renderer } from 'raysynapse';
import { Joinery, type Point } from './joinery';
import { mount } from './finishes';
import { forestFloor } from './wilds';
import { hash, coverage } from './moor';
import type { Shot } from './capture';
import type { TerrainAtlas } from './terrain';

const pitch = 6,
  side = 256 * pitch;
export const stock = [
  [129.91, -128.58, 1.65, 0.78, 0.054],
  [129.95, -127.71, 1.65, 0.68, -0.13],
  [129.93, -128.57, 2.43, 0.525, -0.11],
  [129.93, -126.85, 1.65, 0.59, 0.09],
  [130.03, -134.34, 1.65, 0.67, -0.17],
  [130.6, -134.87, 1.65, 0.4, 0.14],
  [139.5, -143.54, 1.65, 0.72, 0.19],
  [138.78, -143.58, 1.65, 0.61, -0.08],
  [139.49, -143.57, 2.37, 0.39, -0.12],
  [144.84, -118.34, 1.65, 0.68, -0.2],
  [145.43, -118.88, 1.65, 0.514, -0.083],
] as const;

function cargo(g: Joinery, x: number, z: number, y: number, size: number, a: number) {
  const p = (u: number, v: number, w: number): Point => [
    x + size * (Math.cos(a) * u - Math.sin(a) * w),
    y + v * size,
    z + size * (Math.sin(a) * u + Math.cos(a) * w),
  ];
  const plank = (l: Point, r: Point, w: number, d: number) =>
    g.beam('walnut', l, r, w * size, d * size);
  for (let i = 0; i < 6; i++) {
    const t = (i - 2.5) / 6;
    plank(p(-0.443, 0.92, t), p(0.443, 0.92, t), 0.158, 0.075);
    for (const sign of [-1, 1]) {
      plank(p(-0.468, 0.5 + t, sign * 0.449), p(0.468, 0.5 + t, sign * 0.449), 0.073, 0.158);
      plank(p(sign * 0.449, 0.5 + t, -0.439), p(sign * 0.449, 0.5 + t, 0.439), 0.073, 0.158);
    }
  }
  for (const s of [-1, 1]) {
    for (const t of [-1, 1]) {
      const h = t < 0 ? 0.055 : 0.945;
      plank(p(s * 0.445, 0, t * 0.445), p(s * 0.445, 1, t * 0.445), 0.124, 0.124);
      g.beam('iron', p(s * 0.465, h, -0.51), p(s * 0.465, h, 0.51), 0.108 * size, 0.098 * size);
      g.beam('iron', p(-0.51, h, s * 0.465), p(0.51, h, s * 0.465), 0.11 * size, 0.097 * size);
      for (const v of [0.052, 0.945]) {
        g.tube(
          'brass',
          p(s * 0.5, v, t * 0.447),
          p(s * 0.528, v, t * 0.447),
          0.024 * size,
          0.018 * size,
          7,
          false
        );
      }
    }
    g.beam('oak', p(s * 0.489, 0.11, -0.39), p(s * 0.489, 0.89, 0.39), 0.055 * size, 0.138 * size);
    g.beam('oak', p(-0.39, 0.11, s * 0.49), p(0.39, 0.89, s * 0.49), 0.055 * size, 0.138 * size);
  }
}

export function trackside(draws: Shot['draws']) {
  const ground = draws.find((d) => d.paving);
  const g = new Joinery();
  if (!ground) return g;
  const yAt = forestFloor(ground.positions);
  for (const [x, z, y, size, a] of stock) {
    if (Math.abs((yAt(x, z) ?? 0) - 1.65) < 0.045) cargo(g, x, z, y, size, a);
  }
  const map = ground.paving?.moor;
  if (!map) return g;
  // Windrows along paths. Lift the midrib and turn up the leaf tips; no flat
  // alpha cards or large random clumps in the playable lanes.
  for (let j = 0; j < 256 * 256; j++) {
    const x0 = j % 256,
      z0 = Math.floor(j / 256),
      k = j * 6;
    if (
      (x0 > 119 && x0 < 130 && z0 >= 120 && z0 < 138) ||
      ((z0 < 107 || z0 >= 150) && x0 >= 131 && x0 < 137) ||
      ((x0 < 113 || x0 >= 155) && z0 >= 125 && z0 < 131)
    )
      continue;
    const surface = map[coverage(map, k, 0.5, 0.5) > 0.5 ? k + 1 : k];
    if (surface !== 2 && surface !== 3 && surface !== 1) continue;
    if (hash(j, 32) > (surface === 3 ? 0.146 : 0.022)) continue;
    const t = hash(j, 24),
      x = x0 + 0.15 + 0.7 * hash(j, 91),
      z = -z0 - 0.15 - 0.7 * hash(j, 44);
    const count = 2 + Math.floor(10 * t);
    for (let a = 0; a < count; a++) {
      const id = 31 * j + a,
        theta = hash(id, 21) * 6.28,
        c = Math.cos(theta),
        s = Math.sin(theta);
      const xx = x + 0.75 * (hash(id, 63) - 0.5),
        zz = z + 0.48 * (hash(id, 76) - 0.5);
      const y = yAt(xx, zz);
      if (y == null || y < 0.7) continue;
      const l = 0.074 + 0.124 * hash(id, 17);
      const p = (u: number, w: number, h: number): Point => [
        xx + l * (c * u - s * w),
        y + 0.006 + l * h,
        zz + l * (s * u + c * w),
      ];
      const m = hash(id, 37) < 0.36 ? 'oak' : hash(id, 86) < 0.36 ? 'leather' : 'ebony';
      for (const k of [1, -1]) {
        g.quad(
          m,
          p(-0.5, 0, 0.093),
          p(-0.16, 0.201 * k, 0.008),
          p(0.19, 0.14 * k, 0.015),
          p(0.018, 0, 0.083)
        );
        g.tri(m, p(0.018, 0, 0.083), p(0.19, 0.14 * k, 0.015), p(0.5, 0, 0.141));
      }
    }
  }
  return g;
}

export async function dressRoads(r: Renderer, shot: Shot) {
  await mount(r, trackside(shot.draws), new Joinery(), 'Lorencia wayside');
}

export function contacts(
  draws: Shot['draws'],
  chart: TerrainAtlas,
  output: { rgba: Uint8Array; orm: Uint8Array }
) {
  const { worldX: xs, worldZ: zs, width } = chart;
  if (!xs || !zs) return;
  const dim = new Uint8Array(side * side);
  function stamp(x: number, z: number, rad: number) {
    const a = x * pitch,
      b = -z * pitch,
      w = rad * pitch;
    for (let i = Math.max(0, Math.floor(b - w)); i <= Math.min(side - 1, b + w); i++)
      for (let j = Math.max(0, Math.floor(a - w)); j <= Math.min(side - 1, a + w); j++) {
        const d = Math.max(0, 1 - ((a - j - 0.5) ** 2 + (b - i - 0.5) ** 2) / (w * w));
        dim[i * side + j] = Math.max(dim[i * side + j], Math.round(255 * d * d));
      }
  }
  for (const [x, z, , size] of stock) stamp(x, z, size * 1.37);
  for (const d of draws) {
    if (
      d.surface?.character ||
      !/^(joint|tile_wood02|tile_ston04|tree_03|drum|horse_drawn_01|c_wall04|grave_0[12]|tombstone(_big)?|well|stone_statue02|steel_barred_a)$/.test(
        d.name
      )
    )
      continue;
    const p = d.positions;
    for (let i = 0; i < p.length; i += 3) {
      if (p[i + 1] < 1.43 || p[i + 1] > 2.08) continue;
      stamp(p[i], p[i + 2], 0.61);
    }
  }
  for (let j = 0; j < zs.length; j++) {
    const z = zs[j],
      q = z * pitch - 0.5,
      v = Math.floor(q),
      f = q - v;
    if (v < 0 || v >= side - 1) continue;
    for (let i = 0; i < xs.length; i++) {
      const x = xs[i];
      if (x >= 120.65 && x < 129.4 && z > 120.65 && z < 137.3) continue;
      const p = x * pitch - 0.5,
        u = Math.floor(p);
      if (u < 0 || u >= side - 1) continue;
      const k = v * side + u;
      const a = (1 - f) * dim[k] + f * dim[k + side],
        b = (1 - f) * dim[k + 1] + f * dim[k + side + 1];
      if (!a && !b) continue;
      const shade = (a + (p - u) * (b - a)) / 255,
        m = 4 * (j * width + i);
      output.orm[m] *= 1 - 0.48 * shade;
      for (let c = 0; c < 3; c++) output.rgba[m + c] *= 1 - 0.36 * shade;
    }
  }
}
