// Optional local S6 map cache. Keep the original GLB loader, including all
// embedded image names and sampler settings, by restoring its exact input.
const root = './munew-models/';
const maxModel = 8 * 1024 * 1024;
const keyPattern = /^[0-9a-f]{32}$/;
type Part = [offset: number, length: number, image: string];
type Recipe = [sha: string, body: string, size: number, parts: Part[]];
type Catalog = Record<string, Recipe>;

export const sharedModelsEnabled = (() => {
  if (typeof location === 'undefined' || typeof DecompressionStream === 'undefined' ||
      !globalThis.crypto?.subtle) return false;
  const params = new URLSearchParams(location.search);
  return params.get('sharedModels') === '1' && !params.has('nogz');
})();

const catalogs = new Map<string, Promise<Catalog | null>>();
const images = new Map<string, Promise<Uint8Array>>();

async function read(path: string) {
  const response = await fetch(root + path, {
    cache: path.endsWith('.json') ? 'no-cache' : 'default',
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok || !response.body || response.headers.get('content-type')?.includes('text/html'))
    throw Error('Missing model cache entry');
  return response;
}

function catalog(folder: string) {
  let pending = catalogs.get(folder);
  if (!pending) {
    pending = read(folder + '.json').then(r => r.json() as Promise<Catalog>).catch(() => null);
    catalogs.set(folder, pending);
  }
  return pending;
}

export function warmModelCatalog(world: number) {
  if (sharedModelsEnabled && Number.isSafeInteger(world) && world > 0)
    void catalog('Object' + world);
}

// Bound both the cache and decompression. Stop at the declared size even
// when a host replies with a valid but unrelated file.
async function bytes(path: string, size: number, packed: boolean) {
  const response = await read(path);
  const stream = packed ? response.body!.pipeThrough(new DecompressionStream('gzip')) : response.body!;
  const reader = stream.getReader();
  const out = new Uint8Array(size);
  let offset = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value.length > size - offset) {
      await reader.cancel();
      throw Error('Oversized model cache entry');
    }
    out.set(value, offset);
    offset += value.length;
  }
  if (offset !== size) throw Error('Truncated model cache entry');
  return out;
}

function texture(key: string, size: number) {
  const hit = images.get(key);
  if (hit) return hit;
  const pending = bytes(key + '.img', size, false);
  // Never pin an unbounded amount of texture data over successive warps.
  if (images.size >= 64) images.delete(images.keys().next().value!);
  images.set(key, pending);
  const drop = () => { if (images.get(key) === pending) images.delete(key); };
  pending.then(() => { if (size > 128 * 1024) drop(); }, drop);
  return pending;
}

export async function sharedModel(path: string): Promise<Uint8Array | undefined> {
  const match = /^\.\/game-assets\/(Object[0-9]+)\/([^/?#]+\.glb)$/.exec(path);
  if (!match || !sharedModelsEnabled) return;
  try {
    const entry = (await catalog(match[1]))?.[match[2]];
    if (!Array.isArray(entry)) return;
    const [sha, body, size, parts] = entry;
    if (!Number.isSafeInteger(size) || size < 28 || size > maxModel ||
        !/^[0-9a-f]{64}$/.test(sha) || !keyPattern.test(body) ||
        !Array.isArray(parts) || parts.length < 1 || parts.length > 64) return;
    let end = 28;
    for (const [at, n, key] of parts) {
      if (!Number.isSafeInteger(at) || at < end || !Number.isSafeInteger(n) ||
          n < 1 || at + n > size || !keyPattern.test(key)) return;
      end = at + n;
    }
    // Preserve the download screen's warmed URLs when its worker is active.
    if (globalThis.navigator?.serviceWorker?.controller && globalThis.caches) {
      const options = { cacheName: 'mu-assets-v1' };
      if (await caches.match(path + '.gz', options) || await caches.match(path, options)) return;
    }
    const [model, ...tiles] = await Promise.all([
      bytes(body + '.bin', size, true),
      ...parts.map(([, n, key]) => texture(key, n)),
    ]);
    for (const [i, [at, n]] of parts.entries()) {
      if (tiles[i].length !== n) return;
      model.set(tiles[i], at);
    }
    const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', model.buffer as ArrayBuffer));
    if (Array.from(hash, b => b.toString(16).padStart(2, '0')).join('') !== sha) {
      for (const [, , key] of parts) images.delete(key);
      return;
    }
    return model;
  } catch {
    // Missing cache, older host, or damaged file: use normal gzip/GLB.
    return;
  }
}
