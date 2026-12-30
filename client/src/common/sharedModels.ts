import { modelPath, modelScope } from './modelPath.ts';
import { dropGearImage, gearImage } from './texturePool.ts';
import { decodeCatalog, localCatalog, localModel, reuseSuffix, type Catalog } from './modelReuse.ts';
import { decodeSized, matchesSha256 } from './sharedCache.ts';
import { type Recipe, bodySize, imageSize, restoreModel, valid } from './modelRecipe.ts';

// Optional local S6 model cache. Keep the original GLB loader, including all
// embedded image names and sampler settings, by restoring its exact input.
const root = './munew-models/';
const previous = new Map<string, Promise<Catalog | undefined>>();
const matchLocal = (path: string) => caches.match(path, { cacheName: 'mu-assets-v1' });

const scope = (() => {
  if (typeof location === 'undefined' || typeof DecompressionStream === 'undefined' ||
      !globalThis.crypto?.subtle) return false;
  return modelScope(new URLSearchParams(location.search));
})();
export const sharedModelsEnabled = !!scope;

const catalogs = new Map<string, Promise<Catalog | null> | number>();
// An isolated prop (for example a preview outside a world) should not pay
// for the whole map index. A second distinct request starts sharing normally.
const firstProps = new Map<string, string>();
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

function catalog(folder: string, entering = false, localOnly = false) {
  const hit = catalogs.get(folder);
  if (typeof hit === 'number') {
    if (!entering && Date.now() < hit) return;
  } else if (hit) return hit;
  firstProps.delete(folder);
  // A normal worker fetch revalidates mutable manifests on the network.
  // Only consult the pre-downloaded copy for incidental pickups and effects.
  const load = localOnly ? localCatalog(matchLocal, root + folder + '.json').then(data => data ?? null)
    : read(folder + '.json').then(decodeCatalog);
  const pending = load.then(data => {
    if (!data) catalogs.delete(folder);
    return data;
  }).catch(() => {
    // Character folders have no map entry event. Allow another attempt
    // after a short cooldown, without retrying once per visible monster.
    catalogs.set(folder, Date.now() + 30000);
    return null;
  });
  catalogs.set(folder, pending);
  return pending;
}

export function warmModelCatalog(world: number) {
  if (scope === true && Number.isSafeInteger(world) && world > 0)
    void catalog('Object' + world, true);
}

// Bound both the cache and decompression. Stop at the declared size even
// when a host replies with a valid but unrelated file.
async function bytes(path: string, size: number, packed: boolean, localOnly: boolean) {
  const response = localOnly ? await matchLocal(root + path) : await read(path);
  if (!response?.ok) throw Error('Missing model chunk');
  return decodeSized(response, size, packed);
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

  async function get(key: string, size: number, localOnly = false) {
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
    const request = bytes(key + (packed ? '.bin' : '.img'), size, packed, localOnly);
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

async function restore(entry: Recipe, localOnly: boolean) {
  const [sha, body, size, parts] = entry;
  const id = typeof body === 'string' ? body : body[0];
  const [source, ...tiles] = await Promise.all([
    bodies.get(id, bodySize(body, size), localOnly),
    ...parts.map(part => typeof part[2] === 'string'
      ? gearImage(part[2], imageSize(part)) ?? images.get(part[2], imageSize(part), localOnly)
      : undefined),
  ] as const);
  const model = restoreModel(entry, source, tiles);
  if (model && await matchesSha256(model, sha)) return model;
  bodies.drop(id, source);
  for (const [i, [, , key]] of parts.entries()) {
    const image = tiles[i];
    if (typeof key === 'string' && image) {
      images.drop(key, image);
      dropGearImage(key, image);
    }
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
    for (const part of parts) {
      const key = part[2];
      if (typeof key !== 'string' || counted.has(key) ||
          (!images.has(key) && !gearImage(key, imageSize(part)))) continue;
      counted.add(key);
      saved += imageSize(part);
    }
    if (extra - saved <= 512) return false;
    // Never bypass a pre-downloaded bundle when working offline.
    if (worker && await matchLocal(root + id + '.bin')) return false;
    return !batch.multiple && !bodies.has(id);
  } finally {
    if (demand.get(id) === batch) demand.delete(id);
  }
}

function priorCatalog(folder: string) {
  let lookup = previous.get(folder);
  if (!lookup) {
    lookup = localCatalog(matchLocal, root + folder + '.json' + reuseSuffix);
    previous.set(folder, lookup);
  }
  return lookup;
}

// Called only for standard map tiles in the outer streaming ring. Do not
// instantiate the model or read external images until the normal near pass.
// A foreground read that catches up shares the in-flight body promise.
export async function primeMapBody(world: number, type: number, current?: () => boolean): Promise<boolean> {
  if (scope !== true || !Number.isSafeInteger(world) || world < 1 ||
      !Number.isSafeInteger(type) || type < 0) return false;
  const folder = 'Object' + world;
  const name = 'Object' + String(type + 1).padStart(2, '0') + '.glb';
  const path = './game-assets/' + folder + '/' + name;
  try {
    const entry = (await catalog(folder))?.[name];
    if (!valid(entry)) return false;
    const [, body, size, parts] = entry;
    if (!parts.some(part => typeof part[2] === 'string' &&
        !images.has(part[2]) && !gearImage(part[2], imageSize(part)))) return false;
    const id = typeof body === 'string' ? body : body[0];
    // A costly bundle is worth requesting only once the loader knows
    // which members are actually needed.
    if (typeof body !== 'string' && body.length === 4 && !bodies.has(id)) return true;
    if (globalThis.navigator?.serviceWorker?.controller && globalThis.caches) {
      if (await matchLocal(path + '.gz') || await matchLocal(path) ||
          (await priorCatalog(folder))?.[name]) return false;
    }
    if (!current || current()) await bodies.get(id, bodySize(body, size));
    return true;
  } catch {
    // A failed speculative read must not force a second speculative request.
    return true;
  }
}

export async function sharedModel(path: string, sidecars = false): Promise<Uint8Array | undefined> {
  const model = sharedModelsEnabled && modelPath(path);
  if (!model || (scope === 'core' && !model.predownloadOnly)) return;
  const { folder, name, predownloadOnly } = model;
  try {
    // A single pickup or effect should never trigger a directory download.
    const worker = !!globalThis.navigator?.serviceWorker?.controller && !!globalThis.caches;
    if (predownloadOnly && !worker) return;
    if (worker && (await matchLocal(path + '.gz') || await matchLocal(path))) return;
    if (sidecars && folder.startsWith('Object') && !catalogs.has(folder) &&
        (!firstProps.has(folder) || firstProps.get(folder) === path)) {
      firstProps.set(folder, path);
      // Let peers in this batch claim the directory. Keep pre-downloaded
      // indexes available offline even if this is the only request.
      const cached = worker ? await matchLocal(root + folder + '.json') : await Promise.resolve();
      if (!cached && !catalogs.has(folder)) return;
    }
    const entry = (await catalog(folder, false, predownloadOnly))?.[name];
    if (!valid(entry)) return;
    if (worker) {
      const old = (await priorCatalog(folder))?.[name];
      if (old) {
        const bytes = await localModel(old, entry, matchLocal);
        if (bytes) return bytes;
      }
    }
    if (!predownloadOnly && sidecars && await singleIsCheaper(path, entry, worker)) return;
    return await restore(entry, predownloadOnly);
  } catch {
    // Missing cache, older host, or damaged file: use normal gzip/GLB.
    return;
  }
}
