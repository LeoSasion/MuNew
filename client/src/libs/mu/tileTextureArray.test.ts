import { beforeEach, expect, it, vi } from 'vitest';
import type { Scene } from '../babylon/exports';
import { packLayers, type TilePixels } from '../../common/terrain/tilePack';
import { createTileTextureArray, liveTileArrays } from './tileTextureArray';

const io = vi.hoisted(() => ({
  decode: vi.fn(), pack: vi.fn(), update: vi.fn(), sample: vi.fn(), create: vi.fn(),
  filter: { sampling: 1, anisotropy: 1 }, sync: () => {},
}));
vi.mock('./terrainJpeg', () => ({ decodeJpegPixels: io.decode }));
vi.mock('./terrainParseClient', () => ({ packTilesOffThread: io.pack }));
vi.mock('../../common/materialQuality', () => ({ textureFiltering: () => io.filter }));
vi.mock('../../common/gameOptions', () => ({
  onGameOptionsChanged: (sync: () => void) => { io.sync = sync; },
}));
vi.mock('../babylon/exports', () => ({
  Constants: { TEXTUREFORMAT_RGBA: 5 },
  Texture: { NEAREST_NEAREST: 1, WRAP_ADDRESSMODE: 1 },
  RawTexture2DArray: class {
    constructor(...args: unknown[]) { io.create(...args); }
    update = io.update;
    updateSamplingMode = io.sample;
    dispose = () => {};
    onDisposeObservable = { add: (fn: () => void) => { this.dispose = fn; } };
  },
}));

function pixels(width: number, seed: number, height = width) {
  const data = Uint8ClampedArray.from({ length: width * height * 4 }, (_, i) => (i + seed) & 255);
  return { width, height, data };
}

const scene = { getEngine: () => ({ webGLVersion: 2 }) } as unknown as Scene;
const a = Uint8Array.of(1, 2, 3);
const duplicate = Uint8Array.of(9, 1, 2, 3, 7).subarray(1, 4);
const b = Uint8Array.of(1, 2, 4);

beforeEach(() => {
  for (const texture of liveTileArrays()) texture.dispose();
  vi.resetAllMocks();
  io.filter = { sampling: 1, anisotropy: 1 };
  io.pack.mockImplementation(async (tiles: TilePixels[], size: number, linear: boolean) =>
    packLayers(tiles, size, linear));
});

it('decodes equal JPEG views once and keeps native-size layers in slot order', async () => {
  const left = pixels(256, 3), right = pixels(256, 4);
  io.decode.mockResolvedValueOnce(left).mockResolvedValueOnce(right);
  const result = await createTileTextureArray(scene, [a, b, duplicate, a]);
  expect(io.decode).toHaveBeenCalledTimes(2);
  expect(io.pack).not.toHaveBeenCalled();
  expect(result?.layers).toBe(4);
  expect(Array.from(result!.scales)).toEqual([64, 64, 64, 64]);
  const data = io.create.mock.calls[0][0] as Uint8Array;
  const expected = packLayers([left, right, left, left], 256, false);
  expect(data.length).toBe(expected.length);
  expect(data.every((byte, i) => byte === expected[i])).toBe(true);
  io.filter = { sampling: 3, anisotropy: 8 };
  io.sync();
  expect(io.sample).toHaveBeenCalledWith(3);
  expect(result!.texture.anisotropicFilteringLevel).toBe(8);
  expect(io.update).not.toHaveBeenCalled();
  result!.texture.dispose();
  io.sync();
  expect(io.sample).toHaveBeenCalledTimes(1);
  expect(liveTileArrays()).toHaveLength(0);
});

it('keeps non-square layers in the worker and repacks on a filtering change', async () => {
  const first = pixels(4, 5), second = pixels(4, 6, 2);
  io.decode.mockResolvedValueOnce(first).mockResolvedValueOnce(second);
  const result = await createTileTextureArray(scene, [a, b, duplicate]);
  expect(io.pack).toHaveBeenCalledWith([first, second, first], 4, false);
  expect(Array.from(result!.scales)).toEqual([4, 2, 4]);
  io.filter = { sampling: 3, anisotropy: 8 };
  io.sync();
  io.sync();
  expect(io.update).toHaveBeenCalledTimes(1);
  expect(io.update).toHaveBeenCalledWith(packLayers([first, second, first], 4, true));
  result!.texture.dispose();
});

it('creates no live array on decode failure and retries on a fresh load', async () => {
  io.decode.mockRejectedValueOnce(new Error('bad JPEG')).mockResolvedValueOnce(pixels(4, 2));
  await expect(createTileTextureArray(scene, [a, duplicate])).rejects.toThrow('bad JPEG');
  expect(io.create).not.toHaveBeenCalled();
  expect(liveTileArrays()).toHaveLength(0);
  const result = await createTileTextureArray(scene, [a, duplicate]);
  expect(io.decode).toHaveBeenCalledTimes(2);
  result!.texture.dispose();
});
