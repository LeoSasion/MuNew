import { afterEach, expect, it, vi } from 'vitest';
import type { Scene } from '../libs/babylon/exports';
import { createOZJTexture, readOJZBufferAsJPEGBuffer } from './utils';

const { dispose, readPixels, decode } = vi.hoisted(() => ({
  dispose: vi.fn(), readPixels: vi.fn(), decode: vi.fn(),
}));
vi.mock('./compressedAssets', () => ({}));
vi.mock('./resolveUrlToDataFolder', () => ({}));
vi.mock('../libs/babylon/exports', () => ({
  Texture: class {
    dispose = dispose;
    readPixels = readPixels;
    getSize = () => ({ width: 1, height: 1 });
    onLoadObservable = { addOnce: () => {} };
    constructor(...args: unknown[]) {
      queueMicrotask(() => decode(args[5], args[6]));
    }
  },
}));
const scene = { getEngine: () => ({}) } as Scene;
const bytes = new Uint8Array(32);
afterEach(() => vi.resetAllMocks());

it.each([createOZJTexture, readOJZBufferAsJPEGBuffer])('releases a failed %s decode', async load => {
  decode.mockImplementation((_, fail) => fail?.('bad JPEG'));
  await expect(load(scene, 'a.OZJ', bytes)).rejects.toThrow('bad JPEG');
  expect(dispose).toHaveBeenCalledOnce();
}, 1000);

it('releases the texture when readback fails', async () => {
  decode.mockImplementation(ok => ok?.());
  readPixels.mockRejectedValue(new Error('device lost'));
  await expect(readOJZBufferAsJPEGBuffer(scene, 'a.OZJ', bytes)).rejects.toThrow('device lost');
  expect(dispose).toHaveBeenCalledOnce();
}, 1000);

it('reads the exact RGBA subview and transfers ownership on success', async () => {
  decode.mockImplementation(ok => ok?.());
  readPixels.mockResolvedValue(Uint8Array.of(0, 255, 0, 255, 95, 0).subarray(1, 5));
  const result = await readOJZBufferAsJPEGBuffer(scene, 'a.OZJ', bytes);
  expect([...result.BufferFloat]).toEqual([1, 0, 1]);
  expect(dispose).not.toHaveBeenCalled();
  result.Texture.dispose();
  expect(dispose).toHaveBeenCalledOnce();
}, 1000);
