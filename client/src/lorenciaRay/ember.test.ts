import { describe, expect, it, vi } from 'vitest';
import { fittings, flame, hearths } from './hearth';
import { flagstone } from './flagstone';
import { splatTerrain } from './terrain';
import { moonlight } from './ember';
import type { InnLights } from './dusk';
import type { Renderer } from 'raysynapse';
vi.mock('raysynapse', () => ({}));

describe('Lorencia at night', () => {
  it('attaches the four gas sources to the cups, with room to rise', () => {
    expect(hearths).toHaveLength(4);
    const seeds = new Set<number>();
    hearths.forEach(({ at }, i) => {
      const f = flame(i);
      seeds.add(f.seed!);
      const s = f.sources![0],
        a = s.a as readonly number[],
        b = s.b as readonly number[];
      for (let axis = 0; axis < 3; axis++) {
        const bottom = (f.lower as readonly number[])[axis],
          top = (f.upper as readonly number[])[axis];
        expect(Math.min(a[axis], b[axis]) - s.radius!).toBeGreaterThan(bottom);
        expect(Math.max(a[axis], b[axis]) + s.radius!).toBeLessThan(top);
        expect(Math.abs((a[axis] + b[axis]) / 2 - at[axis])).toBeLessThan(0.006);
      }
    });
    expect(seeds.size).toBe(4);
  });
  it('provides nondegenerate indexed metalwork with unit normals', () => {
    for (const b of Object.values(fittings())) {
      expect(b.indices.length % 3).toBe(0);
      expect(b.normals.length).toBe(b.positions.length);
      expect(b.indices.every((i) => i >= 0 && i < b.positions.length / 3)).toBe(true);
      for (let i = 0; i < b.indices.length; i += 3) {
        const offset = (k: number) => b.indices[i + k] * 3;
        const side = (k: number) =>
          [0, 1, 2].map((c) => b.positions[offset(k) + c] - b.positions[offset(0) + c]);
        const [a, d, e] = side(1),
          [f, g, h] = side(2);
        if (Math.hypot(d * h - e * g, e * f - a * h, a * g - d * f) < 1e-10)
          throw Error('Empty fixture triangle');
        const j = offset(0);
        if (Math.abs(Math.hypot(b.normals[j], b.normals[j + 1], b.normals[j + 2]) - 1) > 1e-5)
          throw Error('Invalid normal');
      }
    }
  });
  it('keeps the grass half intact and does not write to the previous photo mode', () => {
    const layers = new Int16Array(8 * 256 * 256).fill(-1),
      colours = new Float32Array(16 * 256 * 256);
    layers[0] = 3;
    const patch = { width: 1, height: 1, data: Uint8ClampedArray.of(147, 126, 81, 255) };
    const uv = Float32Array.of(0, 0, 2 / 256, 0, 2 / 256, 1 / 256, 0, 1 / 256);
    const source = splatTerrain(
      { layers, colours, tiles: [patch, patch, patch, patch], waterU: 0 },
      uv,
      true,
      [0, 0]
    );
    const bytes = source.rgba.slice(),
      a = flagstone(source),
      b = flagstone(source);
    expect(a.rgba.every((v, i) => v === b.rgba[i])).toBe(true);
    expect(source.rgba.every((v, i) => v === bytes[i])).toBe(true);
    expect(a.rgba.some((v, i) => v !== bytes[i])).toBe(true);
    for (const k of ['rgba', 'normal', 'orm'] as const) {
      expect(a[k].every((v, i) => source.pavingMask![i >> 2] !== 0 || v === source[k]![i])).toBe(
        true
      );
    }
  });
  it('uses a valid AO strength and places local fog near the landmarks', async () => {
    const r = {
      setSky: async () => {},
      effects: {
        finish: {},
        fog: { volumes: [] },
        ambientOcclusion: { strength: 0 },
        contactShadows: {},
      },
      lighting: {},
    };
    await moonlight(r as unknown as Renderer, { door: {}, bounce: {} } as InnLights);
    expect(r.effects.ambientOcclusion.strength).toBeLessThanOrEqual(1);
    expect(r.effects.fog.volumes).toHaveLength(8);
    expect(r.effects.fog.volumes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ center: [134, 0.66, -160] }),
        expect.objectContaining({ center: [141, 2.11, -213] }),
        expect.objectContaining({ center: [129.2, 3.6, -132.3] }),
      ])
    );
  });
});

it('keeps campfire sources on visible log piles and away from actors and unloaded placements', async () => {
  const { campfires } = await import('./hearth');
  const fire = { kind: 'fire', position: [63.33, 2.25, -123.01] } as const;
  const pit = { name: 'fire_01', positions: Float32Array.of(63, 1.63, -123, 63.45, 2.04, -123.21) };
  const mock = (draws: object[]) =>
    campfires({
      draws,
      beacons: [
        fire,
        { kind: 'fire', position: [226.5, 3.4, -77.5] },
        { kind: 'street', position: fire.position },
      ],
    } as unknown as import('./capture').Shot);
  expect(mock([])).toHaveLength(0);
  expect(mock([{ ...pit, surface: { character: true } }])).toHaveLength(0);
  const result = mock([pit]);
  expect(result).toHaveLength(1);
  expect(result[0].sources).toHaveLength(2);
  for (const s of result[0].sources!) expect((s.a as readonly number[])[1]).toBeCloseTo(1.936, 3);
});
