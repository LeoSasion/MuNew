import { it, expect, vi } from 'vitest';
import { Observable } from '@babylonjs/core/Misc/observable';
import type { Scene, RenderTargetTexture } from '../libs/babylon/exports';
import { driveRenderList } from './renderList';

it('releases the last render driver and leaves a replacement alive on a late release', () => {
  const before = new Observable<Scene>(), after = new Observable<Scene>();
  const dispose = new Observable<RenderTargetTexture>();
  const scene = {
    onBeforeRenderTargetsRenderObservable: before,
    onAfterActiveMeshesEvaluationObservable: after,
    getActiveMeshes: () => ({ data: [{}], length: 1 }),
  } as unknown as Scene;
  const rt = { onDisposeObservable: dispose } as unknown as RenderTargetTexture;
  const old = driveRenderList(scene, rt, () => false);
  expect(driveRenderList(scene, rt, () => true)).toBe(old);
  const predicate = vi.fn(() => true);
  const stop = driveRenderList(scene, rt, predicate, 'active');
  old();
  after.notifyObservers(scene);
  expect(predicate).toHaveBeenCalledOnce();
  expect(rt.renderList).toHaveLength(1);
  dispose.notifyObservers(rt);
  stop();
  expect(rt.renderList).toBeNull();
  expect([after, before, dispose].some(x => x.hasObservers())).toBe(false);
});
