import { describe, expect, it, vi } from 'vitest';
import { World as Entities } from 'miniplex';
import type { World } from '../world';
import { inputListeners } from '../worldEvents';
import { TargetCycleSystem } from './targetCycleSystem';
import { GateSystem } from './gateSystem';
import { ObjectEffectSystem } from './objectEffectSystem';

const stub = vi.hoisted(() => ({
  events: new Map<string, () => void>(),
  entered: vi.fn(),
  lookup: vi.fn((_table: unknown, _map: number, x: number) =>
    x === 5 ? { index: 7, target: 1 } : null
  ),
  ready: false,
  draws: [] as number[],
}));
vi.mock('../../libs/eventBus', () => ({
  EventBus: {
    on: (name: string, callback: () => void) => stub.events.set(name, callback),
    off: (name: string, callback: () => void) => {
      if (stub.events.get(name) === callback) stub.events.delete(name);
    },
  },
}));
vi.mock('../../common/keyBindings', () => ({ isKey: () => true }));
vi.mock('./attackSystem', () => ({
  isAttackableEntity: (_: unknown, e: { dying?: boolean }) => !e.dying,
}));
vi.mock('../../libs/mu/gates', () => ({
  loadGates: async () => [{ map: 1 }, { map: 2 }],
  findEntranceGateAt: stub.lookup,
}));
vi.mock('../../libs/mu/prefetchWorld', () => ({ prefetchWorldTerrain: vi.fn() }));
vi.mock('../../store', () => ({ Store: { enterGateRequest: stub.entered } }));
vi.mock('../../libs/babylon/exports', () => ({ Vector3: class {} }));
vi.mock('../../effects/bursts', () => ({}));
vi.mock('../../sound/ui', () => ({}));
vi.mock('../../lighting', () => ({}));
vi.mock('../../common/dropTier', () => ({ dropTier: () => 'high' }));
vi.mock('../../common/moveTargetEffect', () => ({
  TerrainDecal: class {
    enabled = false;
    hide() { this.enabled = false; }
    setAlpha() {}
    draw(_: unknown, x: number) {
      this.enabled = stub.ready;
      stub.draws.push(x);
    }
  },
}));

const transform = (x: number) => ({ pos: { x, y: 0, z: 0 } });

function testScene() {
  const listeners: Array<() => void> = [];
  return {
    onDisposeObservable: { addOnce: (fn: () => void) => listeners.push(fn) },
    dispose: () => listeners.splice(0).forEach(fn => fn()),
  };
}

describe('ECS frame work', () => {
  it('removes only the disposed scene’s input handlers from a shared event target', () => {
    const target = new EventTarget();
    const first = testScene(), second = testScene();
    const a = vi.fn(), b = vi.fn();
    target.addEventListener('input', a, inputListeners({ scene: first } as unknown as World));
    target.addEventListener('input', b, inputListeners({ scene: second } as unknown as World));
    target.dispatchEvent(new Event('input'));
    first.dispose();
    target.dispatchEvent(new Event('input'));
    second.dispose();
    target.dispatchEvent(new Event('input'));
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(2);
  });

  it('cycles tied targets stably, skips dead and distant targets and expires its memory', () => {
    const actor = (netId: number, x: number) => ({ netId, transform: transform(x), dying: false });
    const a = actor(1, 1), b = actor(1, 1), c = actor(2, 1), d = actor(0, 10.9);
    const world = {
      scene: testScene(), playerEntity: actor(5, 0), attackTarget: null,
      netObjsQuery: { entities: [d, c, a, actor(6, 11), b] },
    };
    const system = TargetCycleSystem(world as unknown as World);
    const press = stub.events.get('keyPressed')!;
    for (const expected of [a, b, c, d, a, b]) {
      press();
      expect(world.attackTarget).toBe(expected);
    }
    b.dying = true;
    press();
    expect(world.attackTarget).toBe(a);
    press();
    expect(world.attackTarget).toBe(c);
    system.update!(4);
    press();
    expect(world.attackTarget).toBe(a);
    world.netObjsQuery.entities.length = 0;
    press();
    expect(world.attackTarget).toBeNull();
    world.scene.dispose();
    expect(stub.events.has('keyPressed')).toBe(false);
  });

  it('rechecks the same gate on a warp, map change or re-entry but not every frame', async () => {
    const playerEntity = { transform: transform(5), worldIndex: 1 };
    const scene = testScene();
    const system = GateSystem({ playerEntity, scene } as unknown as World);
    await Promise.resolve();
    const tick = () => system.update!(0.04);
    tick();
    playerEntity.transform.pos.x = 5.99;
    tick();
    expect(stub.lookup).toHaveBeenCalledTimes(1);
    stub.events.get('warpCompleted')!();
    tick();
    playerEntity.worldIndex = 2;
    tick();
    playerEntity.transform.pos.x = 6;
    tick();
    playerEntity.transform.pos.x = 5;
    tick();
    expect(stub.entered).toHaveBeenCalledTimes(4);
    expect(stub.lookup).toHaveBeenCalledTimes(5);
    scene.dispose();
    expect(stub.events.has('warpCompleted')).toBe(false);
  });

  it('drops pending entries before reusing a decal and stops retrying after texture readiness', () => {
    const drop = (x: number) => ({ droppedItem: {}, transform: transform(x) });
    const world = Object.assign(new Entities<ReturnType<typeof drop>>(), { scene: testScene() });
    const system = ObjectEffectSystem(world as unknown as World);
    const a = world.add(drop(1));
    system.update!(0.04);
    world.remove(a);
    const b = world.add(drop(2));
    stub.ready = true;
    system.update!(0.04);
    system.update!(0.04);
    world.remove(b);
    world.add(drop(3));
    system.update!(0.04);
    expect(stub.draws).toEqual([1, 1, 2, 2, 3]);
    world.scene.dispose();
    expect(stub.events.has('objectEffect')).toBe(false);
  });
});
