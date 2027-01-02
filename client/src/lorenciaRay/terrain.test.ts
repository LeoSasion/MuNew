import { describe, expect, it } from 'vitest';
import { splatTerrain, tileAxis, type TerrainAtlas } from './terrain';
import { flagstone } from './flagstone';
import { coverage } from './moor';

const quad = (x: number, y: number) =>
  new Float32Array([x, y, x + 1, y, x + 1, y + 1, x, y + 1]).map((c) => c / 256);
const tile = (value: number) => ({
  width: 1,
  height: 1,
  data: new Uint8ClampedArray([value, value, value, 255]),
});
function ground() {
  const layers = new Int16Array(256 * 256 * 8);
  layers.fill(-1);
  const colours = new Float32Array(256 * 256 * 16);
  return { layers, colours, tiles: [tile(0), tile(255), tile(120)], waterU: 0 };
}

describe('Lorencia ground material', () => {
  it('retains the 0-2 diagonal, the UV origin and padding around an interior crop', () => {
    const g = ground(),
      index = 131 * 256 + 135;
    g.layers[index * 8] = 0;
    g.layers[index * 8 + 1] = 1;
    g.colours[index * 16 + 7] = 1;
    const uv = quad(135, 131);
    const { uvs, rgba, width, height } = splatTerrain(g, uv, false);
    expect(uvs[0]).toBeCloseTo(1 / 3);
    expect(uvs[5]).toBeCloseTo(2 / 3);
    expect(uv).toEqual(quad(135, 131));
    const n = width / 3;
    const read = (x: number, y: number) => rgba[((n + y) * width + n + x) * 4];
    expect(height).toEqual(width);
    expect(read(n * 0.75, n * 0.25)).toBe(128);
    expect(read(n * 0.25, n * 0.75)).toBe(0);
    expect(read(n / 2, n / 2)).toBe(0);
  });

  it('keeps both looks registered and derives physically bounded maps without a light bake', () => {
    const g = ground();
    g.layers[0] = 2;
    const uv = quad(0, 0);
    const basic = splatTerrain(g, uv, false),
      rich = splatTerrain(g, uv, true);
    expect(rich.uvs).toEqual(basic.uvs);
    expect(rich.rgba.every((v, i) => basic.rgba[i] === v)).toBe(true);
    expect(Array.from(rich.rgba.subarray(0, 4))).toEqual([120, 120, 120, 255]);
    expect(Array.from(rich.normal!.subarray(0, 4))).toEqual([128, 128, 255, 255]);
    expect(basic.normal).toBeUndefined();
    expect(rich.orm![1]).toBeGreaterThan(48);
    expect(rich.orm![1]).toBeLessThan(175);
    expect(rich.orm![2]).toBe(0);
    expect(rich.orm![3]).toBe(255);
  });

  it('cannot mistake a world-space coordinate for a source UV', () => {
    expect(() => splatTerrain(ground(), quad(256, 100), false)).toThrow(/UV crop/);
  });

  it('preserves the plaza grid and confines dampness to the detailed version', () => {
    const g = ground();
    g.layers.fill(3);
    g.tiles.push(tile(120));
    const uv = quad(134, 130);
    const basic = splatTerrain(g, uv, false);
    const rich = splatTerrain(g, uv, true);
    const n = basic.width / 3;
    const seam = (n * 1.5 * basic.width + n) * 4;
    const slab = seam + 2 * n;
    expect(rich.orm![seam]).toBeLessThan(rich.orm![slab]);
    expect(rich.orm![slab + 1]).toBeGreaterThan(75);
    expect(rich.orm![slab + 1]).toBeLessThan(185);
    expect(basic.rgba[seam]).toBe(120);
    expect(rich.rgba[seam]).toBeLessThan(basic.rgba[seam]);
    expect(rich.normal![seam]).toBeLessThan(128);
  });
});

it('gives the inn more samples without shifting any cell boundary or overflowing the chart', () => {
  for (const [origin, count, focus] of [
    [0, 161, 134.85],
    [125, 131, 132.9],
    [0, 256, 0],
    [123, 2, 180],
  ]) {
    const axis = tileAxis(origin, count, 19, focus);
    expect(axis.size).toBeLessThanOrEqual(4096);
    for (let i = 0; i < count; i++) {
      const x = origin + i;
      const start = Math.round(axis.project(x) * axis.size);
      const end = Math.round(axis.project(x + 1) * axis.size);
      expect(axis.sample(start)).toBeGreaterThan(x);
      expect(axis.sample(end - 1)).toBeLessThan(x + 1);
      expect(end - start).toBe(axis.density(start));
      if (Math.abs(focus - x) < 10) expect(end - start).toBeGreaterThanOrEqual(72);
    }
  }
});

describe('Lorencia world-space surface pass', () => {
  it('preserves the original triangle weights, including the last map cell', () => {
    const g = ground();
    const last = 256 * 256 - 1;
    g.layers[8 * last] = 0;
    g.layers[8 * last + 1] = 1;
    g.colours[16 * last + 7] = 1;
    const uv = quad(255, 255);
    const original = splatTerrain(g, uv, true);
    expect(original.moor).toBeUndefined();
    const atlas = splatTerrain(g, uv, true, [255, 255]);
    const map = atlas.moor!;
    expect(map.length).toBe(6 * 256 * 256);
    expect(map[1]).toBe(255);
    expect(coverage(map, 6 * last, 0.75, 0.25)).toBe(0.5);
    expect(coverage(map, 6 * last, 0.25, 0.75)).toBe(0);
    expect(map.slice(-6)).toEqual(Uint8Array.of(0, 1, 0, 255, 0, 0));
  });

  // Independent flat source channels make unintended material reuse and
  // lighting baked into the old comparison image easy to detect.
  function patch(slot: number, x = 158, z = 135, width = 38): TerrainAtlas {
    const height = 32;
    const map = new Uint8Array(256 * 256 * 6).fill(255);
    for (let i = 0; i < map.length; i += 6) map[i] = slot;
    const fill = (v: number[]) =>
      Uint8Array.from({ length: width * height * 4 }, (_, i) => v[i % 4]);
    return {
      width,
      height,
      uvs: new Float32Array(0),
      rgba: fill([88, 75, 51, 255]),
      orm: fill([238, 143, 0, 255]),
      normal: fill([128, 128, 255, 255]),
      pavingMask: new Uint8Array(width * height).fill(slot === 3 ? 255 : 0),
      worldX: Float32Array.from({ length: width }, (_, i) => x + (i + 0.5) / 32),
      worldZ: Float32Array.from({ length: height }, (_, i) => z + (i + 0.5) / 32),
      moor: map,
    };
  }

  it('uses all nine S6 slots without painting geometry or mutating the input', () => {
    const roughness = [];
    for (let s = 0; s < 9; s++) {
      const source = patch(s);
      const old = source.rgba.slice();
      const { rgba, orm, normal } = flagstone(source);
      expect(source.rgba.every((v, i) => v === old[i])).toBe(true);
      expect(rgba.some((v, i) => v !== old[i])).toBe(true);
      let sum = 0,
        min = 1,
        max = 1;
      for (let i = 0; i < orm.length; i += 4) {
        const length =
          Math.hypot(normal[i] - 127.5, normal[i + 1] - 127.5, normal[i + 2] - 127.5) / 127.5;
        min = Math.min(min, length);
        max = Math.max(max, length);
        sum += orm[i + 1];
      }
      expect(min).toBeGreaterThan(0.99);
      expect(max).toBeLessThan(1.01);
      expect(orm.every((v, i) => (i % 4 === 2 ? v === 0 : i % 4 === 3 ? v === 255 : v > 0))).toBe(
        true
      );
      roughness.push((4 * sum) / orm.length);
    }
    expect(roughness[5]).toBeLessThan(60);
    expect(roughness[5]).toBeLessThan(roughness[2]);
    expect(roughness[2]).toBeLessThan(roughness[0]);
  });

  it('keeps ripples and stone joints registered across two independently baked crops', () => {
    for (const slot of [0, 2, 3, 5]) {
      const left = flagstone(patch(slot, 157.5, 135, 64));
      const right = flagstone(patch(slot, 158, 135, 64));
      for (const channel of ['rgba', 'orm', 'normal'] as const) {
        const a = left[channel],
          b = right[channel];
        for (let i = 2; i < 46; i++) {
          const offset = (64 * 12 + i) * 4;
          expect(a.subarray(offset + 64, offset + 68)).toEqual(b.subarray(offset, offset + 4));
        }
      }
    }
  });

  it('mixes a stone-to-water transition once along the authored diagonal', () => {
    const slab = flagstone(patch(3));
    const river = flagstone(patch(5));
    const source = patch(3);
    const k = 6 * (135 * 256 + 158);
    source.moor!.set([3, 5, 0, 255, 0, 0], k);
    const i = source.width * 8 + 24;
    source.pavingMask![i] = 128;
    const blend = flagstone(source);
    for (const channel of ['rgba', 'orm'] as const) {
      for (let j = 4 * i; j < 4 * i + 4; j++) {
        const target = (slab[channel][j] + river[channel][j]) * 0.5;
        expect(Math.abs(blend[channel][j] - target)).toBeLessThan(2);
      }
    }
  });
});
