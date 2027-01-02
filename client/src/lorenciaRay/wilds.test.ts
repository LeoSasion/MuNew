import { describe, expect, it, vi } from 'vitest';
import { forestFloor, woodland, wilds, variations } from './wilds';
import { grow, shoots, rings, type Species } from './wildsFlora';
import { populate, type RayStage, type Draw } from './pipeline';
import type { MeshInput, Renderer, Model, SpawnOptions } from 'raysynapse';
import type { Shot } from './capture';

vi.mock('raysynapse', () => ({}));

function floor(u = 45, v = 90) {
  const positions = [];
  for (let z = v; z < v + 20; z++)
    for (let x = u; x < u + 20; x++) {
      positions.push(x, 1.65, -z, x + 1, 1.65, -z, x + 1, 1.65, -z - 1, x, 1.65, -z - 1);
    }
  return { positions: Float32Array.from(positions), terrain: {} } as Draw;
}
function model(name: string, stride: number, cutout: boolean, x = 50, z = -94) {
  const p = new Float32Array(stride * 3);
  for (let j = 0; j < stride; j++)
    p.set([x + 0.18 * Math.cos(j), 1.65 + (j % 5), z + 0.18 * Math.sin(j)], 3 * j);
  return {
    positions: p,
    indices: Uint32Array.from({ length: stride }, (_, i) => i),
    name,
    surface: { name, character: false, cutout },
  } as Draw;
}

describe('Lorencia woodland', () => {
  it('interpolates either triangle of an isolated tile and rejects holes', () => {
    const p = Float32Array.of(82, 1, -51, 83, 2, -51, 83, 4, -52, 82, 5, -52);
    const ground = forestFloor(p);
    expect(ground(82.75, -51.25)).toBe(2.25);
    expect(ground(82.25, -51.75)).toBe(3.75);
    expect(ground(82.4, -52.1)).toBeUndefined();
    expect(ground(82.4, 51.5)).toBeUndefined();
    p[4] = -10000;
    expect(ground(82.75, -51.25)).toBeUndefined();
  });
  it('replaces only matching pairs on the ground, without moving sources', () => {
    const tree = model('tree_03', 75, false),
      leaf = model('tree_06', 432, true);
    const before = tree.positions.slice();
    const group = [floor(), tree, leaf];
    const { plants, hidden } = woodland(group);
    expect([...hidden].sort()).toEqual([1, 2]);
    expect(plants.map((p) => p.species)).toEqual(['pine']);
    expect((plants[0].transform.position as readonly number[])[1]).toBeCloseTo(1.65);
    expect(plants[0].transform.pickable).toBe(false);
    expect(tree.positions).toEqual(before);
    expect(woodland([leaf, tree, floor()]).plants).toEqual(plants);
    expect(woodland([floor(), tree]).plants).toEqual([]);
    expect(woodland([floor(), tree, model('tree_06', 432, true, 52)]).hidden.size).toBe(0);
    tree.surface!.character = true;
    expect(woodland(group).hidden.size).toBe(0);
  });
  it('uses a hewn end only with a matched camp stump and preserves the seat height', () => {
    const base = model('tree_03', 252, false),
      top = model('tree_04', 18, false);
    for (let i = 1; i < base.positions.length; i += 3)
      base.positions[i] = (base.positions[i] - 1.65) * 0.1 + 1.65;
    for (let i = 1; i < top.positions.length; i += 3) top.positions[i] = 2.05;
    const { plants, hidden } = woodland([floor(), base, top]);
    expect(plants.map((p) => p.species)).toEqual(['stump']);
    expect(hidden.size).toBe(2);
    expect((plants[0].transform.scale as readonly number[])[1] * 0.38).toBeCloseTo(0.4);
    expect(woodland([floor(), base]).plants).toHaveLength(0);
    const { rgba } = rings();
    expect(rgba.every((v, i) => i % 4 !== 3 || v === 255)).toBe(true);
  });
  it('keeps foreign batches, invalid indices, the tavern and NPC meshes', () => {
    const t = model('tree_09', 336, true);
    for (let j = 0; j < t.positions.length; j += 3) t.positions[j + 1] *= 0.28;
    expect(woodland([floor(), t]).hidden.size).toBe(1);
    t.indices[10] = 337;
    expect(woodland([floor(), t]).hidden.size).toBe(0);
    expect(
      woodland([
        floor(120, 122),
        model('tree_03', 75, false, 125, -130),
        model('tree_06', 432, true, 125, -130),
      ]).hidden.size
    ).toBe(0);
    expect(
      woodland([floor(), model('tree_03', 252, false), model('tree_07', 719, true)]).hidden.size
    ).toBe(0);
  });
  it('places short meadow grass only on pure grass, outside the town', () => {
    const map = new Uint8Array(256 * 256 * 6);
    const g = floor();
    g.paving = { moor: map } as NonNullable<Draw['paving']>;
    expect(woodland([g]).plants.length).toBeGreaterThan(0);
    for (let t = 0; t < map.length; t += 6) map[t] = 5;
    expect(woodland([g]).plants).toHaveLength(0);
    map.fill(0);
    for (let t = 0; t < map.length; t += 6) {
      map[t + 1] = 3;
      map.fill(255, t + 2, t + 6);
    }
    expect(woodland([g]).plants).toHaveLength(0);
    map.fill(0);
    const center = floor(120, 121);
    center.paving = g.paving;
    expect(woodland([center]).plants).toHaveLength(0);
  });
  it('breaks up pine foliage into narrow sprays with a clear stem below', () => {
    for (let variant = 0; variant < 3; variant++) {
      const { leaves, wood } = grow('pine', variant);
      expect(leaves.positions.length / 24).toBeGreaterThan(170);
      let widest = 0;
      for (let i = 0; i < leaves.positions.length; i += 6) {
        const p = leaves.positions;
        widest = Math.max(
          widest,
          Math.hypot(p[i] - p[i + 3], p[i + 1] - p[i + 4], p[i + 2] - p[i + 5])
        );
      }
      expect(widest).toBeLessThan(0.59);
      expect(Math.min(...leaves.positions.filter((_, i) => i % 3 === 1))).toBeGreaterThan(0.4);
      expect((leaves.indices.length + wood.indices.length) / 3).toBeLessThan(4000);
    }
  });
  it('gives the needle clusters curved normals and different inclinations across a spray', () => {
    const { leaves } = grow('pine', 0);
    const n = leaves.normals;
    let count = 0;
    for (let j = 0; j < n.length; j += 6) {
      const d = Math.hypot(n[j] - n[j + 3], n[j + 1] - n[j + 4], n[j + 2] - n[j + 5]);
      if (d > 0.25) count++;
    }
    expect(count).toBeGreaterThan((0.85 * n.length) / 6);
    const { rgba, n: size } = shoots('pine');
    const cover = rgba.filter((c, i) => i % 4 === 3 && c > 0).length / (size * size);
    expect(cover).toBeGreaterThan(0.2);
    expect(cover).toBeLessThan(0.34);
  });
  it('varies the cut, girth and root silhouettes of seats without moving them', () => {
    const seats = Array.from({ length: variations.stump }, (_, v) => grow('stump', v));
    const rings = seats.map((s) => s.leaves.positions.slice(-28 * 3));
    expect(new Set(seats.map((s) => s.wood.indices.length)).size).toBe(4);
    for (const cut of rings) {
      const y = cut.filter((_, j) => j % 3 === 1);
      expect(Math.max(...y)).toBeLessThan(0.43);
      expect(Math.min(...y)).toBeGreaterThan(0.28);
    }
  });
  it('joins the oblique saw cut to the actual outer stem ring', () => {
    const { wood, leaves } = grow('stump', 1);
    const points = new Set<string>();
    for (let j = 0; j < wood.positions.length; j += 3)
      points.add(wood.positions.slice(j, j + 3).join());
    const edge = leaves.positions.slice(-28 * 3);
    for (let j = 0; j < edge.length; j += 3)
      expect(points.has(edge.slice(j, j + 3).join())).toBe(true);
    const heights = edge.filter((_, j) => j % 3 === 1);
    expect(Math.max(...heights) - Math.min(...heights)).toBeGreaterThan(0.04);
  });
  it('keeps the understory away from paved and dirt-only cells, even beside trunks', () => {
    const map = new Uint8Array(256 * 256 * 6);
    const g = floor();
    g.paving = { moor: map } as NonNullable<Draw['paving']>;
    const group = [g, model('tree_03', 75, false), model('tree_06', 432, true)];
    for (const material of [1, 2, 5]) {
      map.fill(0);
      for (let k = 0; k < map.length; k += 6) {
        map[k + 1] = material;
        map.fill(255, k + 2, k + 6);
      }
      expect(woodland(group).plants.map((p) => p.species)).toEqual(['pine']);
    }
    map.fill(0);
    for (let j = 0; j < 256; j++) map[6 * (j * 256 + 51)] = 2;
    for (const p of woodland(group).plants) {
      if (p.species === 'pine') continue;
      const x = (p.transform.position as readonly number[])[0];
      const size = (p.transform.scale as readonly number[])[1];
      const width = size * (p.species === 'fern' ? 1.09 : 0.88);
      expect(x + width < 51 || x - width >= 52).toBe(true);
    }
  });
  it('keeps every indexed triangle and UV chart nonsingular across cultivars', () => {
    let bytes = 0;
    for (const species of ['pine', 'oak', 'fern', 'thorn', 'sedge', 'stump'] as Species[]) {
      for (let i = 0; i < variations[species]; i++) {
        for (const b of Object.values(grow(species, i))) {
          const n = b.positions.length / 3;
          bytes += n * 64 + b.indices.length * 4;
          if (
            b.normals.length !== 3 * n ||
            b.uvs.length !== 2 * n ||
            b.colours.length !== 4 * n ||
            !b.colours.every((v) => v >= 0 && v <= 1) ||
            b.indices.length % 3
          )
            throw Error('Malformed plant');
          for (let k = 0; k < 3 * n; k += 3) {
            const l = Math.hypot(b.normals[k], b.normals[k + 1], b.normals[k + 2]);
            if (!(Math.abs(l - 1) < 1e-5)) throw Error('Invalid normal');
          }
          for (let k = 0; k < b.indices.length; k += 3) {
            const a = b.indices[k],
              c = b.indices[k + 1],
              d = b.indices[k + 2];
            const diff = (v: number, j: number) => b.positions[3 * v + j] - b.positions[3 * a + j];
            const cross = (j: number, q: number) =>
              diff(c, j) * diff(d, q) - diff(d, j) * diff(c, q);
            const uv = (v: number, j: number) => b.uvs[2 * v + j] - b.uvs[2 * a + j];
            if (!(Math.hypot(cross(0, 1), cross(1, 2), cross(2, 0)) > 1e-8))
              throw Error('Invalid geometry');
            if (!(Math.abs(uv(c, 0) * uv(d, 1) - uv(c, 1) * uv(d, 0)) > 1e-7))
              throw Error('Invalid UV area');
          }
        }
      }
      if (species !== 'oak' && species !== 'stump') {
        const { n, rgba } = shoots(species);
        let coverage = 0;
        for (let p = 3; p < rgba.length; p += 4) coverage += rgba[p] / 255;
        expect(coverage).toBeGreaterThan(0.05 * n * n);
        expect(coverage).toBeLessThan(0.92 * n * n);
      }
    }
    expect(bytes).toBeLessThan(2_000_000);
  });
  it('keeps live material slots aligned without allocating the original vegetation', async () => {
    const marked = [
      floor(),
      model('tree_03', 75, false),
      model('tree_06', 432, true),
      { name: 'other' } as Draw,
    ];
    const plan = woodland(marked);
    const stage = {
      models: [],
      renderer: { createMesh: vi.fn(({ name }) => ({ name })), spawn: vi.fn() },
    } as unknown as RayStage;
    // Use minimal input meshes here. Texture allocation for hidden draws would also fail in Node.
    const draws = marked.map((m, i) => (i === 0 ? ({ name: 'ground' } as Draw) : m));
    await populate(stage, { draws } as Shot, plan.hidden);
    expect(stage.renderer.createMesh).toHaveBeenCalledTimes(2);
    expect(stage.models.map((m) => m?.name)).toEqual(['ground', undefined, undefined, 'other']);
  });
  it('retires the exact model handles and shares the same prototype for identical seeds', async () => {
    vi.stubGlobal('ImageData', class {});
    try {
      const draws = [floor(), model('tree_03', 75, false), model('tree_06', 432, true)];
      draws.push(...draws.slice(1));
      const models = draws.map(() => ({})),
        objects = [
          { model: {}, visible: true },
          ...models.map((model) => ({ model, visible: true })),
        ];
      const createMesh = vi.fn(() => ({ setTexture: vi.fn() })),
        spawn = vi.fn();
      const r = { objects, createMesh, spawn } as unknown as Renderer;
      const retired = await wilds(r, { draws } as Shot, models as Model[]);
      expect([...retired].sort()).toEqual([1, 2, 3, 4]);
      expect(createMesh).toHaveBeenCalledTimes(2);
      expect(spawn).toHaveBeenCalledTimes(4);
      expect(objects.map((o) => o.visible)).toEqual([true, true, false, false, false, false]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

it('binds the thin leaf map only when the reserved lobe programs are available', async () => {
  vi.stubGlobal('ImageData', class {});
  try {
    const transform = { tint: [0.7, 0.93, 0.72] } satisfies SpawnOptions;
    const wrappedTint: [number, number, number] = [1.1, 1.5, 1.2];
    const fern = { species: 'fern' as const, variant: 0, transform };
    for (const [reserved, refused, missing, expected] of [
      [false, 0, 0, false],
      [true, 0, 0, true],
      [true, 1, 0, false],
      [true, 0, 1, false],
    ] as const) {
      const setTexture = vi.fn();
      const r = {
        objects: [],
        stats: { programs: { refused, missing } },
        createMesh: vi.fn((_mesh: MeshInput) => ({ setTexture })),
        spawn: vi.fn((_model: Model, _options: SpawnOptions) => ({})),
      };
      await wilds(
        r as unknown as Renderer,
        { draws: [] } as unknown as Shot,
        [],
        { hidden: new Set<number>(), plants: [{ ...fern, wrappedTint }, fern] },
        reserved
      );
      expect(setTexture.mock.calls.map((args) => args[2] ?? 'colour')).toEqual(
        expected ? ['colour', 'normal', 'scatter'] : ['colour', 'normal']
      );
      expect(r.createMesh).toHaveBeenCalledTimes(1);
      const mesh = r.createMesh.mock.calls[0][0];
      expect(mesh.indices).toHaveLength(3 * (expected ? 90 : 180));
      expect(mesh.material?.doubleSided).toBe(expected);
      expect(mesh.material?.emissive).toBeUndefined();
      expect(r.spawn).toHaveBeenCalledTimes(2);
      expect(r.spawn.mock.calls[0][1].tint).toEqual(expected ? transform.tint : wrappedTint);
      expect(r.spawn.mock.calls[1][1]).toBe(transform);
      expect(transform.tint).toEqual([0.7, 0.93, 0.72]);
    }
  } finally {
    vi.unstubAllGlobals();
  }
});
