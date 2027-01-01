import { Matrix, Vector3 } from '../libs/babylon/exports';
import {
  MODEL_BONFIRE,
  MODEL_BRIDGE,
  MODEL_DUNGEON_GATE,
  MODEL_FIRE_LIGHT01,
  MODEL_FIRE_LIGHT02,
  MODEL_STREET_LIGHT,
} from '../common/objects/enum';
import { TERRAIN_SIZE, TILE_CM } from '../common/terrain/consts';
import { parseTerrainObjects } from '../common/terrain/parseTerrainObjects';
import type { lightEmittersFor } from '../lighting/mapObjectLights';
import { hearths } from './hearth';

export type Beacon = {
  position: readonly [number, number, number];
  kind: 'torch' | 'fire' | 'street' | 'bridge';
};

const outdoor: Partial<Record<number, Beacon['kind']>> = {
  [MODEL_FIRE_LIGHT01]: 'torch',
  [MODEL_FIRE_LIGHT02]: 'torch',
  [MODEL_DUNGEON_GATE]: 'torch',
  [MODEL_BONFIRE]: 'fire',
  [MODEL_STREET_LIGHT]: 'street',
  [MODEL_BRIDGE]: 'bridge',
};

type Placement = Pick<ReturnType<typeof parseTerrainObjects>[number], 'id' | 'pos' | 'rot'>;
const rad = Math.PI / 180;

export function collectBeacons(placements: readonly Placement[], rows: typeof lightEmittersFor) {
  const result: Beacon[] = [];
  const span = TERRAIN_SIZE * TILE_CM;
  for (const { id, pos, rot } of placements) {
    const kind = outdoor[id];
    if (!kind || !(pos.x >= 0 && pos.x < span && pos.y >= 0 && pos.y < span)) continue;

    // Follow the model-root rotation and local emitter offsets in
    // loadMapIntoScene + MapObjectLights, then reflect Babylon Z for RaySynapse.
    const rotation = Matrix.RotationYawPitchRoll(-rot.z * rad, -rot.x * rad, -rot.y * rad);
    for (const row of rows(0, id) ?? []) {
      if (!row.terrain || !row.offset) continue;
      const [x, y, z] = row.offset;
      const d = Vector3.TransformNormal(new Vector3(x, z, y), rotation);
      const east = (pos.x + d.x) / TILE_CM;
      const height = (pos.z + d.y) / TILE_CM + (row.pointDrop ?? 0);
      const depth = -(pos.y + d.z) / TILE_CM;
      if (![east, height, depth].every(Number.isFinite)) continue;
      // The four original braziers already have dedicated animated lamps.
      if (hearths.some(({ at }) => Math.hypot(east - at[0], depth - at[2]) <= 2)) continue;
      result.push({ kind, position: [east, height, depth] });
    }
  }
  return result;
}

// The camera-dependent Babylon pool exposes only a handful of the nearest
// lights. Read the same world placements and recipes once for the whole town.
let pending: Promise<Beacon[]> | undefined;
export async function readBeacons(): Promise<Beacon[]> {
  if (!pending) {
    pending = (async () => {
      const [{ downloadDataBytesBuffer }, { lightEmittersFor }] = await Promise.all([
        import('../common/utils'),
        import('../lighting/mapObjectLights'),
      ]);
      const bytes = await downloadDataBytesBuffer('World1/EncTerrain1.obj');
      return collectBeacons(parseTerrainObjects(bytes), lightEmittersFor);
    })().catch((error) => {
      pending = undefined;
      console.warn('Lorencia outdoor lamps unavailable', error);
      return [];
    });
  }
  return pending;
}
