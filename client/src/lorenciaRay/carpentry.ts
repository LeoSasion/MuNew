import { gardenPlots } from './gardens';
import { wildflowers } from '../worldRay/border';
import type { Shot } from './capture';
import { wall, matchWalls, type Wall } from '../worldRay/facade';
import { archedDoor, boardHatch, hatchFrames, ladderFrames, ladder } from '../worldRay/fittings';
import { Joinery } from '../worldRay/joinery';
import { drawWell } from '../worldRay/well';

// S6 also reuses the door texture on market tents. Require the complete
// door outline and the measured reveal, never the texture name alone.
const doors = [
  { x: 141.692, z: -145.534, nx: 0, nz: 1, neck: 0.5, crest: 3.689, pair: false },
  { x: 151.011, z: -145.506, nx: 0, nz: 1, neck: 0.5, crest: 3.689, pair: true },
  { x: 143.012, z: -109.668, nx: 1, nz: 0, neck: 0.468, crest: 3.707, pair: true },
];
export function closedDoors(p: Float32Array) {
  if (!p.length || p.length % 45) return;
  const panels: { frame: Wall; pair: boolean; neck: number; drop: number }[] = [];
  for (let i = 0; i < p.length; i += 45) {
    const d = doors.find(({ x, z }) => Math.hypot(x - p[i], z - p[i + 2]) < 0.76);
    if (!d) return;
    const { x, z, nx, nz, pair, neck, crest } = d;
    const pivot = wall(x, z, nx, nz);
    const vertices = new Set<string>();
    for (let j = i; j < i + 45; j += 3) {
      const dx = p[j] - x,
        dz = p[j + 2] - z;
      if (Math.abs(dx * nx + dz * nz) > 0.009) return;
      const u = dx * nz - dz * nx;
      const edge = Math.round(u / 0.715);
      const y = p[j + 1];
      const k = [1.647, 3.441, crest, 3.862].findIndex((v) => Math.abs(v - y) < 0.011);
      const r = k === 3 ? 0 : k === 2 ? neck : 0.715;
      if (k < 0 || Math.abs(Math.abs(u) - r) > 0.013) return;
      vertices.add(k + '-' + edge);
    }
    if (vertices.size !== 7) return;
    panels.push({ frame: (u, y, t) => pivot(u, y + 1.647, t), pair, neck, drop: 3.862 - crest });
  }
  return panels;
}

function matchesWell(p: Float32Array) {
  if (p.length !== 369 * 3 || !p.every(Number.isFinite)) return false;
  let floor = Infinity,
    ridge = -Infinity;
  for (let i = 0; i < p.length; i += 3) {
    const dx = p[i] - 147,
      dz = p[i + 2] + 117,
      y = p[i + 1];
    if (Math.hypot(dx, dz) > 1.27 || (y < 1.66 && Math.abs(Math.hypot(dx, dz) - 0.78) > 0.018))
      return false;
    floor = Math.min(floor, y);
    ridge = Math.max(ridge, y);
  }
  return Math.abs(floor - 1.65) < 0.01 && Math.abs(ridge - 4.358) < 0.01;
}
export function refit(b: Joinery, draws: Shot['draws']) {
  const retired = new Set<number>();
  for (const [i, d] of draws.entries()) {
    const s = d.surface;
    if (
      !s ||
      d.terrain ||
      s.character ||
      s.blended ||
      s.emissive ||
      s.cutout ||
      s.cutoff > 0 ||
      s.alpha !== 1 ||
      s.width !== 128 ||
      s.height !== 128
    )
      continue;
    if (d.name === 'tile_wood01') {
      if (d.indices.length * 3 !== d.positions.length || d.indices.some((v, k) => v !== k))
        continue;
      const items = ladderFrames(d.positions);
      if (!items) continue;
      for (const item of items) ladder(b, item);
    } else if (d.name === 'tile_ston06') {
      const items = hatchFrames(d.positions, d.indices);
      if (!items) continue;
      for (const { frame, w, h } of items) boardHatch(b, frame, w, h);
    } else if (d.name === 'tile_house01') {
      if (d.indices.length * 3 !== d.positions.length || d.indices.some((v, k) => v !== k))
        continue;
      const items = closedDoors(d.positions);
      if (!items) continue;
      for (const { frame, pair, neck, drop } of items)
        archedDoor(b, frame, 1.433, 2.215, pair, neck, drop);
    } else if (
      d.name === 'well' &&
      d.indices.length === 369 &&
      d.indices.every((v, k) => v === k) &&
      matchesWell(d.positions)
    ) {
      const p = wall(146.995, -116.997, Math.sqrt(3), -1);
      drawWell(b, (u, y, t) => p(u, y + 1.65, t));
    } else continue;
    retired.add(i);
  }
  // Only seed the measured bed between the two original curb corners.
  const corners = matchWalls(
    draws,
    [
      { name: 'joint', x: 136.87, z: -132.13, radius: 0.035 },
      { name: 'joint', x: 135.13, z: -133, radius: 0.035 },
    ],
    1.83,
    1.91
  );
  // Keep the small original border only for a cropped, incomplete bed.
  if (corners.every(Boolean) && !gardenPlots(draws).some((bed) => bed.name === 'south')) {
    for (const [i, [x, z, size, count]] of [
      [-0.39, -0.84, 0.8, 2],
      [0.01, -0.911, 1.06, 4],
      [0.319, -0.796, 0.85, 2],
      [0.48, -0.471, 0.77, 0],
      [0.49, 0.36, 0.78, 3],
      [0.39, 0.683, 0.86, 2],
      [0.192, 0.961, 0.69, 1],
      [-0.36, 0.545, 0.94, 2],
      [-0.444, 0.115, 0.81, 0],
      [-0.456, -0.42, 0.77, 1],
    ].entries()) {
      const at = wall(136 + x, -133.5 + z, 0, 1);
      wildflowers(b, (u, y, v) => at(u, 1.628 + y, v), 17 * i + 21, size, count);
    }
  }
  return retired;
}
