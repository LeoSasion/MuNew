import { matchLocal, verifiedBytes } from './sharedCache.ts';

export type HDGroup = { urls: string[]; hash: string; bytes: number };
type Manifest = { textures: Record<string, string>; muHD?: unknown };
const localPack = /^\.\/packs\/upscaled-(?:512|1024)\/$/;
type HDPlan = {
  bytes: number;
  groups: Map<string, HDGroup>;
  save?: { slot: string; data: Uint8Array };
};
const plans = new WeakMap<readonly string[], HDPlan>();

// Keep existing string[] picker callbacks and wire manifests compatible.
// Metadata belongs only to this exact manifest request, never a global URL.
export function hdPlan(extras: readonly string[]) {
  return plans.get(extras);
}

// Ordinary pack activation never fetches the download-only manifest.
export async function loadHDUrls(base: string, manifest: Manifest, signal: AbortSignal): Promise<string[]> {
  const hint = manifest.muHD;
  if (signal.aborted || !localPack.test(base) || !globalThis.crypto?.subtle ||
      !Array.isArray(hint) || hint.length !== 3 || hint[0] !== 2) return hdUrls(base, manifest);
  const [, hash, size] = hint;
  if (typeof hash !== 'string' || !/^[a-f0-9]{64}$/.test(hash) ||
      !Number.isSafeInteger(size) || size <= 0 || size > 2 * 1024 * 1024) return hdUrls(base, manifest);

  // One private slot per tier. The fresh pack.json determines the only
  // acceptable digest, length and set of names, even on a cache hit.
  const slot = base + 'pack.json?mu-hd';
  let saved: Uint8Array | undefined;
  try {
    const hit = globalThis.caches && await matchLocal(slot);
    if (hit && !signal.aborted) saved = await verifiedBytes(hit, size, hash, 'HD index', signal);
  } catch { /* Unavailable storage or a stale entry. */ }

  if (signal.aborted) return hdUrls(base, manifest);
  try {
    const data = saved ?? await verifiedBytes(
      await fetch(base + 'mu-hd-' + hash + '.bin', { signal }), size, hash, 'HD index', signal
    );
    const muHD = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data));
    const urls = hdUrls(base, { textures: manifest.textures, muHD });
    const plan = hdPlan(urls);
    // The picker can abandon this read on cancellation. Only the joined
    // download phase may write to the cache that clearDownloaded drains.
    if (plan && !saved) plan.save = { slot, data };
    return urls;
  } catch {
    return hdUrls(base, manifest);
  }
}

export function hdUrls(base: string, manifest: Manifest): string[] {
  const files = Object.values(manifest.textures);
  const originals = () => Array.from(new Set(files), name => base + name);
  const table = manifest.muHD;
  if (!localPack.test(base) || !globalThis.crypto?.subtle ||
      !Array.isArray(table) || table.length !== 2 || table[0] !== 1 || !Array.isArray(table[1]))
    return originals();
  const names = new Set(files);
  if (names.size > 16384 || table[1].length >= names.size) return originals();

  const groups = new Map<string, HDGroup>();
  let bytes = 0;
  for (const row of table[1]) {
    if (!Array.isArray(row) || row.length < 3 || row.length - 2 > names.size) return originals();
    const [hash, size] = row;
    if (typeof hash !== 'string' || !/^[a-f0-9]{64}$/.test(hash) ||
        !Number.isSafeInteger(size) || size <= 0 || size > 16 * 1024 * 1024) return originals();
    const urls: string[] = [];
    for (let i = 2; i < row.length; i++) {
      const name = row[i];
      // The hint must partition exactly the distinct names in textures.
      // An untrusted group can never introduce another network target.
      if (typeof name !== 'string' || !name.endsWith('.webp') || !names.delete(name) ||
          !name.split('/').every(part => /^[\w-][\w .-]*$/.test(part) && !/[ .]$/.test(part)))
        return originals();
      urls.push(base + name);
    }
    groups.set(urls[0], { urls, bytes: size, hash });
    bytes += size;
  }
  if (names.size) return originals();
  const selected = [...groups.keys()];
  plans.set(selected, { groups, bytes });
  return selected;
}

// A verified secondary hit repairs a missing primary without any request.
// Verify even singletons: last build's identical images may now be different.
export async function warmHD(group: HDGroup, cache: Cache, signal: AbortSignal): Promise<boolean> {
  const verify = (response?: Response) => response &&
    verifiedBytes(response, group.bytes, group.hash, 'HD texture', signal).catch(() => undefined);

  try {
    const missing: string[] = [];
    let data: Uint8Array | undefined;
    for (const url of group.urls) {
      if (signal.aborted) return false;
      const response = await cache.match(url);
      const hit = await verify(response);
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
      data = await verify(response);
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
