// A repack can change every chunk URL without changing one GLB. Keep only
// recipes whose cached inputs still reconstruct the current file exactly.
import { bodySize, imageSize, restoreModel, valid, type Recipe } from './modelRecipe.ts';
import { assetResponse, decodeSized, matchesSha256, readBounded, sha256Hex } from './sharedCache.ts';
import { modelPath } from './modelPath.ts';

export type Catalog = Record<string, unknown>;
type Match = (path: string) => Promise<Response | undefined>;
const limit = 1024 * 1024;
export const reuseSuffix = '?mu-reuse';

export async function decodeCatalog(response: Response): Promise<Catalog> {
  if (!assetResponse(response)) throw Error('Missing model catalog');
  return unpackCatalog(await response.json());
}

function asCatalog(value: unknown): Catalog {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('Invalid model catalog');
  return value as Catalog;
}

async function unpackCatalog(value: unknown): Promise<Catalog> {
  const record = asCatalog(value);
  const { size, gzip } = record;
  if (typeof gzip !== 'string') return record;
  if (typeof size !== 'number' || !Number.isSafeInteger(size) || size < 1 || size > limit || gzip.length > size)
    throw Error('Invalid model catalog size');
  const data = Uint8Array.from(atob(gzip), c => c.charCodeAt(0));
  const json = await decodeSized(new Response(data), size, true);
  return asCatalog(JSON.parse(new TextDecoder().decode(json)));
}

export async function localCatalog(match: Match, path: string, expected?: string) {
  try {
    const response = await match(path);
    if (!response || !assetResponse(response)) return;
    const bytes = await readBounded(response, limit);
    // Another tab may have updated this catalog since the downloader validated it.
    if (expected && !(await sha256Hex(bytes)).startsWith(expected)) return;
    return await unpackCatalog(JSON.parse(new TextDecoder().decode(bytes)));
  } catch { /* An old or interrupted download is optional. */ }
}

function equivalent(previous: unknown, current: Recipe): previous is Recipe {
  const id = (body: Recipe[1]) => typeof body === 'string' ? body : body[0];
  return valid(previous) && previous[0] === current[0] && previous[2] === current[2] &&
    (id(previous[1]) !== id(current[1]) || JSON.stringify(previous[3]) !== JSON.stringify(current[3]));
}

// Never fetch obsolete URLs. Validate against the new catalog even when the
// old index is well formed and all of its inputs are present on disk.
export async function localModel(previous: unknown, current: Recipe, match: Match) {
  if (!equivalent(previous, current)) return;
  async function chunk(key: string, size: number, packed: boolean) {
    const response = await match('./munew-models/' + key + (packed ? '.bin' : '.img'));
    if (!response || !assetResponse(response)) throw Error('Missing local model chunk');
    return decodeSized(response, size, packed);
  }
  try {
    const [, body, size, parts] = previous;
    const source = await chunk(typeof body === 'string' ? body : body[0], bodySize(body, size), true);
    const tiles = [];
    const images = new Map<string, Uint8Array>();
    for (const part of parts) {
      const key = part[2];
      if (typeof key === 'string' && !images.has(key))
        images.set(key, await chunk(key, imageSize(part), false));
      tiles.push(typeof key === 'string' ? images.get(key) : undefined);
    }
    const bytes = restoreModel(previous, source, tiles);
    if (bytes && await matchesSha256(bytes, current[0])) return bytes;
  } catch { /* Missing, corrupt or evicted. Load the current version instead. */ }
}

// Only a small, private recipe index is written. The public catalog always
// holds the exact published bytes. Never copy GLBs into the worker cache.
export async function reuseModels(
  cache: Cache, catalog: string, hash: string, urls: string[], previous: Catalog | undefined, signal: AbortSignal
) {
  const match = (path: string) => cache.match(path);
  const slot = catalog + reuseSuffix;
  const saved = await localCatalog(match, slot);
  if (!saved && !previous) return [];
  const current = await localCatalog(match, catalog, hash);
  if (!current) return [];
  const entries: Catalog = {};
  const reused: string[] = [];
  for (const url of urls) {
    if (signal.aborted) return [];
    const name = modelPath(url)?.name;
    if (!name) continue;
    const entry = current[name];
    if (!valid(entry)) continue;
    for (const old of [saved?.[name], previous?.[name]]) {
      if (await localModel(old, entry, match)) {
        entries[name] = old;
        reused.push(url);
        break;
      }
    }
  }
  if (signal.aborted) return [];
  if (!reused.length) {
    if (saved) await cache.delete(slot);
  } else {
    const data = JSON.stringify(entries);
    if (new TextEncoder().encode(data).length > limit) return [];
    if (!saved || JSON.stringify(saved) !== data) await cache.put(slot, new Response(data));
  }
  return reused;
}
