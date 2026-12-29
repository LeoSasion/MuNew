import { expect, it, vi } from 'vitest';
import { BoundingInfo, Plane, Vector3, type Scene } from '../libs/babylon/exports';
import { anyPlacementVisible, filterSceneMeshes } from './sceneCandidates';
import { boxInView } from './shadowBounds';

it('keeps sphere edits, streamed replacements and reorders visible to a stationary camera', () => {
  const planes = Array.from({ length: 6 }, () => new Plane(-1, 0, 0, 1));
  const data = Array.from({ length: 33 }, () => {
    const info = new BoundingInfo(Vector3.Zero(), Vector3.One());
    return {
      metadata: { propBatch: true, placementBounds: new Float32Array([0, 0, 0, 1, 1, 1]) },
      isWorldMatrixFrozen: true, isEnabled: () => true, getBoundingInfo: () => info,
    };
  });
  const scene = {
    frustumPlanes: planes, getActiveMeshCandidates: () => ({ data, length: data.length }),
  } as unknown as Scene;
  filterSceneMeshes(scene);
  const active = () => scene.getActiveMeshCandidates().data;
  const first = data[0], sphere = first.getBoundingInfo().boundingSphere;
  const count = vi.spyOn(sphere, 'isInFrustum');
  expect(active()).toEqual(data);
  expect(active()).toEqual(data);
  count.mockClear();
  expect(active()).toEqual(data);
  expect(count).not.toHaveBeenCalled();
  sphere.centerWorld.x = 3;
  expect(active()).toEqual(data.slice(1));
  sphere.radiusWorld = 3;
  expect(active()).toEqual(data);
  first.metadata.placementBounds = new Float32Array([2, 0, 0, 3, 1, 1]);
  expect(active()).toEqual(data.slice(1));
  data.reverse();
  expect(active()).toEqual(data.slice(0, -1));
  data.length = 0;
  expect(active()).toEqual([]);
  data.push(first);
  planes[1].d = 3;
  expect(active()).toEqual([]);
  for (const p of planes) p.d = 3;
  expect(active()).toEqual(data);
});

it('agrees with independent box tests after changing the first plane checked', () => {
  const planes = [
    new Plane(1, 0, 0, 1), new Plane(-1, 0, 0, 1), new Plane(0, 1, 0, 1),
    new Plane(0, -1, 0, 1), new Plane(0, 0, 1, 1), new Plane(0, 0, -1, 1),
  ];
  for (const n of [0, 4, 6]) {
    const sides = planes.slice(0, n);
    for (const pad of [0, 0.03]) {
      const boxes = new Float32Array(7 * 6);
      for (let i = 0; i < 7; i++) {
        const p = planes[i % 6].normal;
        const a = i === 6 ? -1.02 : -3;
        const x = a * p.x, y = a * p.y, z = a * p.z;
        boxes.set([x, y, z, x, y, z], i * 6);
        const slice = boxes.subarray(0, (i + 1) * 6);
        let visible = false;
        for (let j = 0; j < slice.length; j += 6) {
          visible ||= boxInView(sides, slice[j], slice[j + 1], slice[j + 2],
            slice[j + 3], slice[j + 4], slice[j + 5], pad);
        }
        expect(anyPlacementVisible(sides, slice, pad)).toBe(visible);
      }
    }
  }
});
