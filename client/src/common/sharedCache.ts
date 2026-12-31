export const ASSET_CACHE = 'mu-assets-v1';
const cacheOptions = { cacheName: ASSET_CACHE };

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

// Bound the bytes we buffer even if the server omits Content-Length.
export async function readBounded(response: Response, size: number, packed = false) {
  const stream = packed ? response.body!.pipeThrough(new DecompressionStream('gzip')) : response.body!;
  const reader = stream.getReader();
  const out = new Uint8Array(size);
  let offset = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value.length > size - offset) {
      await reader.cancel();
      throw Error('Oversized cache entry');
    }
    out.set(value, offset);
    offset += value.length;
  }
  return out.subarray(0, offset);
}

export async function decodeSized(response: Response, size: number, packed: boolean) {
  const out = await readBounded(response, size, packed);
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
