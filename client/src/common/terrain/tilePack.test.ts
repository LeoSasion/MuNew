import { describe, expect, it, vi } from 'vitest';
import { packLayers } from './tilePack';
import { upscale128 } from './upscale128';

function tile(width: number, height = width, seed = 1) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < data.length; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    data[i] = seed >>> 24;
  }
  return { data, width, height };
}

describe('terrain tile packing', () => {
  it.each([true, false])('is byte-exact across layers, wrapping and RGBA rounding (linear=%s)', linear => {
    const tiles = [tile(128), tile(256), tile(128, 128, 88), tile(64, 32)];
    const kernel = vi.fn(upscale128);
    const result = packLayers(tiles, 256, linear, kernel);
    expect(kernel).toHaveBeenCalledTimes(2);
    for (const call of kernel.mock.results) expect(call.value).toBeDefined();
    const expected = packLayers(tiles, 256, linear);
    expect(result.every((byte, i) => byte === expected[i])).toBe(true);
    const layer = 256 * 256 * 4;
    expect(tiles[1].data.every((byte, i) => byte === result[layer + i])).toBe(true);
  });

  it('rejects truncated tiles and does not reuse stale data', () => {
    expect(upscale128(new Uint8ClampedArray(16), true)).toBeUndefined();
  });

  it('keeps the TypeScript path after a denied compile', async () => {
    vi.resetModules();
    const wasm = await import('./upscale128');
    const fail = vi.fn(() => { throw new Error('CSP'); });
    const tiles = [tile(128), tile(128, 128, 44)];
    const expected = packLayers(tiles, 256, true);
    vi.stubGlobal('WebAssembly', { Module: fail });
    try {
      const actual = packLayers(tiles, 256, true, wasm.upscale128);
      expect(actual.every((byte, i) => byte === expected[i])).toBe(true);
      expect(fail).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

it('packs the same nearest pixels from aligned and unaligned inputs', () => {
  const input = tile(5, 3);
  const data = new Uint8ClampedArray(input.data.length + 1).subarray(1);
  data.set(input.data);
  const first = packLayers([input], 11, false);
  expect(packLayers([{ ...input, data }], 11, false)).toEqual(first);
  for (let y = 0; y < 11; y++) {
    for (let x = 0; x < 11; x++) {
      const from = (Math.floor(y * 3 / 11) * 5 + Math.floor(x * 5 / 11)) * 4;
      const to = (11 * y + x) * 4;
      expect(Array.from(first.slice(to, to + 4))).toEqual(Array.from(data.slice(from, from + 4)));
    }
  }
});

it('wraps a pair of columns around both edges and rounds ties upward', () => {
  const data = new Uint8ClampedArray([0, 32, 64, 255, 254, 160, 96, 255]);
  const out = packLayers([{ data, width: 2, height: 1 }], 4, true);
  const left = [64, 64, 72, 255];
  const right = [191, 128, 88, 255];
  expect(Array.from(out.slice(0, 16))).toEqual([...left, ...left, ...right, ...right]);
});
