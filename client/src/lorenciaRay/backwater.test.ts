import { expect, it, vi } from 'vitest';
import { capillary, inundated, moat, swells } from './backwater';
import { shingle } from './strand';
import type { Shot } from './capture';
import type { Renderer } from 'raysynapse';

vi.mock('raysynapse', () => ({}));
vi.mock('./pipeline', () => ({ image: (pixels: Uint8Array) => pixels }));

function tile(x: number, z: number, y = 0.225) {
  return [x, y, -z, x + 1, y, -z, x + 1, y, -z - 1, x, y, -z - 1];
}

function channel() {
  const map = new Uint8Array(256 * 256 * 6);
  for (const x of [154, 155, 156, 157]) map.set([5, 255, 0, 0, 0, 0], 6 * (x + 114 * 256));
  const p = Float32Array.from([
    ...tile(155, 114),
    ...tile(152, 114, 1.65),
    ...tile(153, 114, 1.65),
    ...tile(154, 114),
    ...tile(156, 114, 1.65),
  ]);
  return { p, map };
}

it('uses real map addresses for partial terrain, reserving sloping cells and decks', () => {
  const { p, map } = channel();
  const shore = inundated(p, map);
  expect(shore).toEqual([
    { x: 154, z: 114, edge: 14 },
    { x: 155, z: 114, edge: 11 },
  ]);
  const k = (154 + 114 * 256) * 6;
  map.set([3, 5, 255, 255, 255, 255], k);
  expect(inundated(p, map)).toEqual(shore);
  map.set([3, 5, 0, 0, 0, 0], k);
  expect(inundated(p, map)).toEqual([{ x: 155, z: 114, edge: 15 }]);
  p[4] += 0.32;
  expect(inundated(p, map)).toEqual([]);
  expect(inundated(p, map.slice(6))).toEqual([]);
});

it('shares vertices across cells, pins the waterline and animates the interior at an absolute time', () => {
  const { p, map } = channel();
  const { mesh, advance } = swells(inundated(p, map));
  expect(mesh.positions.length / 3).toBe(28);
  expect(mesh.indices.length / 3).toBe(36);
  const atRest = mesh.positions.slice(),
    n0 = mesh.normals.slice(),
    t0 = mesh.uvs.slice();
  advance(0.75);
  expect(mesh.positions).not.toEqual(atRest);
  expect(mesh.normals).not.toEqual(n0);
  expect(mesh.uvs).not.toEqual(t0);
  for (let k = 0; k < mesh.positions.length; k += 3) {
    const [x, y, z] = mesh.positions.subarray(k, k + 3);
    expect(Math.hypot(...mesh.normals.subarray(k, k + 3))).toBeCloseTo(1, 5);
    if (x === 154 || x === 156 || z === -114 || z === -115) expect(y).toBe(atRest[k + 1]);
    else {
      expect(y).toBeGreaterThan(0.23);
      expect(y).toBeLessThan(0.281);
    }
  }
  for (let i = 0; i < mesh.indices.length; i += 3) {
    const [a, b, c] = mesh.indices.subarray(i, i + 3).map((v) => v * 3);
    const q = mesh.positions;
    expect(
      (q[b + 2] - q[a + 2]) * (q[c] - q[a]) - (q[c + 2] - q[a + 2]) * (q[b] - q[a])
    ).toBeGreaterThan(0);
  }
  advance(0);
  expect(mesh.positions).toEqual(atRest);
  expect(mesh.normals).toEqual(n0);
});

it('seats wet rocks below the path and only against actual rising ground', () => {
  const { p, map } = channel();
  const cells = inundated(p, map);
  const rock = shingle(p, cells)!;
  expect(rock.indices.length).toBeGreaterThan(0);
  expect(rock.positions.every((q, i) => i % 3 !== 1 || q < 1.6)).toBe(true);
  expect(rock.colours.every((v) => v >= 0 && v <= 1)).toBe(true);
  expect(shingle(new Float32Array(0), cells)).toBeUndefined();
});

it('updates the same render model without moving terrain or actors, ignores bad deltas', async () => {
  const { p, map } = channel();
  const original = p.slice();
  const reshape = vi.fn(),
    spawn = vi.fn(),
    createMesh = vi.fn(() => ({ reshape, setTexture: vi.fn() }));
  const r = { spawn, createMesh } as unknown as Renderer;
  const draws = [
    { positions: p, paving: { moor: map } },
    { positions: Float32Array.of(1, 2, 3), surface: { character: true } },
  ];
  const tick = await moat(r, { draws } as unknown as Shot);
  expect(createMesh).toHaveBeenCalledTimes(2);
  expect(spawn).toHaveBeenCalledTimes(2);
  for (const dt of [0, NaN, -1, Infinity]) tick!(dt);
  expect(reshape).not.toHaveBeenCalled();
  tick!(1 / 24);
  tick!(1 / 60);
  expect(reshape).toHaveBeenCalledTimes(2);
  expect(createMesh).toHaveBeenCalledTimes(2);
  expect(p).toEqual(original);
  expect(await moat(r, { draws: [] } as unknown as Shot)).toBeUndefined();
});

it('keeps physically distinct ripples and roughness without adding metallic patches', () => {
  const { normal, orm } = capillary();
  expect(normal.some((v, k) => k % 4 === 0 && v > 134)).toBe(true);
  expect(orm.every((v, k) => k % 4 !== 2 || v === 0)).toBe(true);
  expect(orm.some((v, k) => k % 4 === 1 && v < 34)).toBe(true);
});
