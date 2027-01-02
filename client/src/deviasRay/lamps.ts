import type { Vector3Tuple } from 'raysynapse';
import { parseTerrainObjects } from '../common/terrain/parseTerrainObjects';
import { TILE_CM } from '../common/terrain/consts';

export type WinterLamp = { position: Vector3Tuple; kind: 'candle' | 'hearth' | 'camp' };

export function winterLamps(records: ReturnType<typeof parseTerrainObjects>): WinterLamp[] {
  const lamps: WinterLamp[] = [];
  for (const { id, pos, scale } of records) {
    if (id !== 66 && id !== 54 && id !== 56) continue;
    const x = pos.x / TILE_CM,
      z = pos.y / TILE_CM;
    if (!(x >= 0 && x < 256 && z >= 0 && z < 256 && Number.isFinite(pos.z))) continue;
    const kind = id !== 66 ? 'candle' : scale < 0.9 ? 'hearth' : 'camp';
    const lift = id === 66 ? 0.3 : id === 54 ? 0.61 : 0.43;
    lamps.push({ kind, position: [x, pos.z / TILE_CM + lift, -z] });
  }
  return lamps;
}

let pending: Promise<WinterLamp[]> | undefined;
export function readWinterLamps() {
  return (pending ??= (async () => {
    const { downloadDataBytesBuffer } = await import('../common/utils');
    const bytes = await downloadDataBytesBuffer('World3/EncTerrain3.obj');
    return winterLamps(parseTerrainObjects(bytes));
  })().catch((error) => {
    pending = undefined;
    console.warn('Devias lamp placements unavailable', error);
    return [];
  }));
}
