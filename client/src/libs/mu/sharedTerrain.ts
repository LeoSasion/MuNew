// Optional local terrain cache. The five non-tile inputs keep their original
// loader except for the light map, which is itself an OZJ.
import { layerPlan } from './terrainLayers.ts';
import { localGrass } from './localGrass.ts';
import { gameVersion } from '../../version';
import { assetResponse, catalogCache, decodeSized, fetchShared, hasCacheWorker, matchLocal, matchesSha256 } from '../../common/sharedCache.ts';

const root = './munew-terrain/';
const limit = 2 * 1024 * 1024;
const prefix = 16 * 1024;
const options = new URLSearchParams(globalThis.location?.search);
type Tile = [key: string, total: number, sha: string, size: number, head: number, tail: number, worlds: number];
type Catalog = { files: Record<string, Tile>; grass?: [string, string]; layers?: unknown };
const indexes = catalogCache<Catalog>(16);
type Pack = { key: string; size: number; worlds: number; pending: Promise<Uint8Array>; ready: boolean };
const packs = new Map<string, Pack>();
const probes = new Map<string, Promise<Pack | undefined>>();

function enabled() {
  return options.get('sharedTerrain') === '1' && !options.has('nogz') &&
    gameVersion.id === 'season6' && gameVersion.data.assets === './game-assets/' &&
    typeof DecompressionStream !== 'undefined' && !!globalThis.crypto?.subtle;
}

async function read(name: string) {
  const response = await fetchShared(root + name);
  if (!assetResponse(response)) throw Error('Missing terrain cache');
  return response;
}

async function downloadIndex(world: string): Promise<Catalog> {
  const index = await (await read(world + '.json')).json();
  if (!index || typeof index !== 'object' || Array.isArray(index)) throw Error('Invalid terrain index');
  return index;
}

export function terrainPlan(names: string[], pos?: { x: number; y: number }) {
  if (!enabled()) return;
  const world = /^(World[0-9]+)\//.exec(names[0])?.[1];
  if (world) return indexes.get(world, downloadIndex).then(index => layerPlan(names, index?.layers, pos));
}

// Bound retained data to 8 MiB. Drop private packs first, then the
// least widely shared, oldest pack. Don't split an in-flight read.
function trimPacks(newest: Pack) {
  // A light map can finish before the first tiles in its pack. Keep the
  // newest pack through this trim; break other ties by last use.
  let used = newest.size;
  const older = [];
  for (const item of packs.values()) {
    if (!item.ready || item === newest) continue;
    used += item.size;
    older.push(item);
  }
  if (used <= 8 * 1024 * 1024 && older.length < 64) return;
  older.sort((a, b) => a.worlds - b.worlds);
  for (let i = 0; used > 8 * 1024 * 1024 || older.length - i >= 64; i++) {
    packs.delete(older[i].key);
    used -= older[i].size;
  }
}

function pack(key: string, size: number, worlds: number, saved?: Response) {
  const hit = packs.get(key);
  if (hit) {
    packs.delete(key);
    packs.set(key, hit);
    return hit;
  }
  const pending = saved ? decodeSized(saved, size, true) : read(key + '.bin').then(r => decodeSized(r, size, true));
  const item = { key, size, worlds, pending, ready: false };
  packs.set(key, item);
  pending.then(() => {
    item.ready = true;
    trimPacks(item);
  }, () => { if (packs.get(key) === item) packs.delete(key); });
  return item;
}

// Share the local lookup as well as the decode. A full request can still
// start immediately while a partial request checks the worker cache.
function localPack(key: string, size: number, worlds: number) {
  let probe = probes.get(key);
  if (!probe) {
    probe = matchLocal(root + key + '.bin').then(saved =>
      saved && assetResponse(saved) ? pack(key, size, worlds, saved) : packs.get(key)
    ).finally(() => probes.delete(key));
    probes.set(key, probe);
  }
  return probe;
}

async function unpack(world: string, file: string, requested: ReadonlySet<string>) {
  if (hasCacheWorker() && await matchLocal('./game-assets/' + world + '/' + file)) return;
  const files = (await indexes.get(world, downloadIndex))?.files;
  if (!files || !Array.isArray(files[file])) return;
  const [key, total, sha, size, head, tail, worlds] = files[file];
  const first = Math.min(size, prefix);
  if (typeof key !== 'string' || !/^[a-f0-9]{32}$/.test(key) ||
      typeof sha !== 'string' || !/^[a-f0-9]{64}$/.test(sha) ||
      ![total, size, head, tail, worlds].every(Number.isSafeInteger) ||
      worlds < 1 || size < 28 || total > limit || head < 0 || head + first > tail || tail + size - first > total) return;
  // A single-tile pack has no extra bytes to fetch, even when another
  // unrequested filename points to that same tile.
  let cached: Pack | undefined;
  if (size < total && !packs.has(key)) {
    for (const name in files) {
      if (files[name][0] !== key || requested.has(world + '/' + name)) continue;
      if (!hasCacheWorker()) return;
      cached = await localPack(key, total, worlds);
      if (!cached) return;
      break;
    }
  }
  const { pending } = cached ?? pack(key, total, worlds);
  const data = await pending;
  if (data.length !== total) return;
  const out = new Uint8Array(size);
  out.set(data.subarray(head, head + first));
  out.set(data.subarray(tail, tail + size - first), first);
  if (await matchesSha256(out, sha)) return out;
  if (packs.get(key)?.pending === pending) packs.delete(key);
}

// No new request or microtask in the default path.
export function sharedTerrainImage(path: string, requested: ReadonlySet<string>) {
  if (!enabled()) return;
  const match = /^(World[0-9]+)\/((?:Tile\w+|TerrainLight)\.OZJ)$/.exec(path);
  if (match) return unpack(match[1], match[2], requested).catch(() => undefined);
}

export async function getGrassRamp(world: number) {
  if (!Number.isSafeInteger(world) || world < 1 || options.has('nogz') || options.get('originalGrass') === '1' ||
      gameVersion.id !== 'season6' || gameVersion.data.assets !== './game-assets/') return;
  if (!enabled()) return localGrass(world);
  const grass = (await indexes.get('World' + world, downloadIndex))?.grass;
  if (!Array.isArray(grass)) return;
  const [data, sha] = grass;
  if (typeof data !== 'string' || (data.length !== 0 && data.length !== 1024)) return;
  const bytes = Uint8Array.from(atob(data), c => c.charCodeAt(0));
  if (await matchesSha256(bytes, sha)) return bytes;
}
