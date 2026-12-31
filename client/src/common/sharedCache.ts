export const ASSET_CACHE = 'mu-assets-v1';
const cacheOptions = { cacheName: ASSET_CACHE };

export function hasCacheWorker() {
  return !!globalThis.navigator?.serviceWorker?.controller && !!globalThis.caches;
}

export function matchLocal(path: string) {
  return caches.match(path, cacheOptions);
}

// Only a requested byte range may use 206. A SPA fallback is not an asset.
export function assetResponse(response: Response, status: 200 | 206 = 200): boolean {
  return response.status === status && !response.headers.get('content-type')?.toLowerCase().includes('text/html');
}

// A catalog URL survives upgrades. A content-addressed chunk does not change.
export async function fetchShared(path: string) {
  return fetch(path, {
    cache: path.endsWith('.json') ? 'no-cache' : 'default',
    signal: AbortSignal.timeout(8000),
  });
}

// The verified size of a chunk is exact. A catalog only has a ceiling,
// so grow with its contents, independent of Content-Length.
export async function readBounded(response: Response, size: number, packed = false, exact = false) {
  const stream = packed ? response.body!.pipeThrough(new DecompressionStream('gzip')) : response.body!;
  const reader = stream.getReader();
  let out = new Uint8Array(exact ? size : 0);
  let offset = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value.length > size - offset) {
      await reader.cancel();
      throw Error('Oversized cache entry');
    }
    if (offset + value.length > out.length) {
      const capacity = Math.min(size, Math.max(offset + value.length, out.length * 2));
      const grown = new Uint8Array(capacity);
      grown.set(out);
      out = grown;
    }
    out.set(value, offset);
    offset += value.length;
  }
  return offset === out.length ? out : out.subarray(0, offset);
}

export async function decodeSized(response: Response, size: number, packed: boolean) {
  const out = await readBounded(response, size, packed, true);
  if (out.length !== size) throw Error('Truncated cache entry');
  return out;
}

export async function sha256Hex(data: Uint8Array) {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', data as BufferSource));
  return Array.from(hash, b => b.toString(16).padStart(2, '0')).join('');
}

export async function matchesSha256(data: Uint8Array, expected: string) {
  return await sha256Hex(data) === expected;
}

// Callers validate their own size limit and digest width. Some legacy
// catalogs provide a SHA-256 prefix or run without Web Crypto.
export async function verifiedBytes(
  response: Response, size: number, digest: string | undefined, label: string, signal?: AbortSignal
) {
  if (!assetResponse(response)) throw Error('Missing ' + label);
  const data = await decodeSized(response, size, false);
  signal?.throwIfAborted();
  if (digest !== undefined && !(await sha256Hex(data)).startsWith(digest)) throw Error('Corrupt ' + label);
  signal?.throwIfAborted();
  return data;
}

// Completed values only. Callers keep in-flight reads separate so eviction
// never duplicates an active transfer. A late failure cannot drop a retry.
export function recentEntries<T>(count: number, budget = Infinity, sizeOf: (value: T) => number = () => 0) {
  const entries = new Map<string, T>();
  let used = 0;
  function drop(key: string, expected?: T) {
    const old = entries.get(key);
    if (old === undefined || (expected !== undefined && old !== expected)) return;
    entries.delete(key);
    used -= sizeOf(old);
  }
  function set(key: string, value: T) {
    const size = sizeOf(value);
    if (size > budget) return;
    drop(key);
    entries.set(key, value);
    used += size;
    while (used > budget || entries.size > count) drop(entries.keys().next().value!);
  }
  function get(key: string, size?: number) {
    const value = entries.get(key);
    if (value === undefined || (size !== undefined && sizeOf(value) !== size)) return;
    entries.delete(key);
    entries.set(key, value);
    return value;
  }
  return { drop, get, set, has: (key: string) => entries.has(key) };
}

// Suppress repeated probes of a failed directory for 30 seconds. Explicit
// map entry can retry sooner. A local miss can be filled by the next download.
export function catalogCache<T extends object>(count: number) {
  type Task = Promise<T | undefined>;
  const ready = recentEntries<Task | number>(count);
  const pending = new Map<string, Task>();
  const missing = Promise.resolve(undefined);
  function get(key: string, read: (name: string) => Promise<T | undefined>, retry = false) {
    const loading = pending.get(key);
    if (loading) return loading;
    const hit = ready.get(key);
    if (typeof hit === 'number') {
      if (!retry && Date.now() < hit) return missing;
    } else if (hit) return hit;
    const task: Task = read(key).then(value => {
      if (value) ready.set(key, task);
      return value;
    }, () => {
      ready.set(key, Date.now() + 30000);
      return undefined;
    });
    pending.set(key, task);
    void task.then(() => pending.delete(key));
    return task;
  }
  return { get, has: (key: string) => ready.has(key) || pending.has(key) };
}
