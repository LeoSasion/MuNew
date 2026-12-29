import { World as ECSWorld } from 'miniplex';
import { expect, it, vi } from 'vitest';
import type { World } from '../world';
import { ModelLoaderSystem } from './modelLoaderSystem';
import { CalculateVisibilitySystem } from './calculateVisibilitySystem';

const { loadGLTF, disposeGltf } = vi.hoisted(() => ({
  loadGLTF: vi.fn(),
  disposeGltf: vi.fn(),
}));
vi.mock('../../common/modelLoader', () => ({ loadGLTF }));
vi.mock('../../common/modelObject', () => ({ disposeGltf }));
vi.mock('../../common/gameOptions', () => ({ GameOptions: { renderDistance: 0 } }));
vi.mock('../../common/mapObjectLights', () => ({ MapObjectLights: { attach: () => null } }));
vi.mock('../../common/blendMeshes', () => ({ blendMeshFor: () => -1 }));
vi.mock('../../common/mapPlayerNetClassToModelClass', () => ({}));
vi.mock('../../libs/babylon/exports', () => ({ Vector3: { Zero: () => ({}) } }));

function setup(count: number) {
  const order: number[] = [];
  class Model {
    Ready = true;
    async init(_: unknown, entity: { id: number }) {
      order.push(entity.id);
    }
    updateLocation() {}
    dispose() {}
    load = vi.fn();
  }
  const hero = { x: 0, z: 0 };
  const world = Object.assign(new ECSWorld<any>(), {
    terrain: {}, scene: { isDisposed: false },
    playerEntity: { transform: { pos: hero } },
  });
  const entities = Array.from({ length: count }, (_, id) =>
    world.add({
      id, modelFactory: Model, worldIndex: 0, modelFilePath: 'prop.glb',
      transform: { pos: { x: (id * 7) % 17, z: 0 }, rot: {}, scale: 1 },
      visibility: { state: id % 3 ? 'visible' : 'nearby', lastChecked: 0 },
    })
  );
  const tick = ModelLoaderSystem(world as unknown as World).update!;
  return { tick, order, entities, world, hero };
}

it('matches stable distance sorting at warp, on movement and on the final partial frame', () => {
  const { tick, order, world, hero } = setup(511);
  const query = world.with('modelFactory', 'worldIndex', 'transform', 'visibility');
  const score = (e: any) => (e.transform.pos.x - hero.x) ** 2 +
    (e.visibility.state === 'nearby' ? 1e6 : 0);
  while (order.length < 511) {
    hero.x++;
    const pending = [...query].filter(e => !e.modelObject);
    if (pending.length > 24) pending.sort((a, b) => score(a) - score(b));
    const start = order.length;
    tick(0);
    expect(order.slice(start)).toEqual(pending.slice(0, 24).map(e => e.id));
  }
});

it.each(['replace', 'remove', 'dispose scene'])('disposes stale GLTF instances after %s', async action => {
  const { tick, entities: [entity], world } = setup(1);
  let finish!: (value: unknown) => void;
  loadGLTF.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  tick(0);
  entity.modelObject.Ready = false;
  await Promise.resolve();
  const old = entity.modelObject;
  if (action === 'replace') {
    entity.visibility.state = 'hidden';
    tick(0);
    entity.visibility.state = 'visible';
    tick(0);
    expect(entity.modelObject).not.toBe(old);
  } else if (action === 'dispose scene') {
    world.scene.isDisposed = true;
  } else {
    world.remove(entity);
  }
  const stale = { action };
  finish(stale);
  await Promise.resolve();
  expect(disposeGltf).toHaveBeenCalledWith(stale);
  expect(entity.modelObject.load).not.toHaveBeenCalled();
});

it('keeps both distance boundaries inclusive and respects the sweep cadence', () => {
  const { entities, world, hero } = setup(3);
  const tick = CalculateVisibilitySystem(world as unknown as World).update!;
  [32, 40, 41].forEach((x, i) => { entities[i].transform.pos.x = x; });
  tick(0);
  expect(entities.map(e => e.visibility.state)).toEqual(['visible', 'nearby', 'hidden']);
  hero.x = 41;
  tick(0.5);
  expect(entities[2].visibility.state).toBe('hidden');
  tick(0.5);
  expect(entities[2].visibility.state).toBe('visible');
});
