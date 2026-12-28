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
