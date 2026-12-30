import { sha256Hex } from './sharedCache.ts';

// A verified gear pack may already contain an NPC's standalone WebP.
// Retain only individual images, never the pack or a mutable GLB view.
const recent = new Map<string, Uint8Array>();
let used = 0;

export async function rememberGearImage(bytes: Uint8Array) {
  if (bytes.length < 2048 || bytes.length > 256 * 1024) return;
  if (bytes.buffer.byteLength !== bytes.length) bytes = Uint8Array.from(bytes);
  const key = (await sha256Hex(bytes)).slice(0, 32);
  const old = recent.get(key);
  if (old) dropGearImage(key, old);
  recent.set(key, bytes);
  used += bytes.length;
  while (recent.size > 64 || used > 1024 * 1024) {
    const [first, data] = recent.entries().next().value!;
    dropGearImage(first, data);
  }
}

export function gearImage(key: string, size: number) {
  const hit = recent.get(key);
  if (hit?.length !== size) return;
  recent.delete(key);
  recent.set(key, hit);
  return hit;
}

export function dropGearImage(key: string, data: Uint8Array) {
  if (recent.get(key) !== data) return;
  recent.delete(key);
  used -= data.length;
}
