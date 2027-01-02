import type { AbstractMesh } from '../libs/babylon/exports';
import { bakeAtlas, type PaintGround } from '../worldRay/terrainAtlas';
import { byte, clamp, ease, hash, variation } from '../worldRay/material';

// World3's slots 0/1 are hard pack and powder. Slot 3 is an indoor
// plank, 4 a snow-filled cobble, 5/6 the dark and milky ice, 7 a drift.
// The last slots include carpets and stone floors, even under a hidden roof.
const rough = [0.72, 0.91, 0.8, 0.66, 0.57, 0.18, 0.28, 0.87, 0.75, 0.86, 0.47, 0.92, 0.38, 0.4];
const powder = (k: number) => k === 0 || k === 1 || k === 7;
const frozen = (k: number) => k === 5 || k === 6;

// Broken edges between warped ice plates. Use continuous metre coordinates
// so neither an atlas resolution change nor the tile boundary restarts a vein.
function fracture(x: number, z: number, bend: number) {
  const u = x * 0.54 + bend * 0.38,
    v = z * 0.67 + bend * 0.14;
  const cx = Math.floor(u),
    cz = Math.floor(v);
  let near = Infinity,
    second = Infinity;
  for (let j = cz - 1; j <= cz + 1; j++)
    for (let i = cx - 1; i <= cx + 1; i++) {
      const dx = u - i - 0.15 - 0.7 * hash(i, j);
      const dz = v - j - 0.15 - 0.7 * hash(j, i + 64);
      const d = dx * dx + dz * dz;
      if (d < near) {
        second = near;
        near = d;
      } else if (d < second) second = d;
    }
  return clamp(1 - (second - near) * 43);
}

export const paintSnow: PaintGround = (rgba, orm, p, x, z, a, b, mix) => {
  const l = (rgba[p] * 0.23 + rgba[p + 1] * 0.68 + rgba[p + 2] * 0.09) / 255;
  const stone = (a === 4 ? 1 - mix : 0) + (b === 4 ? mix : 0);
  const ice = (frozen(a) ? 1 - mix : 0) + (frozen(b) ? mix : 0);
  const snow = (powder(a) ? 1 - mix : 0) + (powder(b) ? mix : 0);
  const chalk = stone * ease(clamp((l - 0.55) / 0.3));
  const cover = snow + chalk;
  let roughness = (rough[a] ?? 0.76) * (1 - mix) + (rough[b] ?? 0.76) * mix;
  let height = (l - 0.42) * (0.024 - 0.017 * ice);
  let ao = 1 - 0.14 * clamp((0.37 - l) * 3);
  if (cover + ice + stone > 0) {
    const drift = variation(x / 32, z / 32, 8, 14);
    const swirl = variation((x - z * 0.38) / 16, (z + x * 0.38) / 16, 12, 40);
    const grit = variation(x / 4, z / 4, 107, 92) - 0.5;
    const ridge = Math.sin((z + x * 0.38) * 16 + 8 * drift + 1.4 * swirl);
    const frost = cover * (0.55 * drift + 0.45 * swirl - 0.5);
    // Compress the original white texels for highlight headroom under the sky.
    const gain = 1 - 0.15 * cover + 0.19 * frost + 0.044 * grit * cover;
    const wet = stone - chalk;
    const vein = ice ? ice * fracture(x, z, swirl + grit * 0.12) * (0.35 + drift) : 0;
    for (let k = 0; k < 3; k++) {
      const c = rgba[p + k] / 255;
      const rock = (c - 0.39) * 0.33 - 0.084 + grit * 0.07;
      rgba[p + k] = byte(
        c * gain + wet * rock + vein * 0.32 + ice * ((k - 1) * 0.042 - 0.065 + (swirl - 0.5) * 0.08)
      );
    }
    roughness += 0.19 * chalk + 0.14 * frost + 0.085 * grit + 0.24 * vein;
    height += cover * (0.0021 * ridge + 0.0016 * grit) + frost * 0.061;
    height += wet * (0.052 * (l - 0.32) + grit * 0.002) - 0.004 * vein;
    ao -= wet * clamp((0.4 - l) * 3) * 0.31;
  }
  orm[p] = byte(ao);
  orm[p + 1] = byte(roughness);
  orm[p + 2] = 0;
  orm[p + 3] = 255;
  return height;
};

export function bakeSnow(mesh: AbstractMesh, uv: Float32Array, focus: [number, number]) {
  return bakeAtlas(2, paintSnow, mesh, uv, true, focus);
}
