import type { LoadedModel } from '../common/modelLoader';
import type { Scene, TransformNode } from '../libs/babylon/exports';

// Babylon owns scene teardown. A map reset also needs to release pooled
// resources when the scene itself survives.
export class ScenePools<T> {
  #items = new Map<Scene, T>();
  readonly #make: (scene: Scene) => T;
  readonly #retire = (scene: Scene) => this.#items.delete(scene);

  constructor(make: (scene: Scene) => T) { this.#make = make; }

  get(scene: Scene) { return this.#items.get(scene); }
  values() { return this.#items.values(); }

  acquire(scene: Scene): T {
    let item = this.get(scene);
    if (item === undefined) {
      item = this.#make(scene);
      if (!scene.isDisposed) {
        this.#items.set(scene, item);
        scene.onDisposeObservable?.addOnce(this.#retire);
      }
    }
    return item;
  }

  clear(release: (item: T) => void): void {
    if (!this.#items.size) return;
    const previous = this.#items;
    this.#items = new Map();
    for (const [scene, item] of previous) {
      scene.onDisposeObservable?.removeCallback(this.#retire);
      if (!scene.isDisposed) release(item);
    }
  }
}

// Clones share materials and textures, but each owns its animation groups
// and skeleton. Disposing a Babylon node does not release either of them.
export function ownEffectModel(parent: TransformNode, { mesh, animationGroups, skeleton }: LoadedModel): boolean {
  if (mesh.isDisposed()) return false;
  if (animationGroups.length || skeleton) mesh.onDisposeObservable.addOnce(() => {
    for (const group of animationGroups) group.dispose();
    skeleton?.dispose();
  });
  if (!parent.isDisposed()) return true;
  mesh.dispose(false, false);
  return false;
}
