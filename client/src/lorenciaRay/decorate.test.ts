import { keeperBatch, workwear } from './keeper';
import { proportions } from './proportion';
import type { Draw } from './pipeline';
import { stands } from './lantern';
import { expect, it, vi } from 'vitest';
import { decorate, workshop } from './decorate';
import type { RayStage } from './pipeline';
import { runner } from './runner';
import type { TerrainAtlas } from './terrain';
import { relief } from './finishes';

vi.mock('raysynapse', () => ({}));

it('keeps the indexed batches inside the inn, clear of both doorways and within the measured budget', () => {
  const { b, h } = workshop();
  let vertices = 0,
    indices = 0;
  for (const group of [b, h])
    for (const g of group.batches.values()) {
      const count = g.positions.length / 3;
      expect(g.normals.length).toBe(3 * count);
      expect(g.uvs.length).toBe(2 * count);
      expect(g.indices.length % 3).toBe(0);
      expect(g.indices.every((i) => i >= 0 && i < count && Number.isInteger(i))).toBe(true);
      expect(g.uvs.every(Number.isFinite)).toBe(true);
      expect(g.normals.every(Number.isFinite)).toBe(true);
      vertices += count;
      indices += g.indices.length;
      let outside = 0,
        blocked = 0;
      for (let i = 0; i < g.positions.length; i += 3) {
        const x = g.positions[i],
          y = g.positions[i + 1],
          z = g.positions[i + 2];
        // The existing cask bulges below its stand, down to 1.557 m. Only its hoop may follow it below the floor.
        const hoop = x > 126.0 && x < 127.8 && z < -135.6 && z > -136.95;
        if (!(
          x > 120.5 &&
          x < 129.5 &&
          y >= (hoop ? 1.557 : 1.65 - 1e-5) &&
          y < 4.95 &&
          z > -137.5 &&
          z < -120.5
        ))
          outside++;
        if (x > 128.2 && y < 3.48 && Math.min(Math.abs(z + 124), Math.abs(z + 132)) < 0.93)
          blocked++;
      }
      expect(outside).toBe(0);
      expect(blocked).toBe(0);
    }
  // Runtime vertex/index buffers only. The download budget is verified separately by lorencia-inn-budget.py.
  expect(vertices * 64 + indices * 4).toBeLessThan(8_000_000);
  expect(b.batches.size + h.batches.size).toBeLessThanOrEqual(24);
});
it('removes the pendants from the overhead cutaway and restores them without respawning', async () => {
  let y = 5;
  const objects: { visible: boolean }[] = [];
  const unload = vi.fn(),
    remove = vi.fn();
  const stage = {
    renderer: {
      camera: { position: { toArray: () => [125, y, -125] } },
      addLight: () => ({ remove }),
      createMesh: () => ({ setTexture: async () => {}, unload }),
      spawn: () => {
        const o = { visible: true };
        objects.push(o);
        return o;
      },
    },
  } as unknown as RayStage;
  vi.stubGlobal('ImageData', class {});
  try {
    const d = await decorate(stage);
    const count = objects.length;
    expect(objects.filter((o) => !o.visible)).toHaveLength(5);
    y = 3.05;
    d.tick();
    expect(objects.every((o) => o.visible)).toBe(true);
    y = 7;
    d.tick();
    expect(objects.filter((o) => !o.visible)).toHaveLength(5);
    expect(objects).toHaveLength(count);
    d.dispose();
    expect(remove).toHaveBeenCalledTimes(11);
    expect(unload).toHaveBeenCalledTimes(count);
  } finally {
    vi.unstubAllGlobals();
  }
});
it('weaves inside the aisle only, with opaque rough wool and no metallic pixels', () => {
  const worldX = Float32Array.of(121, 124.4, 127);
  const worldZ = Float32Array.of(123, 127.3, 131);
  const m = {
    rgba: new Uint8Array(36),
    orm: new Uint8Array(36),
    normal: new Uint8Array(36),
  };
  // The ground pass owns alpha. The runner overrides only RGB.
  m.rgba[19] = 255;
  runner(m, { worldX, worldZ, width: 3, height: 3 } as TerrainAtlas);
  expect(m.orm[17]).toBeGreaterThan(200);
  expect(m.orm[18]).toBe(0);
  expect(m.rgba[16]).toBeGreaterThan(0);
  expect(m.rgba[19]).toBe(255);
  for (const a of Object.values(m))
    expect(a.every((n, i) => n === 0 || (i >= 16 && i < 20))).toBe(true);
});
it('uses deterministic small maps with relief and no downloaded textures', () => {
  for (const grain of ['wood', 'hammer', 'weave', 'hide'] as const) {
    const a = relief(grain),
      b = relief(grain);
    expect(a.n).toBeLessThanOrEqual(256);
    expect(a.color.every((v, i) => v === b.color[i])).toBe(true);
    expect(a.normal.some((v, i) => i % 4 === 0 && v < 123)).toBe(true);
  }
});

it('keeps the floor, bar and outdoor placements fixed, and the candle flames registered', () => {
  const sample = (name: string, ...positions: number[]) =>
    proportions({ name, positions: Float32Array.from(positions) } as Draw)!;
  const desk = sample(
    'desk_big',
    122,
    1.65,
    -125,
    122,
    2.516,
    -125,
    124,
    2.704,
    -134.5,
    142,
    2.516,
    -125
  );
  [1.65, 2.41, 2.704, 2.516].forEach((y, i) => expect(desk[i * 3 + 1]).toBeCloseTo(y, 4));
  const seat = sample('bookshelf', 124.5, 2.185, -133.414, 124.5, 1.65, -133.414);
  expect(seat[1] + 0.061 - seat[4]).toBeCloseTo(0.712, 4);
  for (const [i, [x, y, z]] of stands.entries()) {
    for (const name of ['candle', 'candle2'])
      expect(sample(name, x, i < 3 ? 3.467 : 3.217, z)[1]).toBeCloseTo(y, 4);
  }
});

it('fits stock bottles to the bar without rescaling a previously adjusted frame', () => {
  const p = new Float32Array(108 * 3);
  for (let i = 0; i < 108; i++) p.set([123.06, i % 2 ? 3.315 : 2.706, -134.5], 3 * i);
  const d = { name: 'bottle', positions: p } as Draw;
  const before = p.slice();
  const q = proportions(d)!;
  expect(q[1]).toBeCloseTo(2.704, 4);
  expect(q[4] - q[1]).toBeCloseTo(0.335, 3);
  expect(p).toEqual(before);
  expect(proportions(d)).toEqual(q);
  const fragment = p.slice(0, 72);
  expect(proportions({ ...d, positions: fragment })).toEqual(fragment);
});

it('shares the keeper atlas only for identical parts and never overwrites the source texture', () => {
  const key = keeperBatch();
  const surface = {
    name: 'magic_shop01a',
    width: 128,
    height: 128,
    key: 'head',
    pixels: new Uint8Array(128 * 128 * 4).fill(172),
    character: true,
    cutout: false,
    blended: false,
    doubleSided: false,
    cutoff: 0,
    alpha: 1,
    emissive: false,
  };
  const before = surface.pixels.slice();
  expect(key(surface)).toBe('head');
  const body = { ...surface, key: 'upper', pixels: surface.pixels.slice() };
  expect(key(body)).toBe('head');
  expect(key({ ...body, doubleSided: true })).toBe('upper');
  body.pixels[128] = 0;
  expect(key(body)).toBe('upper');
  const dye = workwear(surface)!;
  expect(dye).not.toBe(surface.pixels);
  expect(dye[4 * (128 * 64 + 23)]).not.toBe(172);
  expect(dye.every((n, i) => i % 4 !== 3 || n === before[i])).toBe(true);
  expect(surface.pixels.every((n, i) => n === before[i])).toBe(true);
  expect(workwear({ ...surface, character: false })).toBeUndefined();
  expect(workwear({ ...surface, width: 512 })).toBeUndefined();
});
