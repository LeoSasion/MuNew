import { canScatterLeaves } from '../worldRay/leaf';
import { gardenBed, type GardenBed } from '../worldRay/gardenBed';
import { plantGardens, type GardenRenderer } from '../worldRay/plantGardens';

type Line = readonly [number, number, number, number];
interface Plot extends GardenBed {
  name: string;
  // Uninterrupted runs along the high outer lip of the original masonry.
  runs: Line[];
}
type Draw = {
  name: string;
  positions: ArrayLike<number>;
  indices?: ArrayLike<number> | null;
  surface?: { character?: boolean; blended?: boolean };
  terrain?: unknown;
};
const level = 1.65,
  width = 0.36;
function square(name: string, seed: number, x: number, t: number, w: number, h: number): Plot {
  const u = x + w,
    v = t + h;
  return {
    name,
    seed,
    level,
    width,
    bounds: [x + 0.09, -v + 0.09, u - 0.09, -t - 0.09],
    closed: true,
    edge: [
      [x + 0.09, -t - 0.09],
      [u - 0.09, -t - 0.09],
      [u - 0.09, -v + 0.09],
      [x + 0.09, -v + 0.09],
    ],
    runs: [
      [x + 0.13, t + 0.13, u - 0.13, t + 0.13],
      [x + 0.13, v - 0.13, u - 0.13, v - 0.13],
      [x + 0.13, t + 0.13, x + 0.13, v - 0.13],
      [u - 0.13, t + 0.13, u - 0.13, v - 0.13],
    ],
  };
}
const plots: Plot[] = [
  square('south', 19, 135, 132, 2, 3),
  square('north', 43, 135, 121, 2, 3),
  square('east', 112, 145, 124, 6, 2),
  square('west', 81, 145, 130, 6, 2),
  {
    name: 'well',
    seed: 168,
    level,
    width,
    closed: false,
    bounds: [146.09, -117.91, 155, -114.15],
    edge: [
      [146.09, -116.97],
      [146.09, -117.91],
      [155.03, -117.91],
    ],
    runs: [
      [146.13, 117, 146.13, 117.87],
      [146.13, 117.87, 155, 117.87],
    ],
    pockets: [
      [147.49, -117.34, 1.61, 1.91],
      [150.78, -117.46, 2.93, 2.21],
      [153.66, -117.16, 1.32, 1.63],
    ],
    clearance: [
      [147, -117, 0.92],
      [146, -116.5, 0.38],
      [147.41, -115.96, 0.68],
      [152.4, -113.25, 1.48],
    ],
    contacts: [
      [147, -117, 0.78],
      [146, -116.5, 0.245],
    ],
  },
  {
    name: 'court',
    seed: 213,
    level,
    width,
    closed: false,
    bounds: [137.09, -115.91, 140.91, -107],
    edge: [
      [137.09, -106.975],
      [137.09, -115.91],
      [140.91, -115.91],
      [140.91, -113.975],
    ],
    runs: [
      [137.13, 107, 137.13, 115.87],
      [137.13, 115.87, 140.87, 115.87],
      [140.87, 114, 140.87, 115.87],
    ],
    pockets: [
      [137.63, -110.45, 0.94, 3.37],
      [137.84, -113.66, 1.18, 2.41],
      [139.28, -115.29, 2.34, 1.34],
    ],
  },
];

// Match individual top edges, including when the client splits one run into
// several draws. A vertex at each corner would miss a removed middle section.
export function gardenPlots(draws: readonly Draw[]) {
  const segments: Line[] = [];
  for (const draw of draws) {
    if (
      draw.terrain ||
      draw.surface?.character ||
      draw.surface?.blended ||
      !(/(^|[/\\])joint(?:\.\w+)?$/i.test(draw.name) || /_pb8[234]_/.test(draw.name))
    )
      continue;
    const p = draw.positions,
      i = draw.indices?.length ? draw.indices : null,
      n = i ? i.length : p.length / 3;
    for (let k = 0; k + 2 < n; k += 3)
      for (let j = 0; j < 3; j++) {
        const u = k + j,
          v = k + ((j + 1) % 3),
          a = 3 * (i ? i[u] : u),
          b = 3 * (i ? i[v] : v);
        if (Math.abs(p[a + 1] - 1.877) < 0.02 && Math.abs(p[b + 1] - 1.877) < 0.02)
          segments.push([p[a], -p[a + 2], p[b], -p[b + 2]]);
      }
  }
  const covers = ([x, t, u, v]: Line) => {
    const horizontal = t === v,
      from = horizontal ? x : t,
      to = horizontal ? u : v,
      line = horizontal ? t : x;
    const parts: [number, number][] = [];
    for (const [a, b, c, d] of segments) {
      if (
        Math.abs((horizontal ? b : a) - line) > 0.026 ||
        Math.abs((horizontal ? d : c) - line) > 0.026
      )
        continue;
      const start = horizontal ? a : b,
        end = horizontal ? c : d;
      parts.push([Math.min(start, end), Math.max(start, end)]);
    }
    let covered = from;
    for (const [a, b] of parts.sort((a, b) => a[0] - b[0])) {
      if (a > covered + 0.032) break;
      covered = Math.max(b, covered);
    }
    return covered >= to - 0.032;
  };
  return plots.filter((plot) => plot.runs.every(covers));
}

// Keep the source batch intact until the vegetation planner has validated
// every member and its companion meshes. Suppress only their replacement
// roots inside the new planting pockets, never the whole shared material.
export function inGarden(beds: readonly GardenBed[], x: number, y: number, z: number) {
  return beds.some(
    ({ level, bounds: [a, b, c, d], pockets }) =>
      Math.abs(y - level) <= 0.04 &&
      x >= a &&
      x <= c &&
      z >= b &&
      z <= d &&
      (!pockets || pockets.some(([u, v, rx, rz]) => Math.hypot((x - u) / rx, (z - v) / rz) < 1))
  );
}

export async function dressGardens(
  stage: { renderer: GardenRenderer; lobes?: boolean },
  shot: { draws: readonly Draw[] }
) {
  const beds = gardenPlots(shot.draws);
  return plantGardens(
    stage.renderer,
    beds.map((b) => ({ bed: b, ...gardenBed(b) })),
    canScatterLeaves(!!stage.lobes, stage.renderer.stats?.programs)
  );
}
