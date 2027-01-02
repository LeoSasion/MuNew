import type { Entity } from '../ecs/world';

// Optional radius in tiles, read once when the world is built. A malformed
// option or absent data should always preserve the original presentation.
export function gearSparkleRange(search = globalThis.location?.search) {
  const raw = new URLSearchParams(search).get('gearSparkleRange');
  if (!raw || !/^\d{1,2}$/.test(raw)) return 0;
  const range = Number(raw);
  return range >= 4 && range <= 64 ? range : 0;
}

// This gate applies only to character glints, never the lamp, aura, drop or
// skill code. Two extra tiles keep a running emitter stable near the edge.
export function showGearSparkle(
  range: number, hero: Entity | null | undefined, wearer: Entity, running: boolean
): boolean {
  if (!range || !hero || wearer === hero || wearer.localPlayer ||
      wearer.netId == null || !wearer.playerAnimation || wearer.npcType !== undefined) return true;
  const a = hero.transform?.pos;
  const b = wearer.transform?.pos;
  if (!a || !b) return true;
  const dx = a.x - b.x;
  const dz = a.z - b.z;
  const distanceSq = dx * dx + dz * dz;
  const limit = running ? range + 2 : range;
  return !Number.isFinite(distanceSq) || distanceSq <= limit * limit;
}
