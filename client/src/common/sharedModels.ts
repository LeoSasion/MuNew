// Optional local S6 map cache. Keep the original GLB loader, including all
// embedded image names and sampler settings, by restoring its exact input.
const root = './munew-models/';
const maxModel = 8 * 1024 * 1024;
const keyPattern = /^[0-9a-f]{32}$/;
const maxBundle = 256 * 1024;
// A string body is a v96 standalone model with empty image slots. Bundles
// omit those slots. Numeric image references address the same inflated bundle.
type Bundle = [key: string, offset: number, total: number];
type Part = [offset: number, length: number, image: string | number];
type Recipe = [sha: string, body: string | Bundle, size: number, parts: Part[]];
type Catalog = Record<string, Recipe>;

export const sharedModelsEnabled = (() => {
  if (typeof location === 'undefined' || typeof DecompressionStream === 'undefined' ||
      !globalThis.crypto?.subtle) return false;
  const params = new URLSearchParams(location.search);
  return params.get('sharedModels') === '1' && !params.has('nogz');
})();

const catalogs = new Map<string, Promise<Catalog | null>>();
const bundles = new Map<string, Promise<Uint8Array>>();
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

async function decodeCatalog(response: Response): Promise<Catalog> {
  const value = await response.json();
  if (typeof value?.gzip !== 'string') return value;
  const { size, gzip } = value;
  if (!Number.isSafeInteger(size) || size < 1 || size > 1024 * 1024 || gzip.length > size)
    throw Error('Invalid model catalog size');
  const data = Uint8Array.from(atob(gzip), c => c.charCodeAt(0));
  const json = await decode(new Response(data), size, true);
  return JSON.parse(new TextDecoder().decode(json));
}

function catalog(folder: string) {
  let pending = catalogs.get(folder);
  if (!pending) {
    pending = read(folder + '.json').then(decodeCatalog).catch(() => null);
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
  return decode(await read(path), size, packed);
}

async function decode(response: Response, size: number, packed: boolean) {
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

function cached(key: string, size: number, bundle: boolean) {
  const cache = bundle ? bundles : images;
  const hit = cache.get(key);
  if (hit) return hit;
  const pending = bytes(key + (bundle ? '.bin' : '.img'), size, bundle);
  // Keep up to 6 MiB of inflated bundles and 8 MiB of resolved textures.
  if (cache.size >= (bundle ? 24 : 64)) cache.delete(cache.keys().next().value!);
  cache.set(key, pending);
  const drop = () => { if (cache.get(key) === pending) cache.delete(key); };
  pending.then(() => { if (!bundle && size > 128 * 1024) drop(); }, drop);
  return pending;
}

function valid([sha, body, size, parts]: Recipe) {
  if (!Number.isSafeInteger(size) || size < 28 || size > maxModel ||
      typeof sha !== 'string' || !/^[0-9a-f]{64}$/.test(sha) ||
      !Array.isArray(parts) || parts.length < 1 || parts.length > 64) return false;
  if (typeof body === 'string') {
    if (!keyPattern.test(body)) return false;
  } else if (!Array.isArray(body) || body.length !== 3 || typeof body[0] !== 'string' ||
      !keyPattern.test(body[0]) || !Number.isSafeInteger(body[1]) || body[1] < 0 ||
      !Number.isSafeInteger(body[2]) || body[2] > maxBundle || size > maxBundle) return false;

  let end = 28, compact = size;
  for (const [at, n, key] of parts) {
    if (!Number.isSafeInteger(at) || at < end || !Number.isSafeInteger(n) || n < 1 || at + n > size)
      return false;
    if (typeof key === 'string') {
      if (!keyPattern.test(key)) return false;
    } else if (typeof body === 'string' || !Number.isSafeInteger(key) || key < 0 || key + n > body[2])
      return false;
    end = at + n;
    compact -= n;
  }
  if (typeof body === 'string') return true;
  const last = body[1] + compact;
  return last <= body[2] && parts.every(([, , k]) => typeof k === 'string' || k >= last);
}

async function restore([sha, body, size, parts]: Recipe) {
  const [source, ...tiles] = await Promise.all([
    typeof body === 'string' ? bytes(body + '.bin', size, true) : cached(body[0], body[2], true),
    ...parts.map(([, n, key]) => typeof key === 'string' ? cached(key, n, false) : undefined),
  ] as const);
  // The caller may mutate or transfer the result. Never expose the shared buffer.
  const model = typeof body === 'string' ? source : new Uint8Array(size);
  let cursor = typeof body === 'string' ? 0 : body[1];
  let end = 0;
  for (const [i, [at, n, key]] of parts.entries()) {
    if (typeof body !== 'string') {
      model.set(source.subarray(cursor, cursor + at - end), end);
      cursor += at - end;
    }
    const image = typeof key === 'number' ? source.subarray(key, key + n) : tiles[i];
    if (image?.length !== n) return;
    model.set(image, at);
    end = at + n;
  }
  if (typeof body !== 'string') model.set(source.subarray(cursor, cursor + size - end), end);
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', model.buffer as ArrayBuffer));
  if (Array.from(hash, b => b.toString(16).padStart(2, '0')).join('') === sha) return model;
  if (typeof body !== 'string') bundles.delete(body[0]);
  for (const [, , key] of parts) if (typeof key === 'string') images.delete(key);
}

export async function sharedModel(path: string): Promise<Uint8Array | undefined> {
  const match = /^\.\/game-assets\/(Object[0-9]+)\/([^/?#]+\.glb)$/.exec(path);
  if (!match || !sharedModelsEnabled) return;
  try {
    const entry = (await catalog(match[1]))?.[match[2]];
    if (!Array.isArray(entry) || !valid(entry)) return;
    // Preserve the download screen's warmed URLs when its worker is active.
    if (globalThis.navigator?.serviceWorker?.controller && globalThis.caches) {
      const options = { cacheName: 'mu-assets-v1' };
      if (await caches.match(path + '.gz', options) || await caches.match(path, options)) return;
    }
    return await restore(entry);
  } catch {
    // Missing cache, older host, or damaged file: use normal gzip/GLB.
    return;
  }
}
