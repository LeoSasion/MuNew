import { expect, it, vi } from 'vitest';
import { lorenciaIvy } from './ivy';
import { woodland, wilds } from './wilds';
import { plantIvy } from '../worldRay/ivy';
import { populate, releaseReplaced, type RayStage } from '../worldRay/source';
import type { Renderer } from 'raysynapse';
import type { Draw } from './pipeline';
import type { Shot } from './capture';

function ivy(y = 1.65, n = 20, gap = 0.004): Draw {
  const positions: number[] = [],
    uvs: number[] = [];
  for (let i = 0; i < n; i++) {
    for (const segment of [1, 2, 0]) {
      for (let j = 0; j < 6; j++) {
        const u = [0, 1, 1, 1, 0, 0][j],
          v = [1, 1, 0, 0, 0, 1][j];
        positions.push(
          140.1 + 0.42 * u,
          y + (1 - v + segment) * 0.042,
          -126.1 - 0.24 * (1 - v + segment) - gap * i
        );
        uvs.push(u, v);
      }
    }
  }
  return {
    name: 'tree_08',
    positions: Float32Array.from(positions),
    indices: Uint32Array.from({ length: positions.length / 3 }, (_, i) => i),
    normals: new Float32Array(positions.length),
    uvs: Float32Array.from(uvs),
    surface: {
      name: 'tree_08',
      character: false,
      emissive: false,
      alpha: 1,
      blended: false,
      cutout: true,
      doubleSided: true,
      cutoff: 0.25,
      width: 32,
      height: 32,
      pixels: new Uint8Array(32 * 32 * 4),
      key: 's6',
    },
  };
}
const ground = () => 1.65;
const floor = {
  positions: Float32Array.from(
    Array.from({ length: 25 }, (_, i) => {
      const x = 138 + (i % 5),
        z = -124 - Math.floor(i / 5);
      return [x, 1.65, z, x + 1, 1.65, z, x + 1, 1.65, z - 1, x, 1.65, z - 1];
    }).flat()
  ),
  terrain: {},
} as Draw;
it('keeps patch placement stable across batching and orients each leaf and stem above terrain', () => {
  const draw = ivy(1.65, 20, 1.2),
    original = draw.positions.slice();
  const a = lorenciaIvy([draw], ground)!;
  const b = lorenciaIvy([ivy(2.2, 20, 1.2), draw], ground)!;
  const m = a.mesh;
  expect(m.positions.length / 3).toBe(5 * 80);
  expect(m.indices.length / 3).toBe(5 * 48);
  expect(m.uvs.length).toBe(5 * 80 * 2);
  expect(m.colours.length).toBe(5 * 80 * 4);
  expect(m.uvs.every((v) => v > 0 && v < 1)).toBe(true);
  expect(m.colours.every((v) => v >= 0 && v <= 1)).toBe(true);
  expect(b.mesh.positions.slice(-m.positions.length)).toEqual(m.positions);
  expect(b.mesh.uvs.slice(-m.uvs.length)).toEqual(m.uvs);
  expect(draw.positions).toEqual(original);
  expect(b.stats).toEqual({ wall: 1, ground: 1, buried: 0 });
  expect(
    b.mesh.positions
      .slice(0, -m.positions.length)
      .filter((_, i) => i % 3 === 1)
      .every((y) => y > 2.19)
  ).toBe(true);
  for (let j = 0; j < m.positions.length; j += 3) {
    expect(Math.hypot(...m.normals.slice(j, j + 3))).toBeCloseTo(1, 6);
    expect(m.normals[j + 1]).toBeGreaterThan(0);
    expect(m.positions[j + 1]).toBeGreaterThan(1.65);
  }
  for (let j = 0; j < m.indices.length; j += 3) {
    const [a, b, c] = m.indices.slice(j, j + 3);
    const v = (k: number, d: number) => m.positions[3 * k + d] - m.positions[3 * a + d];
    expect(v(b, 2) * v(c, 0) - v(b, 0) * v(c, 2)).toBeGreaterThan(0.0001);
  }
});
it('merges coincident roots without losing a suspended patch', () => {
  const clustered = lorenciaIvy([ivy()], ground)!.mesh;
  const pair = lorenciaIvy([ivy(), ivy(2.4)], ground)!.mesh;
  expect(clustered.indices.length).toBeGreaterThanOrEqual(12);
  expect(clustered.indices.length).toBeLessThan(20 * 12);
  const suspended = lorenciaIvy([ivy(2.4)], ground)!.mesh;
  expect(pair.indices.length).toBe(clustered.indices.length + suspended.indices.length);
  expect(clustered.indices.length / 3).toBe(48);
});
it('only discards buried runners when all supporting terrain is known', () => {
  const draw = ivy(-0.1);
  expect(lorenciaIvy([draw], ground)?.mesh.indices).toHaveLength(0);
  expect(lorenciaIvy([draw], (x) => (x === 140 ? undefined : 1.65))?.stats.wall).toBe(1);
  expect(lorenciaIvy([draw], (x) => (x === 140 ? -1 : 1.65))?.stats.wall).toBe(1);
  expect(lorenciaIvy([draw], () => undefined)).toBeUndefined();
});
it('leaves partial, transformed, unrelated or unsupported materials untouched as whole batches', () => {
  const supported = ivy();
  for (const broken of [
    ivy(1.65, 19),
    { ...ivy(), name: 'grass_01' },
    ...[
      { blended: true },
      { character: true },
      { emissive: true },
      { doubleSided: false },
      { cutoff: 0.1 },
      { alpha: 0.8 },
      { width: 64 },
      { pixels: new Uint8Array(0) },
      { name: 'tree_09' },
    ].map((change) => ({ ...ivy(), surface: { ...ivy().surface!, ...change } })),
  ]) {
    expect(lorenciaIvy([broken, supported], ground)?.ids).toEqual([1]);
  }
  for (const change of [
    (d: Draw) => (d.indices[359] = 1),
    (d: Draw) => (d.positions[0] = NaN),
    (d: Draw) => (d.positions[900] += 0.001),
    (d: Draw) => (d.uvs[110] = 0.75),
    (d: Draw) => d.positions.fill(0),
  ]) {
    const broken = ivy();
    change(broken);
    expect(lorenciaIvy([broken], ground)).toBeUndefined();
  }
});
it('preserves source indices and builds one nonpickable batch for both S6 surfaces', async () => {
  vi.stubGlobal('ImageData', class {});
  try {
    const draws = [floor, ivy(), ivy(2.1)],
      plan = woodland(draws);
    expect([...plan.hidden]).toEqual([1, 2]);
    const unload = vi.fn(),
      setTexture = vi.fn(),
      spawn = vi.fn();
    const createMesh = vi.fn(() => ({ unload, setTexture }));
    const stage = {
      renderer: { createMesh, spawn, objects: [] },
      models: [],
    } as unknown as RayStage;
    await populate(stage, { draws: [{ name: 'ground' } as Draw, ...draws.slice(1)] }, plan.hidden);
    expect(stage.models.slice(1)).toEqual([undefined, undefined]);
    await wilds(stage.renderer, { draws } as Shot, stage.models, plan);
    expect(createMesh).toHaveBeenCalledTimes(2);
    expect(spawn.mock.calls[1][1].pickable).toBe(false);
    expect(setTexture.mock.calls.map((v) => v[2] ?? 'colour')).toEqual([
      'colour',
      'normal',
      'surface',
    ]);
    const old = [{ unload: vi.fn() }, { unload: vi.fn() }, { unload: vi.fn() }];
    const stage2 = { models: old.slice() } as unknown as RayStage;
    releaseReplaced(stage2, { draws }, plan.hidden);
    expect(old.map((m) => m.unload.mock.calls.length)).toEqual([0, 1, 1]);
    expect(stage2.models[0]).toBe(old[0]);
  } finally {
    vi.unstubAllGlobals();
  }
});
it('unloads a failed upload and never spawns partial ivy', async () => {
  vi.stubGlobal('ImageData', class {});
  try {
    const unload = vi.fn(),
      spawn = vi.fn(),
      setTexture = vi
        .fn()
        .mockResolvedValueOnce(undefined)
        .mockRejectedValueOnce(Error('texture upload'));
    const r = { createMesh: () => ({ unload, setTexture }), spawn } as unknown as Renderer;
    await expect(plantIvy(r, lorenciaIvy([ivy()], ground)!.mesh, 'ivy')).rejects.toThrow(
      'texture upload'
    );
    expect(unload).toHaveBeenCalledTimes(1);
    expect(spawn).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});

it('roots a pair of continuous stems on the outside edge of a static stone lip', () => {
  const rim = {
    name: 'joint',
    positions: Float32Array.of(140, 1.65, -128, 140, 1.65, -125, 139.8, 1.9, -127),
    indices: Uint32Array.of(0, 1, 2),
  } as Draw;
  const a = lorenciaIvy([ivy(), rim], ground)!.mesh;
  const b = lorenciaIvy([ivy(), { ...rim, indices: Uint32Array.of(1, 0, 2) }], ground)!.mesh;
  expect(a.positions).toEqual(b.positions);
  const center = (v: number, k: number) =>
    (a.positions[3 * v + k] + a.positions[3 * v + 3 + k]) * 0.5;
  for (const start of [0, 50]) {
    expect(center(start, 0)).toBeCloseTo(140, 6);
    expect(center(start, 1)).toBeCloseTo(1.659, 6);
    expect(center(start, 2)).toBeCloseTo(center(0, 2), 6);
    expect(center(start + 6, 0)).toBeGreaterThan(140);
  }
  // The second pair of stem vertices is shared across two segments.
  expect(a.indices.slice(6, 12)).toEqual([0, 1, 7, 0, 7, 6]);
  expect(a.indices.slice(24, 30)).toEqual([6, 7, 17, 6, 17, 16]);
  const bare = lorenciaIvy([ivy()], ground)!.mesh;
  for (const surface of [{ character: true }, { blended: true }]) {
    const hidden = lorenciaIvy(
      [ivy(), { ...rim, surface: { ...ivy().surface!, ...surface } }],
      ground
    )!.mesh;
    expect(hidden.positions).toEqual(bare.positions);
  }
  expect(lorenciaIvy([ivy(), rim], (x) => (x === 140 ? undefined : 1.65))?.mesh.positions).toEqual(
    bare.positions
  );
});

it('retains the original if a new shoot leaves the known terrain', () => {
  expect(lorenciaIvy([ivy()], (x, z) => (z > -126.09 ? undefined : 1.65))).toBeUndefined();
});
