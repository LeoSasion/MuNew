import type { AbstractMesh } from '../libs/babylon/exports';
import { bakeAtlas, splatAtlas, type Ground, type PaintGround } from '../worldRay/terrainAtlas';
export { tileAxis, type TerrainAtlas } from '../worldRay/terrainAtlas';

const sat = (v: number) => Math.max(0, Math.min(v, 1));

// Grass, sand, rubble, plaza slabs, engraved stone, water, wood, and two rock types.
// A slightly polished crest catches the key light. Retain matte grass and
// rough joints instead of laying a single mirror finish over the square.
const roughness = [0.91, 0.83, 0.55, 0.68, 0.47, 0.15, 0.69, 0.71, 0.87];
const relief = [0.012, 0.016, 0.049, 0.032, 0.033, 0.007, 0.022, 0.028, 0.017];

const paintStone: PaintGround = (rgba, orm, p, x, y, a, b, mix, focus, pavingMask) => {
  const luminance = (rgba[p] * 0.22 + rgba[p + 1] * 0.7 + rgba[p + 2] * 0.08) / 255;
  const r = (roughness[a] ?? 0.8) * (1 - mix) + (roughness[b] ?? 0.8) * mix;
  const depth = (relief[a] ?? 0.02) * (1 - mix) + (relief[b] ?? 0.02) * mix;
  const paving = (a === 2 || a === 4 ? 1 - mix : 0) + (b === 2 || b === 4 ? mix : 0);
  const grain = Math.sin(3.15 * x + Math.sin(y * 2.9)) * Math.cos(2.6 * y - Math.cos(x * 1.3));
  const polish = sat((luminance - 0.22) * 1.8 + 0.17 * grain);
  let h = (luminance - 0.4) * depth;
  let occlusion = 1 - 0.22 * paving * sat((0.42 - luminance) * 4);
  let surface = r + (0.48 - luminance) * 0.15 - paving * (0.19 * polish + 0.04 * grain);
  const slab = (a === 3 ? 1 - mix : 0) + (b === 3 ? mix : 0);
  if (pavingMask) pavingMask[p / 4] = Math.round(255 * slab);
  if (slab > 0) {
    // TileGround02 is one 2 m square. Round off its existing perimeter,
    // then let moisture collect in low spots independently of the grid.
    const edge = Math.min(Math.abs(x - 2 * Math.round(x / 2)), Math.abs(y - 2 * Math.round(y / 2)));
    const seam = slab * sat(1 - edge * (21 + grain * 3));
    const pool = (Math.sin(x * 1.8 + y * 1.2) + Math.cos(y * 2.1 - x * 0.6)) * 0.18;
    const damp = slab * sat(0.47 + grain * 0.33 + pool + (0.42 - luminance) * 1.3);
    const tint = 1 - damp * 0.13 - seam * 0.14;
    for (let k = 0; k < 3; ++k) rgba[p + k] = Math.round(rgba[p + k] * tint);
    h = h * (1 - 0.24 * damp) - 0.009 * seam;
    if (focus) {
      const pit = slab * sat((0.32 - luminance) * 5);
      const grit = Math.sin(x * 93 + y * 51.5) * Math.cos(y * 147.6 - x * 12.7);
      h += slab * (0.00082 * grit + 0.006 * (luminance - 0.42)) - 0.002 * seam;
      surface += 0.07 * pit - 0.112 * damp + 0.049 * grain;
      occlusion -= 0.15 * pit + 0.12 * seam;
      const wash = 1 - 0.26 * damp - 0.22 * seam;
      for (let k = 0; k < 3; k++)
        rgba[p + k] = Math.min(
          255,
          Math.max(0, Math.round(((rgba[p + k] - 96) * 1.19 + 96 + grit * 3) * wash))
        );
    }
    occlusion -= seam * 0.27;
    surface += seam * 0.09 - damp * 0.34;
  }
  orm[p] = Math.round(255 * occlusion);
  orm[p + 1] = Math.round(255 * sat(surface));
  orm[p + 2] = 0;
  orm[p + 3] = 255;
  return h;
};

export function bakeTerrain(
  mesh: AbstractMesh,
  uvs: Float32Array,
  detailed: boolean,
  focus?: [number, number]
) {
  return bakeAtlas(0, paintStone, mesh, uvs, detailed, focus);
}

export function splatTerrain(
  ground: Ground,
  uv: Float32Array,
  detailed: boolean,
  focus?: [number, number]
) {
  return splatAtlas(paintStone, ground, uv, detailed, focus);
}
