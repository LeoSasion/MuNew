import type { AbstractMesh, AssetContainer, Mesh } from '../libs/babylon/exports';

// Only settled models from shared actor folders belong here. Map objects
// already have folder eviction; equipment, effects and bare rigs can outlive
// the map without leaving a visible instance behind.
const GRACE_MS = 15_000;
const RELEASE_LIMIT = 12;
type Entry = { container: AssetContainer; last: number; roots: number };

function geometryFree(container: AssetContainer): boolean {
  let seen = false;
  for (const source of container.meshes) {
    const mesh = source as Mesh;
    if (mesh.instances?.length || mesh.hasThinInstances) return false;
    const geometry = mesh.geometry;
    if (!geometry) continue;
    seen = true;
    // Detached children or extra mesh copies may survive their original root.
    for (const child of geometry.meshes) if (child !== source) return false;
  }
  return seen;
}

export class ActorCache {
  private readonly entries = new Map<string, Entry>();

  parsed(path: string, container: AssetContainer) {
    if (/\/(?:Monster|NPC)\/[^/]+\.glb$/i.test(path)) {
      this.entries.set(path, { container, last: performance.now(), roots: 0 });
    }
  }

  touch(path: string) {
    const entry = this.entries.get(path);
    if (entry) entry.last = performance.now();
  }

  retain(path: string, root: AbstractMesh) {
    const entry = this.entries.get(path);
    if (!entry) return;
    entry.roots++;
    root.onDisposeObservable.addOnce(() => entry.roots--);
  }

  forget(path: string) { this.entries.delete(path); }
  clear() { this.entries.clear(); }

  // Remove both indexes before disposing anything. A disposal callback is
  // free to request the same path again and must get a fresh parse.
  sweep(remove: (path: string) => void, now = performance.now()) {
    let count = 0;
    for (const [path, entry] of this.entries) {
      if (entry.roots || now - entry.last < GRACE_MS || !geometryFree(entry.container)) continue;
      this.entries.delete(path);
      remove(path);
      entry.container.dispose();
      if (++count === RELEASE_LIMIT) break;
    }
    return count;
  }
}
