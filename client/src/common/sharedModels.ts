import { decodeSized, matchesSha256 } from './sharedCache.ts';
import { type Recipe, bodySize, restoreModel, valid } from './modelRecipe.ts';

// Optional local S6 model cache. Keep the original GLB loader, including all
// embedded image names and sampler settings, by restoring its exact input.
const root = './munew-models/';
type Catalog = Record<string, unknown>;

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

async function decodeCatalog(response: Response): Promise<Catalog> {
  let value = await response.json();
  if (typeof value?.gzip === 'string') {
    const { size, gzip } = value;
    if (!Number.isSafeInteger(size) || size < 1 || size > 1024 * 1024 || gzip.length > size)
      throw Error('Invalid model catalog size');
    const data = Uint8Array.from(atob(gzip), c => c.charCodeAt(0));
    const json = await decodeSized(new Response(data), size, true);
    value = JSON.parse(new TextDecoder().decode(json));
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('Invalid model catalog');
  return value;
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

  return { get, drop };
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

export async function sharedModel(path: string): Promise<Uint8Array | undefined> {
  const match = /^\.\/game-assets\/(Object[0-9]+|Monster|NPC)\/([^/?#]+\.glb)$/.exec(path);
  if (!match || !sharedModelsEnabled) return;
  try {
    // Preserve the download screen's warmed URLs when its worker is active.
    if (globalThis.navigator?.serviceWorker?.controller && globalThis.caches) {
      const options = { cacheName: 'mu-assets-v1' };
      if (await caches.match(path + '.gz', options) || await caches.match(path, options)) return;
    }
    const entry = (await catalog(match[1]))?.[match[2]];
    if (!valid(entry)) return;
    return await restore(entry);
  } catch {
    // Missing cache, older host, or damaged file: use normal gzip/GLB.
    return;
  }
}
