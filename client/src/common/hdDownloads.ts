import { decodeSized, sha256Hex } from './sharedCache.ts';

export type HDGroup = { urls: string[]; hash: string; bytes: number };
type Manifest = { textures: Record<string, string>; muHD?: unknown };
const localPack = /^\.\/packs\/upscaled-(?:512|1024)\/$/;
type HDPlan = { bytes: number; groups: Map<string, HDGroup> };
const plans = new WeakMap<readonly string[], HDPlan>();

// Keep existing string[] picker callbacks and wire manifests compatible.
// Metadata belongs only to this exact manifest request, never a global URL.
export function hdPlan(extras: readonly string[]) {
  return plans.get(extras);
}

// Ordinary pack activation never fetches the download-only manifest.
export async function loadHDUrls(base: string, manifest: Manifest, signal: AbortSignal): Promise<string[]> {
  const hint = manifest.muHD;
  if (!signal.aborted && localPack.test(base) && globalThis.crypto?.subtle &&
      Array.isArray(hint) && hint.length === 3 && hint[0] === 2) {
    const [, hash, size] = hint;
    if (typeof hash === 'string' && /^[a-f0-9]{64}$/.test(hash) &&
        Number.isSafeInteger(size) && size > 0 && size <= 2 * 1024 * 1024) {
      try {
        const url = base + 'mu-hd-' + hash + '.bin';
        const response = await fetch(url, { signal });
        if (!signal.aborted && response.status === 200 &&
            !response.headers.get('content-type')?.toLowerCase().includes('text/html')) {
          const bytes = await decodeSized(response, size, false);
          if (await sha256Hex(bytes) === hash && !signal.aborted) {
            const muHD = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
            return hdUrls(base, { textures: manifest.textures, muHD });
          }
        }
      } catch { /* Stale optional hints must never block the original URLs. */ }
    }
  }
  return hdUrls(base, manifest);
}

export function hdUrls(base: string, manifest: Manifest): string[] {
  const names = new Set(Object.values(manifest.textures));
  const originals = Array.from(names, name => base + name);
  const table = manifest.muHD;
  if (!localPack.test(base) || !globalThis.crypto?.subtle ||
      !Array.isArray(table) || table.length !== 2 || table[0] !== 1 || !Array.isArray(table[1]) ||
      names.size > 16384 || table[1].length >= names.size) return originals;

  const groups = new Map<string, HDGroup>();
  let bytes = 0;
  for (const row of table[1]) {
    if (!Array.isArray(row) || row.length < 3 || row.length - 2 > names.size) return originals;
    const [hash, size, ...files] = row;
    if (typeof hash !== 'string' || !/^[a-f0-9]{64}$/.test(hash) ||
        !Number.isSafeInteger(size) || size <= 0 || size > 16 * 1024 * 1024) return originals;
    const urls: string[] = [];
    for (const name of files) {
      // The hint must partition exactly the distinct names in textures.
      // An untrusted group can never introduce another network target.
      if (typeof name !== 'string' || !name.endsWith('.webp') || !names.delete(name) ||
          !name.split('/').every(part => /^[\w-][\w .-]*$/.test(part) && !/[ .]$/.test(part)))
        return originals;
      urls.push(base + name);
    }
    groups.set(urls[0], { urls, bytes: size, hash });
    bytes += size;
  }
  if (names.size) return originals;
  const selected = [...groups.keys()];
  plans.set(selected, { groups, bytes });
  return selected;
}

// A verified secondary hit repairs a missing primary without any request.
// Verify even singletons: last build's identical images may now be different.
export async function warmHD(group: HDGroup, cache: Cache, signal: AbortSignal): Promise<boolean> {
  async function verify(response: Response | undefined) {
    if (!response || response.status !== 200 || response.headers.get('content-type')?.toLowerCase().includes('text/html'))
      return;
    const bytes = await decodeSized(response, group.bytes, false);
    if (!signal.aborted && await sha256Hex(bytes) === group.hash) return bytes;
  }

  try {
    const missing: string[] = [];
    let data: Uint8Array | undefined;
    for (const url of group.urls) {
      if (signal.aborted) return false;
      const response = await cache.match(url);
      const hit = await verify(response).catch(() => undefined);
      if (hit) {
        data ??= hit;
        // Also mark verified legacy entries. A later deployment may no
        // longer meet the savings threshold and revert to ordinary fetches.
        if (response?.headers.get('X-Mu-HD') === group.hash) continue;
      }
      missing.push(url);
    }
    for (const url of missing) {
      if (signal.aborted) return false;
      if (data) break;
      const response = await fetch(url, { cache: 'reload', signal }).catch(() => undefined);
      data = await verify(response).catch(() => undefined);
    }
    if (!data || signal.aborted) return false;
    let ok = true;
    for (const url of missing) {
      if (signal.aborted) return false;
      const headers = { 'Content-Type': 'image/webp', 'Content-Length': String(group.bytes), 'X-Mu-HD': group.hash };
      try {
        await cache.put(url, new Response(data as BodyInit, { headers }));
      } catch {
        ok = false;
      }
    }
    return ok && !signal.aborted;
  } catch {
    return false;
  }
}
