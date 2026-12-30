// Optional local terrain cache. The five non-tile inputs keep their original
// loader except for the light map, which is itself an OZJ.
import { layerPlan } from './terrainLayers.ts';
import { localGrass } from './localGrass.ts';
import { gameVersion } from '../../version';
import { decodeSized, matchesSha256 } from '../../common/sharedCache.ts';

const root = './munew-terrain/';
const limit = 2 * 1024 * 1024;
const prefix = 16 * 1024;
const options = new URLSearchParams(globalThis.location?.search);
type Tile = [key: string, total: number, sha: string, size: number, head: number, tail: number, worlds: number];
type Catalog = { files: Record<string, Tile>; grass?: [string, string]; layers?: unknown };
const indexes = new Map<string, Promise<Catalog | undefined>>();
type Pack = { size: number; worlds: number; pending: Promise<Uint8Array>; ready: boolean };
const packs = new Map<string, Pack>();

function enabled() {
  return options.get('sharedTerrain') === '1' && !options.has('nogz') &&
    gameVersion.id === 'season6' && gameVersion.data.assets === './game-assets/' &&
    typeof DecompressionStream !== 'undefined' && !!globalThis.crypto?.subtle;
}

async function read(name: string) {
  const response = await fetch(root + name, {
    cache: name.endsWith('.json') ? 'no-cache' : 'default',
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok || !response.body || response.headers.get('content-type')?.includes('text/html'))
    throw Error('Missing terrain cache');
  return response;
}

function catalog(world: string) {
  let pending = indexes.get(world);
  if (!pending) {
    pending = read(world + '.json').then(r => r.json() as Promise<Catalog>).catch(() => undefined);
    indexes.set(world, pending);
  }
  return pending;
}

export function terrainPlan(names: string[], pos?: { x: number; y: number }) {
  if (!enabled()) return;
  const world = /^(World[0-9]+)\//.exec(names[0])?.[1];
  if (world) return catalog(world).then(index => layerPlan(names, index?.layers, pos));
}

// Bound retained data to 8 MiB. Drop private packs first, then the
// least widely shared, oldest pack. Don't split an in-flight read.
function trimPacks(newest: Pack) {
  let used = 0;
  const ready = [];
  for (const [name, item] of packs) {
    if (!item.ready) continue;
    used += item.size;
    // The light map can finish before the next three hints reach tiles in
    // this same pack. Don't immediately evict the newly completed read.
    ready.push({ name, item, priority: item === newest ? Infinity : item.worlds });
  }
  if (used <= 8 * 1024 * 1024 && ready.length <= 64) return;
  ready.sort((a, b) => a.priority - b.priority);
  for (let i = 0; i < ready.length && (used > 8 * 1024 * 1024 || ready.length - i > 64); i++) {
    packs.delete(ready[i].name);
    used -= ready[i].item.size;
  }
}

function pack(key: string, size: number, worlds: number) {
  const hit = packs.get(key);
  if (hit) {
    packs.delete(key);
    packs.set(key, hit);
    return hit.pending;
  }
  const pending = read(key + '.bin').then(r => decodeSized(r, size, true));
  const item = { size, worlds, pending, ready: false };
  packs.set(key, item);
  pending.then(() => {
    item.ready = true;
    trimPacks(item);
  }, () => { if (packs.get(key) === item) packs.delete(key); });
  return pending;
}

async function unpack(world: string, file: string, requested: ReadonlySet<string>) {
  if (globalThis.navigator?.serviceWorker?.controller && globalThis.caches &&
      await caches.match('./game-assets/' + world + '/' + file, { cacheName: 'mu-assets-v1' })) return;
  const files = (await catalog(world))?.files;
  if (!files || !Array.isArray(files[file])) return;
  const [key, total, sha, size, head, tail, worlds] = files[file];
  const first = Math.min(size, prefix);
  if (typeof key !== 'string' || !/^[a-f0-9]{32}$/.test(key) ||
      typeof sha !== 'string' || !/^[a-f0-9]{64}$/.test(sha) ||
      ![total, size, head, tail, worlds].every(Number.isSafeInteger) ||
      worlds < 1 || size < 28 || total > limit || head < 0 || head + first > tail || tail + size - first > total) return;
  // A single-tile pack has no extra bytes to fetch, even when another
  // unrequested filename points to that same tile.
  const partial = size < total && Object.entries(files).some(([name, tile]) =>
    tile[0] === key && !requested.has(world + '/' + name));
  let pending: Promise<Uint8Array>;
  if (partial && packs.get(key)?.size !== total) {
    if (!globalThis.navigator?.serviceWorker?.controller || !globalThis.caches) return;
    const saved = await caches.match(root + key + '.bin', { cacheName: 'mu-assets-v1' });
    if (!saved) return;
    pending = decodeSized(saved, total, true);
  } else {
    pending = pack(key, total, worlds);
  }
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
  if (!Number.isSafeInteger(world) || world < 1 || options.has('nogz') ||
      gameVersion.id !== 'season6' || gameVersion.data.assets !== './game-assets/') return;
  if (!enabled()) return localGrass(world);
  const grass = (await catalog('World' + world))?.grass;
  if (!Array.isArray(grass)) return;
  const [data, sha] = grass;
  if (typeof data !== 'string' || (data.length !== 0 && data.length !== 1024)) return;
  const bytes = Uint8Array.from(atob(data), c => c.charCodeAt(0));
  if (await matchesSha256(bytes, sha)) return bytes;
}
