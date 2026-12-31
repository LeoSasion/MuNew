import { modelPath, modelScope } from './modelPath.ts';
import { dropGearImage, gearImage } from './texturePool.ts';
import { decodeCatalog, localCatalog, localModel, reuseSuffix, type Catalog } from './modelReuse.ts';
import { assetResponse, catalogCache, decodeSized, fetchShared, hasCacheWorker, matchLocal, matchesSha256, recentEntries } from './sharedCache.ts';
import { type Recipe, bodySize, imageSize, restoreModel, valid } from './modelRecipe.ts';

// Optional local S6 model cache. Keep the original GLB loader, including all
// embedded image names and sampler settings, by restoring its exact input.
const root = './munew-models/';
// Six common directories (NPC, Monster and four pickup/effect folders)
// leave room for six recent maps in both the current and previous indexes.
const previous = catalogCache<Catalog>(12);

const scope = (() => {
  if (typeof location === 'undefined' || typeof DecompressionStream === 'undefined' ||
      !globalThis.crypto?.subtle) return false;
  return modelScope(new URLSearchParams(location.search));
})();
export const sharedModelsEnabled = !!scope;

const catalogs = catalogCache<Catalog>(12);
// An isolated prop (for example a preview outside a world) should not pay
// for the whole map index. A second distinct request starts sharing normally.
const firstProps = recentEntries<string>(16);
const bodies = chunkCache(6 * 1024 * 1024, true);
const images = chunkCache(8 * 1024 * 1024, false);

function downloadIndex(folder: string) {
  firstProps.drop(folder);
  return fetchShared(root + folder + '.json').then(decodeCatalog);
}

// A pickup must never trigger a network request for its whole directory.
const savedIndex = (folder: string) => localCatalog(matchLocal, root + folder + '.json');
const savedPrior = async (folder: string) =>
  await localCatalog(matchLocal, root + folder + '.json' + reuseSuffix) ?? {};

export function warmModelCatalog(world: number) {
  if (scope === true && Number.isSafeInteger(world) && world > 0)
    void catalogs.get('Object' + world, downloadIndex, true);
}

// Bound both the cache and decompression. Stop at the declared size even
// when a host replies with a valid but unrelated file.
async function bytes(path: string, size: number, packed: boolean, localOnly: boolean) {
  const response = localOnly ? await matchLocal(root + path) : await fetchShared(root + path);
  if (!response || !assetResponse(response)) throw Error('Missing model chunk');
  return decodeSized(response, size, packed);
}

// A pending read still has consumers even when a burst of other chunks
// exceeds the retention budget. Evict only completed, least-recently used data.
function chunkCache(limit: number, packed: boolean) {
  const pending = new Map<string, { size: number; bytes: Promise<Uint8Array> }>();
  const ready = recentEntries<Uint8Array>(512, limit, data => data.byteLength);

  async function get(key: string, size: number, localOnly = false) {
    const hit = ready.get(key, size);
    if (hit) return hit;
    if (ready.has(key)) throw Error('Inconsistent model chunk length');
    const loading = pending.get(key);
    if (loading) {
      if (loading.size !== size) throw Error('Inconsistent model chunk length');
      return loading.bytes;
    }
    const request = bytes(key + (packed ? '.bin' : '.img'), size, packed, localOnly);
    pending.set(key, { size, bytes: request });
    try {
      const data = await request;
      ready.set(key, data);
      return data;
    } finally {
      pending.delete(key);
    }
  }

  return { get, drop: ready.drop, has: (key: string) => pending.has(key) || ready.has(key) };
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
    const entry = (await catalogs.get(folder, downloadIndex))?.[name];
    if (!valid(entry)) return false;
    const [, body, size, parts] = entry;
    if (!parts.some(part => typeof part[2] === 'string' &&
        !images.has(part[2]) && !gearImage(part[2], imageSize(part)))) return false;
    const id = typeof body === 'string' ? body : body[0];
    // A costly bundle is worth requesting only once the loader knows
    // which members are actually needed.
    if (typeof body !== 'string' && body.length === 4 && !bodies.has(id)) return true;
    if (hasCacheWorker()) {
      if (await matchLocal(path + '.gz') || await matchLocal(path) ||
          (await previous.get(folder, savedPrior))?.[name]) return false;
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
    const worker = hasCacheWorker();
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
    const entry = (await catalogs.get(folder, predownloadOnly ? savedIndex : downloadIndex))?.[name];
    if (!valid(entry)) return;
    if (worker) {
      const old = (await previous.get(folder, savedPrior))?.[name];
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
