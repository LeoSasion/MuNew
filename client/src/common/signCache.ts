import type { Scene, Texture } from '../libs/babylon/exports';

// The decoded 64x64 originals are shared. The 512x512 generated textures
// belong to a scene and to the map/language that requested them.
const labels = new Map<Scene, Map<string, Texture>>();
const watched = new WeakSet<Scene>();

export function signCache(scene: Scene) {
  let cache = labels.get(scene);
  if (!cache) {
    cache = new Map();
    labels.set(scene, cache);
    if (!watched.has(scene)) {
      watched.add(scene);
      scene.onDisposeObservable.addOnce(() => labels.delete(scene));
    }
  }
  return cache;
}

export function signsCurrent(scene: Scene, cache: Map<string, Texture>) {
  return !scene.isDisposed && labels.get(scene) === cache;
}

export function clearSigns(scene: Scene) {
  const cache = labels.get(scene);
  if (!cache) return;
  labels.delete(scene);
  for (const texture of cache.values()) texture.dispose();
  cache.clear();
}

export function clearSignLanguages() {
  for (const scene of Array.from(labels.keys())) clearSigns(scene);
}
