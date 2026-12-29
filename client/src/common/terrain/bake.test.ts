import { expect, it } from 'vitest';
import { TERRAIN_SIZE as N } from './consts';
import { createTerrainNormal } from './createTerrainNormal';
import { liftBorderVignette } from './borderVignette';
import { parseTerrainLightPacked } from './parseTerrainLight';

it('uses the two original faces at both wrapped map edges', () => {
  const h = new Float32Array(N * N);
  h[0] = 1;
  const n = createTerrainNormal(h);
  const s = 1 / Math.sqrt(3);
  expect(Array.from(n.slice(0, 3))).toEqual([s, s, 1 + s].map(Math.fround));
  expect(Array.from(n.slice(-3))).toEqual([-s, -s, 1 + s].map(Math.fround));
  expect(Array.from(n.slice(3, 6))).toEqual([0, 0, 2]);
});

it('clamps illumination and keeps independent lightmap and output buffers', () => {
  const light = new Float32Array(N * N * 3);
  light.set([-1, .5, 2]);
  const output = parseTerrainLightPacked(light, new Float32Array(N * N));
  expect(Array.from(output.slice(0, 3))).toEqual([0, .5, 1]);
  expect(Array.from(light.slice(0, 3))).toEqual([-1, .5, 2]);
  expect(output.buffer).not.toBe(light.buffer);
});

it('lifts all four edges once and stops at the first settled ring', () => {
  const light = new Float32Array(N * N * 3).fill(1);
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const ring = Math.min(x, y, N - 1 - x, N - 1 - y);
      const o = (y * N + x) * 3;
      if (ring === 0 || ring === 2) light.fill(.25, o, o + 3);
    }
  }
  liftBorderVignette(light);
  for (const t of [0, N - 1, N * N - 1, N * (N - 1), 39 * N, 125 * N - 1]) {
    expect(light[t * 3]).toBe(.75);
  }
  expect(light[(2 * N + 15) * 3]).toBe(.25);
});
