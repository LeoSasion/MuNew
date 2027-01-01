import { expect, it, vi } from 'vitest';
import { partitionGround, type GroundProfile } from './ground';
import { spawnGroundDetail, type GroundDetail } from './detail';
import { tileNormals, variation } from './material';
import { populate, releaseReplaced, type RayStage } from './source';

function strip() {
  const moor = new Uint8Array(256 * 256 * 6).fill(255);
  const positions: number[] = [],
    indices: number[] = [],
    uvs: number[] = [];
  for (const [i, base, overlay] of [
    [0, 7, 255],
    [1, 7, 1],
    [2, 1, 255],
  ]) {
    moor.set([base, overlay], 6 * i);
    positions.push(i, 1, 0, i + 1, 1, 0, i + 1, 1, -1, i, 1, -1);
    uvs.push(i / 3, 0, (i + 1) / 3, 0, (i + 1) / 3, 1, i / 3, 1);
    const k = i * 4;
    indices.push(k, k + 1, k + 2, k + 3, k, k + 2);
  }
  return {
    positions: Float32Array.from(positions),
    normals: Float32Array.from(positions, (_, i) => +(i % 3 === 1)),
    indices: Uint32Array.from(indices),
    paving: { moor, width: 3, height: 1, uvs: Float32Array.from(uvs) },
  };
}
const rgb = new Uint8Array(12).fill(93);
const ridge: GroundProfile = { layers: [7], span: 4, tint: [100, 200, 125] };

it('keeps independent layer, tint and UV rules for each map including transition cells', () => {
  const draw = strip();
  const a = partitionGround(draw, rgb, ridge)!;
  const b = partitionGround(draw, rgb, { layers: [1], span: 8, tint: [200, 100, 125] })!;
  expect(a.floor.positions[0]).toBe(0);
  expect(a.floor.uvs[2]).toBe(0.25);
  expect(b.floor.positions[0]).toBe(2);
  expect(b.floor.uvs[2]).toBe(0.375);
  expect(a.floor.colours?.slice(0, 2)).toEqual(Float32Array.of(1, 0.25));
  expect(b.floor.colours?.slice(0, 2)).toEqual(Float32Array.of(0.25, 1));
  expect(a.land.positions.slice(0, 12)).toEqual(b.land.positions.slice(12, 24));
  expect(partitionGround(draw, rgb, ridge)).toEqual(a);
});

it('does not allocate textures or upload meshes when a profile cannot cover the crop', async () => {
  const device = { createMesh: vi.fn() } as unknown as RayStage['renderer'];
  const draw = strip();
  const makeTexture = vi.fn();
  const profile: GroundDetail = {
    ...ridge,
    detailName: 'test / detail',
    landName: 'test / land',
    makeTexture,
  };
  for (const invalid of [
    { layers: [] },
    { layers: [255] },
    { layers: [6] },
    { span: NaN },
    { span: 0 },
    { tint: [0, 110, 110] as const },
  ]) {
    expect(await spawnGroundDetail(device, draw, rgb, { ...profile, ...invalid })).toBeUndefined();
  }
  expect(makeTexture).not.toHaveBeenCalled();
  expect(device.createMesh).not.toHaveBeenCalled();
});

it('wraps normal samples at the tile boundaries and scales relief in metres', () => {
  const h = Float32Array.of(0, 0, 1, 0, 0, 0, 1, 0, 0);
  const a = tileNormals(h, 3),
    b = tileNormals(h, 6);
  expect(a[0]).toBeGreaterThan(b[0]);
  expect(a[1]).toBeLessThan(b[1]);
  expect(variation(-0.25, 0.5, 7, 5)).toBe(variation(0.75, 1.5, 7, 5));
  expect(() => tileNormals(h, 0)).toThrow();
  expect(() => tileNormals(new Float32Array(5), 1)).toThrow();
});

it('preserves character, terrain and effect slots during both upload and retirement', async () => {
  vi.stubGlobal('ImageData', class {});
  try {
    const mesh = () => ({ setTexture: vi.fn(), unload: vi.fn() });
    const stage = {
      renderer: { createMesh: mesh, spawn: vi.fn() },
      models: [],
    } as unknown as RayStage;
    const plain = {
      character: false,
      blended: false,
      pixels: new Uint8Array(4),
      width: 1,
      height: 1,
    };
    const shot = {
      draws: [
        { surface: plain },
        { surface: { ...plain, character: true } },
        { surface: { ...plain, blended: true } },
        { terrain: { width: 1, height: 1, rgba: plain.pixels } },
      ],
    } as unknown as Parameters<typeof populate>[1];
    const replaced = new Set([0, 1, 2, 3, 99]);
    await populate(stage, shot, replaced);
    expect(stage.models.map(Boolean)).toEqual([false, true, true, true]);
    const model = mesh();
    stage.models[0] = model as unknown as RayStage['models'][number];
    releaseReplaced(stage, shot, replaced);
    releaseReplaced(stage, shot, replaced);
    expect(model.unload).toHaveBeenCalledTimes(1);
    expect(stage.models.map(Boolean)).toEqual([false, true, true, true]);
    for (const m of stage.models.slice(1)) expect(m?.unload).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});

it('binds a road-only remainder once without uploading an empty mesh or rebinding the ground atlas', async () => {
  vi.stubGlobal('ImageData', class {});
  try {
    const d = strip();
    const createMesh = vi.fn((m: { indices: Uint32Array }) => {
      expect(m.indices.length).toBeGreaterThan(0);
      return { setTexture: vi.fn() };
    });
    const spawn = vi.fn();
    const renderer = { createMesh, spawn } as unknown as RayStage['renderer'];
    const maps = { width: 3, height: 1, rgba: rgb, normal: rgb, orm: rgb };
    const tracked = await spawnGroundDetail(
      renderer,
      d,
      rgb,
      {
        ...ridge,
        detailName: 'grass',
        landName: 'floor',
        road: { name: 'edge', setts: 2, slabs: 1, density: 48, maxSide: 256, exclude: () => false },
        makeTexture: () => maps,
      },
      maps
    );
    expect(createMesh).toHaveBeenCalledTimes(2);
    expect(spawn).toHaveBeenCalledTimes(2);
    expect(tracked?.needsAtlas).toBe(false);
    expect(tracked?.model).toBe(spawn.mock.calls[1][0]);
    expect(createMesh.mock.results[1].value.setTexture).toHaveBeenCalledTimes(3);
  } finally {
    vi.unstubAllGlobals();
  }
});
