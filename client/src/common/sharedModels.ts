import { decodeCatalog, localCatalog, localModel, reuseSuffix, type Catalog } from './modelReuse.ts';
import { decodeSized, matchesSha256 } from './sharedCache.ts';
import { type Recipe, bodySize, restoreModel, valid } from './modelRecipe.ts';

// Optional local S6 model cache. Keep the original GLB loader, including all
// embedded image names and sampler settings, by restoring its exact input.
const root = './munew-models/';
const previous = new Map<string, Promise<Catalog | undefined>>();
const matchLocal = (path: string) => caches.match(path, { cacheName: 'mu-assets-v1' });

export const sharedModelsEnabled = (() => {
  if (typeof location === 'undefined' || typeof DecompressionStream === 'undefined' ||
      !globalThis.crypto?.subtle) return false;
  const params = new URLSearchParams(location.search);
  return params.get('sharedModels') === '1' && !params.has('nogz');
})();

const catalogs = new Map<string, Promise<Catalog | null> | number>();
const bodies = chunkCache(6 * 1024 * 1024, true);
const images = chunkCache(8 * 1024 * 1024, false);

async function read(path: string) {
  const response = await fetch(root + path, {
    cache: path.endsWith('.json') ? 'no-cache' : 'default',
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok || !response.body || response.headers.get('content-type')?.includes('text/html'))
    throw Error('Missing model cache entry');
  return response;
}

function catalog(folder: string, entering = false) {
  const hit = catalogs.get(folder);
  if (typeof hit === 'number') {
    if (!entering && Date.now() < hit) return;
  } else if (hit) return hit;
  const pending = read(folder + '.json').then(decodeCatalog).catch(() => {
    // Character folders have no map entry event. Allow another attempt
    // after a short cooldown, without retrying once per visible monster.
    catalogs.set(folder, Date.now() + 30000);
    return null;
  });
  catalogs.set(folder, pending);
  return pending;
}

export function warmModelCatalog(world: number) {
  if (sharedModelsEnabled && Number.isSafeInteger(world) && world > 0)
    void catalog('Object' + world, true);
}

// Bound both the cache and decompression. Stop at the declared size even
// when a host replies with a valid but unrelated file.
async function bytes(path: string, size: number, packed: boolean) {
  return decodeSized(await read(path), size, packed);
}

// A pending read still has consumers even when a burst of other chunks
// exceeds the retention budget. Evict only completed, least-recently used data.
function chunkCache(limit: number, packed: boolean) {
  const pending = new Map<string, { size: number; bytes: Promise<Uint8Array> }>();
  const ready = new Map<string, Uint8Array>();
  let retained = 0;

  function drop(key: string, data: Uint8Array) {
    // A late failure must not evict a newer, successful retry.
    if (ready.get(key) !== data) return;
    ready.delete(key);
    retained -= data.byteLength;
  }

  async function get(key: string, size: number) {
    const hit = ready.get(key);
    if (hit) {
      if (hit.byteLength !== size) throw Error('Inconsistent model chunk length');
      ready.delete(key);
      ready.set(key, hit);
      return hit;
    }
    const loading = pending.get(key);
    if (loading) {
      if (loading.size !== size) throw Error('Inconsistent model chunk length');
      return loading.bytes;
    }
    const request = bytes(key + (packed ? '.bin' : '.img'), size, packed);
    pending.set(key, { size, bytes: request });
    try {
      const data = await request;
      if (size <= limit) {
        // Also bound bookkeeping for catalogs with unusually small chunks.
        while (retained + size > limit || ready.size >= 512) {
          const [old, value] = ready.entries().next().value!;
          drop(old, value);
        }
        ready.set(key, data);
        retained += size;
      }
      return data;
    } finally {
      pending.delete(key);
    }
  }

  return { get, drop, has: (key: string) => pending.has(key) || ready.has(key) };
}

async function restore(entry: Recipe) {
  const [sha, body, size, parts] = entry;
  const id = typeof body === 'string' ? body : body[0];
  const [source, ...tiles] = await Promise.all([
    bodies.get(id, bodySize(body, size)),
    ...parts.map(([, n, key]) => typeof key === 'string' ? images.get(key, n) : undefined),
  ] as const);
  const model = restoreModel(entry, source, tiles);
  if (model && await matchesSha256(model, sha)) return model;
  bodies.drop(id, source);
  for (const [i, [, , key]] of parts.entries()) {
    const image = tiles[i];
    if (typeof key === 'string' && image) images.drop(key, image);
  }
}

// A bundle can be cheap for the full group but expensive for one prop.
// Coalesce simultaneous consumers without waiting for a future frame.
const demand = new Map<string, { path: string; multiple: boolean }>();

async function singleIsCheaper(path: string, entry: Recipe, worker: boolean) {
  const [, body, , parts] = entry;
  if (typeof body === 'string' || body.length !== 4) return false;
  const id = body[0], extra = body[3]!;
  if (bodies.has(id)) return false;

  const batch = demand.get(id) ?? { path, multiple: false };
  if (batch.path !== path) batch.multiple = true;
  demand.set(id, batch);
  try {
    await Promise.resolve();
    if (batch.multiple || bodies.has(id)) return false;

    let saved = 0;
    const counted = new Set<string>();
    for (const [, size, key] of parts) {
      if (typeof key !== 'string' || counted.has(key) || !images.has(key)) continue;
      counted.add(key);
      saved += size;
    }
    if (extra - saved <= 512) return false;
    // Never bypass a pre-downloaded bundle when working offline.
    if (worker && await matchLocal(root + id + '.bin')) return false;
    return !batch.multiple && !bodies.has(id);
  } finally {
    if (demand.get(id) === batch) demand.delete(id);
  }
}

export async function sharedModel(path: string, sidecars = false): Promise<Uint8Array | undefined> {
  const match = /^\.\/game-assets\/(Object[0-9]+|Monster|NPC)\/([^/?#]+\.glb)$/.exec(path);
  if (!match || !sharedModelsEnabled) return;
  try {
    // Preserve the download screen's warmed URLs when its worker is active.
    const worker = !!globalThis.navigator?.serviceWorker?.controller && !!globalThis.caches;
    if (worker) {
      if (await matchLocal(path + '.gz') || await matchLocal(path)) return;
    }
    const entry = (await catalog(match[1]))?.[match[2]];
    if (!valid(entry)) return;
    if (worker) {
      const folder = match[1];
      let lookup = previous.get(folder);
      if (!lookup) {
        lookup = localCatalog(matchLocal, root + folder + '.json' + reuseSuffix);
        previous.set(folder, lookup);
      }
      const old = (await lookup)?.[match[2]];
      if (old) {
        const bytes = await localModel(old, entry, matchLocal);
        if (bytes) return bytes;
      }
    }
    if (sidecars && await singleIsCheaper(path, entry, worker)) return;
    return await restore(entry);
  } catch {
    // Missing cache, older host, or damaged file: use normal gzip/GLB.
    return;
  }
}
