import { beforeEach, expect, it, vi } from 'vitest';
import type { Scene } from '../babylon/exports';

const io = vi.hoisted(() => ({
  gpu: false, files: vi.fn(), consume: vi.fn(), light: vi.fn(), tiles: vi.fn(), array: vi.fn(), ground: vi.fn(),
  water: vi.fn(), grass: vi.fn(), onDispose: vi.fn(),
}));
vi.mock('../../common/devSeams', () => ({ devQuery: () => io.gpu ? 'gpu' : null }));
vi.mock('../../common/lightingQuality', () => ({ lightingTier: () => null }));
vi.mock('../../common/worldAssets', () => ({ assetWorldNum: () => 1 }));
vi.mock('../../common/terrain/getTilesList', () => ({ getTilesList: () => ['a', 'b'] }));
vi.mock('../../common/utils', () => ({
  createOZJTexture: io.tiles, readOJZBufferAsJPEGBuffer: io.light,
}));
vi.mock('./sharedTerrain', () => ({ terrainPlan: () => undefined }));
vi.mock('./prefetchWorld', () => ({
  terrainFilesFor: io.files, consumeTerrainFile: io.consume,
}));
vi.mock('./terrainParseClient', () => ({
  parseTerrainBulk: async () => ({}), parseTerrainLightOffThread: async () => new Float32Array(),
  parseTerrainLightJpegOffThread: async () => new Float32Array(), buildGroundOffThread: io.ground,
}));
vi.mock('./terrainMaterial', () => ({ USE_TILE_TEXTURE_ARRAY: true, createTerrainMaterial() {} }));
vi.mock('./tileTextureArray', () => ({ createTileTextureArray: io.array }));
vi.mock('./terrainWater', () => ({
  terrainWaterFor: () => ({}), loadTerrainWaterFlipbook: io.water, createTerrainWaterRuntime() {},
  disposeTerrainWaterFrames: (frames: { dispose(): void }[]) => frames.forEach(f => f.dispose()),
}));
vi.mock('./terrainGrassCards', () => ({ loadGrassCards: io.grass }));
vi.mock('./terrainGrass', () => ({ installGrassField() {} }));
vi.mock('./terrainPick', () => ({ TerrainPicker: class {}, TERRAIN_MESH_PICK: false }));
vi.mock('./terrainHeightMap', () => ({ updateTerrainHeightMap() {} }));
vi.mock('./terrainOverlay', () => ({ terrainOverlaysFor() {} }));
vi.mock('./terrainEdge', () => ({}));
vi.mock('./customGroundMesh', () => ({
  createGroundMesh: () => ({ onDisposeObservable: { addOnce: io.onDispose } }),
}));
vi.mock('../../common/terrainDynamicLight', () => ({ initTerrainDynamicLight() {}, packBakedTerrainLight() {} }));
vi.mock('../../maps', () => ({ maps: { cutoutTileFor() {} } }));
vi.mock('../../consts', () => ({ DEBUG_SHOW_TERRAIN_ATTRIBUTES: false }));
vi.mock('../babylon/exports', () => ({ Vector3: class {} }));

const scene = {} as Scene;
const texture = () => ({ dispose: vi.fn() });
const array = texture(), frame = texture(), ramp = texture(), tile = texture(), light = texture();
beforeEach(() => {
  vi.resetModules();
  vi.resetAllMocks();
  io.gpu = false;
  io.files.mockReturnValue(['att', 'height', 'map', 'light', 'obj', 'a', 'b']);
  io.consume.mockImplementation(() => Promise.resolve(new Uint8Array(32)));
  io.array.mockResolvedValue({ texture: array });
  io.water.mockResolvedValue([frame]);
  io.grass.mockResolvedValue({ ramp });
  io.ground.mockResolvedValue({});
  io.light.mockResolvedValue({ Texture: light, BufferFloat: new Float32Array() });
  io.tiles.mockResolvedValue(tile);
});

it('releases all prepared textures when superseded before installation', async () => {
  const { prepareTerrain, disposePreparedTerrain } = await import('./getTerrainData');
  const data = await prepareTerrain(scene, 0);
  expect(io.tiles).not.toHaveBeenCalled();
  disposePreparedTerrain(data);
  for (const t of [array, frame, ramp]) expect(t.dispose).toHaveBeenCalledTimes(1);
});

it('keeps the grass ramp alive until its terrain is unloaded', async () => {
  const { getTerrainData } = await import('./getTerrainData');
  await getTerrainData({ scene } as Parameters<typeof getTerrainData>[0], 0);
  expect(ramp.dispose).not.toHaveBeenCalled();
  for (const [callback] of io.onDispose.mock.calls) callback();
  expect(ramp.dispose).toHaveBeenCalledTimes(1);
});

it('observes a ground failure while grass is still loading and frees late resources', async () => {
  const { prepareTerrain } = await import('./getTerrainData');
  const failure = new Error('ground');
  io.ground.mockRejectedValue(failure);
  io.grass.mockImplementation(() => new Promise(resolve => setTimeout(() => resolve({ ramp }), 5)));
  await expect(prepareTerrain(scene, 0)).rejects.toBe(failure);
  await new Promise(resolve => setTimeout(resolve, 15));
  for (const t of [array, frame, ramp]) expect(t.dispose).toHaveBeenCalledTimes(1);
});

it('starts geometry without the last tile and cleans up if that download fails', async () => {
  const { prepareTerrain } = await import('./getTerrainData');
  let rejectTile!: (error: Error) => void;
  const last = new Promise<Uint8Array>((_, reject) => { rejectTile = reject; });
  io.consume.mockImplementation((file: string) =>
    file === 'b' ? last : Promise.resolve(new Uint8Array(32)));
  const task = prepareTerrain(scene, 0);
  await vi.waitFor(() => expect(io.ground).toHaveBeenCalledOnce());
  expect(io.array).not.toHaveBeenCalled();
  rejectTile(Error('lost tile'));
  await expect(task).rejects.toThrow('lost tile');
  for (const t of [frame, ramp]) expect(t.dispose).toHaveBeenCalledTimes(1);
});

it('releases finished resources on abort without waiting for a stalled tile', async () => {
  const { prepareTerrain } = await import('./getTerrainData');
  const owner = new AbortController();
  let finish!: (bytes: Uint8Array) => void;
  const last = new Promise<Uint8Array>(resolve => { finish = resolve; });
  io.consume.mockImplementation((file: string) =>
    file === 'b' ? last : Promise.resolve(new Uint8Array(32)));
  const task = prepareTerrain(scene, 0, undefined, owner.signal);
  await vi.waitFor(() => expect(io.ground).toHaveBeenCalledOnce());
  owner.abort();
  for (const t of [frame, ramp]) expect(t.dispose).toHaveBeenCalledOnce();
  finish(new Uint8Array(32));
  await expect(task).rejects.toMatchObject({ name: 'AbortError' });
  expect(io.array).not.toHaveBeenCalled();
  expect(io.tiles).not.toHaveBeenCalled();
  for (const t of [frame, ramp]) expect(t.dispose).toHaveBeenCalledOnce();
});

it('disposes a late array once and never falls back to per-tile textures after cancellation', async () => {
  const { prepareTerrain } = await import('./getTerrainData');
  for (const result of [{ texture: array }, null]) {
    const owner = new AbortController();
    let finish!: (value: typeof result) => void;
    io.array.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const task = prepareTerrain(scene, 0, undefined, owner.signal);
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
    owner.abort();
    finish(result);
    await expect(task).rejects.toMatchObject({ name: 'AbortError' });
  }
  expect(array.dispose).toHaveBeenCalledOnce();
  expect(io.tiles).not.toHaveBeenCalled();
});

it('disposes early tile and grass resources when the light map is malformed', async () => {
  const { prepareTerrain } = await import('./getTerrainData');
  io.consume.mockImplementation(async (file: string) => new Uint8Array(file === 'light' ? 8 : 32));
  await expect(prepareTerrain(scene, 0)).rejects.toThrow('too small');
  expect(io.ground).not.toHaveBeenCalled();
  for (const t of [array, frame, ramp]) expect(t.dispose).toHaveBeenCalledTimes(1);
});

it('releases water if grass fails', async () => {
  const { prepareTerrain } = await import('./getTerrainData');
  io.grass.mockRejectedValue(new Error('grass'));
  await expect(prepareTerrain(scene, 0)).rejects.toThrow('grass');
  expect(frame.dispose).toHaveBeenCalledTimes(1);
});

it('handles a synchronous malformed tile after a valid decode has started', async () => {
  const { prepareTerrain } = await import('./getTerrainData');
  io.array.mockResolvedValue(null);
  io.tiles.mockResolvedValueOnce(tile).mockImplementationOnce(() => { throw new Error('bad tile'); });
  await expect(prepareTerrain(scene, 0)).rejects.toThrow('bad tile');
  expect(tile.dispose).toHaveBeenCalledTimes(1);
});

it('frees GPU light data if tile loading fails', async () => {
  io.gpu = true;
  const { prepareTerrain } = await import('./getTerrainData');
  io.tiles.mockRejectedValueOnce(new Error('tile'));
  await expect(prepareTerrain(scene, 0)).rejects.toThrow('tile');
  for (const t of [tile, light]) expect(t.dispose).toHaveBeenCalledTimes(1);
});

it('frees both tiles if GPU light loading fails', async () => {
  io.gpu = true;
  const { prepareTerrain } = await import('./getTerrainData');
  const second = texture();
  io.tiles.mockResolvedValueOnce(second);
  io.light.mockRejectedValue(new Error('light'));
  await expect(prepareTerrain(scene, 0)).rejects.toThrow('light');
  for (const t of [tile, second]) expect(t.dispose).toHaveBeenCalledTimes(1);
});

it('consumes repeated terrain URLs once but preserves all logical slots', async () => {
  io.files.mockReturnValue(['att', 'height', 'map', 'light', 'obj', 'a', 'b', 'a']);
  io.consume.mockImplementation(async (file: string) => new Uint8Array(32).fill(file.charCodeAt(0)));
  const { prepareTerrain, disposePreparedTerrain } = await import('./getTerrainData');
  const terrain = await prepareTerrain(scene, 0);
  expect(io.consume).toHaveBeenCalledTimes(7);
  const layers: Uint8Array[] = io.array.mock.calls[0][1];
  expect(layers.map(bytes => bytes[0])).toEqual([97, 98, 97]);
  expect(layers[0].buffer).toBe(layers[2].buffer);
  disposePreparedTerrain(terrain);
});
