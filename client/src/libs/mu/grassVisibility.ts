import type { Plane } from '../babylon/exports';

/** Maximum signed distance of the bent blade envelope to each inward plane. */
export function grassTileVisible(
  planes: readonly Plane[],
  tile: { x: number; z: number; low: number; high: number },
  margin: number
): boolean {
  for (const { normal: n, d } of planes) {
    const x = n.x >= 0 ? tile.x + 1 + margin : tile.x - margin;
    const z = n.z >= 0 ? tile.z + 1 + margin : tile.z - margin;
    const y = n.y >= 0 ? tile.high + 0.01 : tile.low - 0.01;
    if (n.x * x + n.y * y + n.z * z + d < 0) return false;
  }
  return true;
}
