import { describe, expect, it, vi } from 'vitest';
import { dressGardens, gardenPlots } from './gardens';
import { gardenBed } from '../worldRay/gardenBed';
import type { Renderer, Model } from 'raysynapse';
import type { Draw } from './pipeline';
import type { Shot } from './capture';
import { woodland, wilds } from './wilds';
import { Joinery } from '../worldRay/joinery';
import { refit } from './carpentry';

function lip(x: number, t: number, u: number, v: number, h = 1.877) {
  return [x, h, -t, u, h, -v, x, h - 0.226, -t];
}
const ends = [...lip(135.13, 132.13, 136.87, 132.13), ...lip(136.87, 134.87, 135.13, 134.87)];
const sides = [
  ...lip(135.13, 132.13, 135.13, 133),
  ...lip(135.13, 134, 135.13, 134.87),
  ...lip(136.87, 134.87, 136.87, 132.13),
];
const missing = lip(135.13, 133, 135.13, 134);
const draw = (positions: number[]) => ({ name: 'joint', positions: Float32Array.from(positions) });
const complete = [draw(ends), draw(sides), { ...draw(missing), indices: Uint16Array.of(2, 1, 0) }];
describe('Lorencia gardens', () => {
  it('requires the actual edges even across several batches', () => {
    expect(gardenPlots(complete).map((x) => x.name)).toEqual(['south']);
    const rest = [draw(ends), draw(sides)];
    for (const alternative of [
      draw(lip(135.13, 133, 135.13, 134, -1.573)),
      { ...draw(missing), name: 'well' },
      { ...draw(missing), surface: { character: true } },
      { ...draw(missing), surface: { blended: true } },
      { ...draw(missing), terrain: {} },
      draw([...lip(135.13, 133, 135.13, 133.41), ...lip(135.13, 133.61, 135.13, 134)]),
    ])
      expect(gardenPlots([...rest, alternative])).toEqual([]);
  });
  it('keeps the legacy flower border only for a partially captured bed', () => {
    const draws = complete as unknown as Draw[];
    const full = new Joinery();
    refit(full, draws);
    expect(full.batches.size).toBe(0);
    const cropped = new Joinery();
    refit(cropped, draws.slice(0, 2));
    expect(cropped.batches.size).toBeGreaterThan(0);
  });
  it('uses the whole canopy for clearance and keeps the mud away from an open edge', () => {
    const [south] = gardenPlots(complete);
    const bed = { ...south, closed: false, clearance: [[136, -133.2, 0.44] as const] };
    const { plants, soil } = gardenBed(bed);
    expect(plants.length).toBeGreaterThan(2);
    expect(gardenBed(bed).plants).toEqual(plants);
    for (const p of plants) {
      expect(Math.hypot(p.x - 136, p.z + 133.2)).toBeGreaterThanOrEqual(0.44 + p.radius);
      expect(p.y).toBeGreaterThan(bed.level);
    }
    expect(soil.positions[1]).toBeLessThan(bed.level);
    expect(soil.colours.every((v) => Number.isFinite(v) && v >= 0 && v <= 1)).toBe(true);
    for (let i = 0; i < soil.indices.length; i += 3) {
      const [a, b, c] = soil.indices.slice(i, i + 3).map((k) => k * 3),
        p = soil.positions;
      if (!((p[b + 2] - p[a + 2]) * (p[c] - p[a]) > (p[b] - p[a]) * (p[c + 2] - p[a + 2])))
        throw Error('flipped soil face');
    }
  });
  it('keeps the original scene intact when an upload fails', async () => {
    vi.stubGlobal('ImageData', class {});
    const unload = vi.fn(),
      spawn = vi.fn();
    let uploads = 0;
    const createMesh = vi.fn(() => ({
      unload,
      async setTexture() {
        if (++uploads === 5) throw Error('missing ORM');
      },
    }));
    const renderer = { createMesh, spawn };
    try {
      expect((await dressGardens({ renderer }, { draws: [] })).stats.plots).toBe(0);
      expect(createMesh).not.toHaveBeenCalled();
      await expect(dressGardens({ renderer }, { draws: complete })).rejects.toThrow('missing ORM');
      expect(spawn).not.toHaveBeenCalled();
      expect(unload).toHaveBeenCalledTimes(2);
    } finally {
      vi.unstubAllGlobals();
    }
  }, 30000);
});
it('shares the atlas across all plant instances and disposes each model once', async () => {
  vi.stubGlobal('ImageData', class {});
  const unload = vi.fn(),
    spawn = vi.fn(),
    texture = vi.fn(async (_name: string, _data: ImageData, _slot: string) => {});
  const createMesh = vi.fn(() => ({ unload, setTexture: texture }));
  try {
    const { stats, dispose } = await dressGardens(
      { renderer: { createMesh, spawn } },
      { draws: complete }
    );
    const count = createMesh.mock.calls.length;
    expect(stats.plots).toBe(1);
    expect(stats.bush * stats.tuft * stats.rosette).toBeGreaterThan(0);
    expect(count).toBeLessThanOrEqual(11);
    expect(texture).toHaveBeenCalledTimes(count * 3);
    const colour = texture.mock.calls.slice(6).filter((c) => c[2] === 'colour');
    expect(new Set(colour.map((c) => c[1])).size).toBe(1);
    expect(spawn).toHaveBeenCalledTimes(stats.bush + stats.tuft + stats.rosette + 2);
    expect(spawn.mock.calls.every(([, options]) => options.pickable === false)).toBe(true);
    dispose();
    dispose();
    expect(unload).toHaveBeenCalledTimes(count);
  } finally {
    vi.unstubAllGlobals();
  }
}, 30000);
it('keeps unrelated vegetation and honours the original source slots', async () => {
  const tile = (x: number) => [x, 1.65, -133, x + 1, 1.65, -133, x + 1, 1.65, -134, x, 1.65, -134];
  const terrain = { terrain: {}, positions: Float32Array.of(...tile(136), ...tile(138)) };
  const grass = (count: number) => {
    const p = new Float32Array(336 * 3 * count);
    for (let k = 0; k < p.length / 3; k++)
      p.set(
        [136.5 + Math.floor(k / 336) * 2 + 0.2 * Math.cos(k), 1.65 + (k % 3) * 0.29, -133.4],
        k * 3
      );
    return {
      name: 'tree_09',
      positions: p,
      indices: Uint32Array.from({ length: p.length / 3 }, (_, i) => i),
      surface: { cutout: true, character: false },
    };
  };
  const draws = [terrain, ...complete, grass(2)] as unknown as Draw[];
  const plan = woodland(draws);
  expect(plan.plants).toHaveLength(1);
  expect(plan.hidden).toEqual(new Set([4]));
  expect(woodland(draws.filter((_, i) => i !== 3)).plants).toHaveLength(2);
  draws[4] = grass(1) as Draw;
  const covered = woodland(draws);
  expect(covered.plants).toHaveLength(0);
  const models = draws.map(() => ({}) as Model);
  const objects = models.map((model) => ({ model, visible: true }));
  const result = await wilds(
    { objects } as unknown as Renderer,
    { draws } as Shot,
    models,
    covered
  );
  expect(result).toEqual(new Set([4]));
  expect(objects.map((o) => o.visible)).toEqual([true, true, true, true, false]);
});

it('keeps thin-leaf maps off masonry and soil and falls back on refused programs', async () => {
  vi.stubGlobal('ImageData', class {});
  try {
    for (const refused of [0, 1]) {
      const records: {
        name: string;
        material: NonNullable<import('raysynapse').MeshInput['material']>;
        slots: string[];
      }[] = [];
      const { dispose } = await dressGardens(
        {
          lobes: true,
          renderer: {
            stats: { programs: { refused, missing: 0 } },
            createMesh({ name, material }) {
              const slots: string[] = [];
              records.push({ name, material, slots });
              return {
                async setTexture(_n, _d, slot) {
                  slots.push(slot);
                },
                unload() {},
              };
            },
            spawn() {},
          },
        },
        { draws: complete }
      );
      expect(records.length).toBeGreaterThan(2);
      for (const { name, material, slots } of records) {
        const thin = !refused && /^garden (bush|rosette|tuft)/.test(name);
        expect(slots.includes('scatter')).toBe(thin);
        expect(material.doubleSided).toBe(false);
        expect(!!material.lobes?.scatter).toBe(thin);
        expect(material.emissive).toBeUndefined();
      }
      dispose();
    }
  } finally {
    vi.unstubAllGlobals();
  }
}, 30000);
