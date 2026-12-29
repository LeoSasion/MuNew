import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { World as Entities } from 'miniplex';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine';
import {
  ArcRotateCamera, Matrix, Mesh, Scene, Vector3, Viewport, type RenderTargetTexture,
} from '../../libs/babylon/exports';
import { onAnyScreenPosition, onScreenPositionFrameEnd } from '../../libs/screenPositionBus';
import { screenProjectionToRef } from '../../common/screenProjection';
import { driveRenderList } from '../../scenes/renderList';
import type { Entity, World } from '../world';
import { CalculateScreenPositionSystem } from './calculateScreenPositionSystem';
import { TerrainGrassSystem } from './terrainGrassSystem';

const field = {
  actorBudget: 4, step: vi.fn(), setCenter: vi.fn(),
  setActors: vi.fn((positions: Vector3[]) => positions.slice()),
};
vi.mock('../../libs/mu/terrainGrass', () => ({ grassFieldForFrame: () => field }));

let engine: NullEngine;
let scene: Scene;
let world: World;
beforeEach(() => {
  vi.clearAllMocks();
  field.actorBudget = 4;
  engine = new NullEngine();
  scene = new Scene(engine);
  scene.activeCamera = new ArcRotateCamera('camera', 0, 1, 10, Vector3.Zero(), scene);
  world = Object.assign(new Entities<Entity>(), {
    scene, terrain: {}, mapIndex: 1, viewport: new Viewport(0, 0, 1, 1),
    mapParent: { position: Vector3.Zero() }, playerEntity: { transform: { pos: Vector3.Zero(), rot: Vector3.Zero(), scale: 1 } },
  }) as unknown as World;
});
afterEach(() => engine.dispose());

it('reuses a projection without changing Babylon coordinates on a viewport change', () => {
  const combined = Matrix.Identity();
  const view = scene.activeCamera!.getViewMatrix().multiply(scene.activeCamera!.getProjectionMatrix());
  for (const v of [new Viewport(4, 9, 517, 231), new Viewport(0, 0, 700, 500)]) {
    screenProjectionToRef(view, v, engine.isNDCHalfZRange, combined);
    for (const p of [Vector3.Zero(), new Vector3(1.3, 4, -2), new Vector3(80, 90, -1)]) {
      const expected = Vector3.ProjectToRef(p, Matrix.IdentityReadOnly, view, v, Vector3.Zero());
      expect(Vector3.TransformCoordinates(p, combined).equals(expected)).toBe(true);
    }
  }
  screenProjectionToRef(Matrix.Identity(), new Viewport(0, 0, 2, 2), true, combined);
  expect(Vector3.TransformCoordinates(new Vector3(0, 0, .25), combined).z).toBe(.25);
});

it('finishes empty frames and defers newly registered anchors during dispatch', () => {
  const update = CalculateScreenPositionSystem(world).update!;
  const add = () => world.add({
    worldIndex: 1, transform: { pos: Vector3.Zero(), rot: Vector3.Zero(), scale: 1 }, screenPosition: { x: 0, y: 0, worldOffsetZ: 1 },
  });
  const end = vi.fn();
  const seen: Entity[] = [];
  const stop = onAnyScreenPosition(e => {
    seen.push(e);
    if (seen.length === 1) add();
    else world.remove(e);
  });
  const cleanup = onScreenPositionFrameEnd(end);
  try {
    update(0);
    const first = add();
    update(0);
    expect(seen).toEqual([first]);
    update(0);
    expect(seen).toHaveLength(2);
    expect(end).toHaveBeenCalledTimes(3);
  } finally { stop(); cleanup(); }
});

it('selects four unique bodies with stable tie order and resets scratch after errors', () => {
  const update = TerrainGrassSystem(world).update!;
  const bodies = [1, 3, -1, 2, 25, -3, 5].map((x, netId) =>
    world.add({ transform: { pos: new Vector3(x, 0, 0), rot: Vector3.Zero(), scale: 1 }, netId, npcType: 1 }));
  const expected = [...world.with('transform', 'netId')].map(e => e.transform.pos)
    .sort((a, b) => Math.abs(a.x) - Math.abs(b.x)).slice(0, 4);
  field.setActors.mockImplementationOnce(() => { throw Error('field disposed'); });
  expect(() => update(0)).toThrow('field disposed');
  update(0);
  expect(field.setActors.mock.results[1].value).toEqual(expected);
  bodies.forEach(e => world.remove(e));
  update(.1);
  expect(field.setActors.mock.results[2].value).toEqual([]);
});

it('keeps streaming simple grass without reading body positions', () => {
  field.actorBudget = 0;
  const update = TerrainGrassSystem(world).update!;
  const transform = { rot: Vector3.Zero(), scale: 1, get pos(): Vector3 { throw Error('unexpected read'); } };
  world.add({ transform, netId: 1 });
  update(0);
  expect(field.setCenter).toHaveBeenCalledOnce();
  expect(field.step).toHaveBeenCalledOnce();
  expect(field.setActors).not.toHaveBeenCalled();
});

it('clears a disabled target, reuses its list and replaces its gate on rehook', () => {
  const mesh = new Mesh('source', scene);
  scene.getActiveMeshes().push(mesh);
  const target = { onDisposeObservable: { addOnce: vi.fn() } } as unknown as RenderTargetTexture;
  const accepts = vi.fn(() => true);
  let on = true;
  const release = driveRenderList(scene, target, accepts, 'active', () => on);
  const tick = () => scene.onAfterActiveMeshesEvaluationObservable.notifyObservers(scene);
  const list = target.renderList;
  tick();
  expect(list).toEqual([mesh]);
  on = false;
  tick();
  expect(list).toHaveLength(0);
  expect(accepts).toHaveBeenCalledOnce();
  expect(driveRenderList(scene, target, accepts, 'active')).toBe(release);
  tick();
  expect(target.renderList).toBe(list);
  expect(list).toEqual([mesh]);
  release();
  tick();
  expect(target.renderList).toBeNull();
  expect(accepts).toHaveBeenCalledTimes(2);
});
