import { expect, it } from 'vitest';
import { Plane } from '../libs/babylon/exports';
import type { Scene } from '../libs/babylon/exports';
import { FrustumSnapshot } from './frustumSnapshot';
import { filterSceneMeshes } from './sceneCandidates';

it('detects in-place plane changes smaller than float32 precision', () => {
  const p = Array.from({ length: 6 }, () => new Plane(1, 1, 1, 1));
  const view = new FrustumSnapshot();
  expect(view.unchanged(p)).toBe(false);
  expect(view.unchanged(p)).toBe(true);
  for (const plane of p) {
    for (const key of ['x', 'y', 'z'] as const) {
      plane.normal[key] += 1e-10;
      expect(view.unchanged(p)).toBe(false);
    }
    plane.d += 1e-10;
    expect(view.unchanged(p)).toBe(false);
    expect(view.unchanged(p)).toBe(true);
  }
});

it('rechecks replacement arrays, disabled meshes and moving frusta on a cached view', () => {
  const planes = Array.from({ length: 6 }, () => new Plane(-1, 0, 0, 1));
  let on = true;
  const mesh = {
    metadata: { propBatch: true, placementBounds: new Float32Array([5,0,0,6,1,1]) },
    isWorldMatrixFrozen: true, isEnabled: () => on,
    getBoundingInfo: () => ({boundingSphere: {isInFrustum: () => true}}),
  };
  const scene = {
    frustumPlanes: planes, getActiveMeshCandidates: () => ({data:[mesh],length:1}),
  } as unknown as Scene;
  filterSceneMeshes(scene);
  const count = () => scene.getActiveMeshCandidates().length;
  expect([count(),count(),count()]).toEqual([0,0,0]);
  mesh.metadata.placementBounds = new Float32Array([0,0,0,1,1,1]);
  expect(count()).toBe(1);
  on = false;
  expect(count()).toBe(0);
  planes[3].d = -3;
  count();
  on = true;
  expect([count(),count()]).toEqual([0,0]);
  planes[3].d = 1;
  expect(count()).toBe(1);
});
