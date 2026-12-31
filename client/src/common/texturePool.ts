import { recentEntries, sha256Hex } from './sharedCache.ts';

// A verified gear pack may already contain an NPC's standalone WebP.
// Retain only individual images, never the pack or a mutable GLB view.
const recent = recentEntries<Uint8Array>(64, 1024 * 1024, bytes => bytes.length);
export const gearImage = recent.get;
export const dropGearImage = recent.drop;

export async function rememberGearImage(bytes: Uint8Array) {
  if (bytes.length < 2048 || bytes.length > 256 * 1024) return;
  if (bytes.buffer.byteLength !== bytes.length) bytes = Uint8Array.from(bytes);
  const key = (await sha256Hex(bytes)).slice(0, 32);
  recent.set(key, bytes);
}
