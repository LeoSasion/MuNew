import { cladding, type CladdingDetail } from '../worldRay/cladding';
import { matchWalls } from '../worldRay/facade';
import type { Surface } from './material';

// Lorencia's legacy names describe the models, not necessarily their surfaces.
// In the inn atlas wood01 is dressed stone, wood02 planks and wood03 shingles.
function material(name: string) {
  if (
    /^(tile_wood01|tile_ston0[456]|tile_house01|c_wall0[456]|ston01|stone_statue02|joint|bridge_01|grave_0[12]|tombstone(_big)?)$/.test(
      name
    )
  )
    return 'stone';
  if (/^(tile_wood02|drum|desk_big|bookshelf|horse_drawn_01)$/.test(name)) return 'timber';
  if (name === 'tile_wood03') return 'slate';
  if (/^(tile_02|steel_barred_b|steel|copra_gate|reagon_waterspout)$/.test(name)) return 'iron';
}

// Legacy 128px atlases only. Preserve the raised lintel and carved base,
// painted slate courses and the ironwork beside the wood on both atlases.
const details: Partial<Record<string, CladdingDetail>> = {
  c_wall04: { type: 'ashlar', top: 0.054, bottom: 0.876, rows: 5, columns: 3 },
  tile_ston06: { type: 'fibres', axis: 'v', end: 0.46 },
  tile_house01: { type: 'fibres', axis: 'u', end: 0.49 },
  tile_wood03: { type: 'shingles', laps: [0.138, 0.348, 0.561, 0.772, 0.986] },
};

/** Opaque architecture maps for Lorencia. Keep the source UVs. */
export function masonry(s: Surface, positions?: Float32Array) {
  if (s.character || s.emissive || s.blended || s.cutout || s.cutoff > 0 || s.alpha !== 1) return;
  const kind = material(s.name.toLowerCase());
  if (!kind) return;

  // The same map also covers the threshold and the wall footing at the inn.
  // Cut courses only into the two shop fronts with the matching reveal.
  const shop =
    s.name === 'tile_ston04' &&
    positions &&
    s.width === 128 &&
    s.height === 128 &&
    matchWalls(
      [{ name: s.name, positions }],
      [
        { name: s.name, x: 142.41, z: -145.19, radius: 0.04 },
        { name: s.name, x: 151.73, z: -145.16, radius: 0.04 },
      ],
      2.2,
      3.5
    ).some(Boolean);
  return cladding(s, {
    kind,
    lifted: /^(tile_wood0[12]|drum)$/.test(s.name),
    weathered:
      shop || /^(c_wall0[456]|bridge_01|grave_0[12]|tombstone(_big)?|ston01)$/.test(s.name),
    mineral: s.name === 'tile_wood01',
    detail: shop
      ? { type: 'ashlar', top: 0.012, bottom: 0.993, rows: 6, columns: 3 }
      : s.width === 128 && s.height === 128
        ? details[s.name.toLowerCase()]
        : undefined,
  });
}
