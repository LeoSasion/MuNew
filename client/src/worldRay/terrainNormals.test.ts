import { expect, it } from 'vitest';
import { terrainNormals } from './terrainNormals';

it('shares slope lighting across a tile seam without editing its source or another level', () => {
  const p = new Float32Array([1, 2, -3, 1, 2, -3, 2, 3, -5, 2, 1, -5]);
  const n = new Float32Array([0, 1, 0, 0.8, 0.6, 0, 0, 1, 0, 0.8, 0.6, 0]);
  const joined = terrainNormals(p, n);
  expect(joined.slice(0, 3)).toEqual(joined.slice(3, 6));
  expect(joined[0]).toBeCloseTo(1 / Math.sqrt(5));
  expect(Math.hypot(...joined.slice(0, 3))).toBeCloseTo(1);
  expect(joined.slice(6)).toEqual(n.slice(6));
  expect(n[0]).toBe(0);
});
