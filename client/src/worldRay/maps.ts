// Map indices are game IDs, not the numbered asset directories.
export type RayMap = 0 | 2;

export function rayMap(offline: boolean, map: number): RayMap | undefined {
  return offline && (map === 0 || map === 2) ? map : undefined;
}

// The terrain mesh names use asset folders, not the in-game map index.
// Edge skirts and cloud planes are not part of the four-corner grid.
export function groundName(map: RayMap) {
  return map === 2 ? '_world_3' : '_world_1';
}

export function isGround(mesh: { name: string; metadata?: { terrain?: boolean } | null }) {
  return (
    !mesh.name.startsWith('_worldEdge_') &&
    (!!mesh.metadata?.terrain || mesh.name === groundName(0) || mesh.name === groundName(2))
  );
}
