import { TerrainDecal } from '../common/moveTargetEffect';
import type { World } from '../ecs/world';
import { ScenePools } from './scenePools';

export type PooledDecal = { texture: string; decal: TerrainDecal; release(): void };

export class DecalPool {
  readonly #idle = new ScenePools(() => new Map<string, PooledDecal[]>());
  readonly #name: string;
  #seq = 0;

  constructor(name: string) { this.#name = name; }

  take(world: World, texture: string, maxScale: number, blend: 'additive' | 'alpha' | 'subtract' = 'additive'): PooledDecal {
    const { scene } = world;
    const pools = this.#idle.acquire(scene);
    const key = `${maxScale}|${blend}|${texture}`;
    let idle = pools.get(key);
    if (!idle) pools.set(key, idle = []);
    const hit = idle.pop();
    if (hit) return hit;
    const decal = new TerrainDecal(world, this.#name + this.#seq++, texture, maxScale, blend);
    const slot: PooledDecal = { texture, decal, release: () => {
      if (scene.isDisposed) return;
      if (this.#idle.get(scene) !== pools) return decal.dispose();
      decal.hide();
      idle!.push(slot);
    } };
    return slot;
  }

  clear() {
    this.#idle.clear(pools => {
      for (const idle of pools.values()) for (const slot of idle) slot.decal.dispose();
    });
  }
}
