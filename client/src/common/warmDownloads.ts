import { warmHD } from './hdDownloads.ts';
import { localCatalog, reuseModels, type Catalog } from './modelReuse.ts';
import type { AssetGroup, AssetsIndex, downloadPlan, DownloadRow } from './downloadPlan.ts';
import { currentAsset, discardStale, readUpdates, updateAsset, type Revisions } from './assetUpdates.ts';
import { assetResponse, decodeSized, fetchShared, verifiedBytes } from './sharedCache.ts';

// Only the opt-in model path needs these records. Validate every link
// before attaching any of them to the fresh, unpublished picker index.
export async function expandModels(index: AssetsIndex, indexUrl: string) {
  if (!index.modelList || !index.variants) return false;
  try {
    const [key, packed, decoded] = index.modelList;
    if (!/^[a-f0-9]{64}$/.test(key) || ![packed, decoded].every(n =>
        Number.isSafeInteger(n) && n > 0 && n <= 16 * 1024 * 1024)) return false;
    const path = indexUrl.slice(0, indexUrl.lastIndexOf('/') + 1) + 'models-index-' + key + '.bin';
    const bytes = await verifiedBytes(await fetchShared(path), packed, key, 'model index');
    const raw = await decodeSized(new Response(bytes as BodyInit), decoded, true);
    const graph = JSON.parse(new TextDecoder().decode(raw));
    if (!Array.isArray(graph)) return false;
    if (['models-v2', 'models-v3', 'models-v4', 'models-v5'].includes(graph[0])) graph.shift();
    if (graph.length !== 3) return false;
    const [first, extra, links] = graph;
    if (first !== index.variants.length || !Array.isArray(extra) || !Array.isArray(links)) return false;
    const entries = new Map<DownloadRow, number[]>();
    for (const [g, d, r, ...ids] of links) {
      if (![g, d, r].every(n => Number.isSafeInteger(n) && n >= 0)) return false;
      const row = index.groups[g]?.dirs[d]?.[1][r];
      if (!Array.isArray(row) || row.length > 3 || entries.has(row) || ids.length < 2 || ids.length > 66 ||
          !ids.every((id: number) => Number.isSafeInteger(id) && id >= first && id < first + extra.length))
        return false;
      entries.set(row, ids);
    }
    index.variants = index.variants.concat(extra);
    for (const [row, ids] of entries) {
      row[2] ??= 0;
      row[3] = ids;
    }
    return true;
  } catch {
    return false; // Missing optional index: leave every original in place.
  }
}

// Keep a single reader. Cancelling a clone on a size mismatch waits for
// the unread sibling and can stall an upgrade to a smaller asset forever.
// Store only the verified bytes, without transport encoding or range headers.
function verifiedResponse(response: Response, bytes: Uint8Array) {
  const type = response.headers.get('content-type');
  const headers = new Headers({ 'Content-Length': String(bytes.length) });
  if (type) headers.set('Content-Type', type);
  return new Response(bytes as BodyInit, { headers });
}

export async function expandIcons(
  groups: AssetGroup[], indexUrl: string, cache: Cache, signal: AbortSignal
) {
  const group = groups.find(g => g.kind === 'icons' && g.iconList);
  if (!group?.iconList) return groups;
  const [key, size] = group.iconList;
  if (!/^[a-f0-9]{32}$/.test(key) || !Number.isSafeInteger(size) || size < 2 || size > 8 * 1024 * 1024)
    throw Error('Invalid icon index');
  const url = indexUrl.slice(0, indexUrl.lastIndexOf('/') + 1) + 'items-index-' + key + '.json';
  async function parse(response: Response) {
    const bytes = await verifiedBytes(response, size, globalThis.crypto?.subtle ? key : undefined,
      'item icon list', signal);
    const dirs: AssetGroup['dirs'] = JSON.parse(new TextDecoder().decode(bytes));
    let files = 0;
    for (const [folder, rows] of dirs) {
      if (!/^\.\/items\/(?:[a-zA-Z0-9_-]+\/)*$/.test(folder))
        throw Error('Invalid icon folder');
      for (const [name, length] of rows) {
        if (!/^[^/\\?#]+\.[a-z0-9]+$/i.test(name) || !Number.isSafeInteger(length) || length < 0)
          throw Error('Invalid item icon');
        files++;
      }
    }
    if (files !== group!.files) throw Error('Incomplete icon list');
    return { dirs, bytes };
  }
  const hit = await cache.match(url);
  let list = hit && await parse(hit).catch(() => undefined);
  if (!list) {
    signal.throwIfAborted();
    const response = await fetch(url, { signal });
    list = await parse(response);
    if (!signal.aborted) await cache.put(url, verifiedResponse(response, list.bytes));
  }
  const { dirs } = list;
  return groups.map(g => g === group ? { ...g, dirs } : g);
}

// Share each physical request across all selected groups. A failed pack is
// complete only if every original it replaced has been recovered.
export async function warmDownloads(
  plan: ReturnType<typeof downloadPlan>, cache: Cache, signal: AbortSignal,
  concurrency: number, credit: (bytes: number) => void
) {
  if (!signal.aborted && plan.listBytes) credit(plan.listBytes);
  const missing = new Set<string>();
  const failed = new Set<string>();
  const incomplete = new Set<string>();

  async function workers<T>(queue: IterableIterator<T>, work: (item: T) => Promise<void>) {
    // Stop dispatch on any rejection, including null/undefined. Let writes
    // already in flight settle before the next phase or cache clearing.
    let stopped = signal.aborted;
    const running: Promise<void>[] = [];
    async function run() {
      try {
        while (!stopped && !signal.aborted) {
          const next = queue.next();
          if (next.done) break;
          await work(next.value);
        }
      } finally {
        stopped = true;
      }
    }
    while (!stopped && running.length < concurrency) running.push(run());
    for (const result of await Promise.allSettled(running)) {
      if (result.status === 'rejected' && !signal.aborted) throw result.reason;
    }
  }

  const revisions: Revisions = new Map();
  await workers(plan.updates.entries(), async ([url, { slot, groups }]) => {
    await readUpdates(url, slot, groups, revisions, cache, signal);
    if (!signal.aborted) credit(groups[0].updates![1]);
  });

  if (plan.hdIndex && !signal.aborted) {
    const { slot, data } = plan.hdIndex;
    try {
      await cache.put(slot, new Response(data as BodyInit));
    } catch { /* The verified transfer plan remains usable without persistent metadata. */ }
  }

  // A previous full download may still contain an older version of a
  // now-deferred file. Keep verified hits, retire stale entries without
  // downloading the replacement until it is actually requested.
  if (plan.deferred.size && !signal.aborted) {
    const base = globalThis.document?.baseURI;
    if (base && cache.keys) {
      const keys = await cache.keys();
      if (keys.length && !signal.aborted) {
        const names = new Map<string, string>();
        for (const path of plan.deferred) {
          if (revisions.has(path)) names.set(new URL(path, base).href, path);
        }
        const paths = new Set<string>();
        for (const { url } of keys) {
          const exact = names.get(url);
          if (exact) paths.add(exact);
          else if (url.endsWith('.gz')) {
            const original = names.get(url.slice(0, -3));
            if (original) paths.add(original + '.gz');
          }
        }
        await workers(paths.values(), path => discardStale(path, revisions, cache, signal));
      }
    } else {
      await workers(plan.deferred.values(), async path => {
        if (!revisions.has(path)) return;
        await discardStale(path, revisions, cache, signal);
        await discardStale(path + '.gz', revisions, cache, signal);
      });
    }
  }

  const oldCatalogs = new Map<string, Catalog>();
  async function store(url: string, size?: number, expected?: string): Promise<boolean> {
    if (signal.aborted) return false;
    const key = expected ?? /^\.\/munew-(?:sprites|terrain|gear|models)\/([a-f0-9]+)\./.exec(url)?.[1];
    async function validate(response: Response) {
      if (!key || !size) return assetResponse(response) ? response : undefined;
      if (!Number.isSafeInteger(size) || size < 1 || size > 16 * 1024 * 1024) return;
      try {
        const bytes = await verifiedBytes(response, size, globalThis.crypto?.subtle ? key : undefined,
          'shared asset', signal);
        if (url.endsWith('.json')) {
          const parsed = JSON.parse(new TextDecoder().decode(bytes));
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
        }
        return bytes;
      } catch {
        return;
      }
    }
    try {
      const rev = revisions.get(url);
      if (rev) return await updateAsset(url, rev, cache, signal);
      const hit = await cache.match(url);
      const oldHD = url.startsWith('./packs/') && hit?.headers.has('X-Mu-HD');
      if (hit && !oldHD && await validate(hit)) return true;
      if (signal.aborted) return false;
      if (hit && url.startsWith('./munew-models/') && url.endsWith('.json')) {
        const old = await localCatalog(path => cache.match(path), url);
        if (old) oldCatalogs.set(url, old);
      } else if (hit && !oldHD) await cache.delete(url);
      const response = await fetch(url, { cache: key || oldHD ? 'reload' : 'no-store', signal });
      const checked = await validate(response);
      if (!checked || signal.aborted) return false;
      await cache.put(url, checked instanceof Uint8Array ? verifiedResponse(response, checked) : checked);
      return true;
    } catch {
      return false;
    }
  }

  // Check previous builds before dispatching shared chunks. A dependency
  // remains necessary while even one uncached GLB on any map needs it.
  // A saved original has a cache path. A reconstructed model needs no
  // original, but must still skip every dependency of the current recipe.
  const already = new Map<string, string | undefined>();
  const catalogs = new Map<string, string[]>();
  await workers(plan.models.values(), async model => {
    const path = model.gzip ? model.url + '.gz' : model.url;
    if (await currentAsset(path, revisions, cache, signal).catch(() => false)) {
      already.set(model.url, path);
      return;
    }
    let urls = catalogs.get(model.catalog);
    if (!urls) catalogs.set(model.catalog, urls = []);
    urls.push(model.url);
  });

  await workers(plan.catalogs.values(), async ([url, bytes, , hash]) => {
    const urls = catalogs.get(url);
    if (urls || !url.startsWith('./munew-models/')) {
      if (!await store(url, bytes, hash)) missing.add(url);
      else if (urls && hash && !signal.aborted) {
        const hits = await reuseModels(cache, url, hash, urls, oldCatalogs.get(url), signal).catch(() => []);
        for (const path of hits) already.set(path, undefined);
      }
      oldCatalogs.delete(url);
    }
    if (!signal.aborted) credit(bytes);
  });
  // A chunk can serve several maps. After their indexes settle we only
  // need two facts, even if thousands of models reference the same image.
  const useChunk = 1, useOriginal = 2;
  const needed = new Map<string, number>();
  for (const model of plan.models.values()) {
    if (already.has(model.url)) continue;
    const mode = missing.has(model.catalog) ? useOriginal : useChunk;
    for (const part of model.parts) {
      needed.set(part, (needed.get(part) ?? 0) | mode);
    }
  }

  // Clean only after the selected representation (or its fallback) is
  // complete. Never race two missing chunks to replace the same original.
  async function finish(original: { url: string; gzip: boolean; compressed?: boolean },
    available: boolean, path?: string) {
    const { url, gzip, compressed } = original;
    if (signal.aborted) return false;
    if (!available) {
      if (gzip && path !== url + '.gz' && await store(url + '.gz')) path = url + '.gz';
      else if (path !== url && await store(url)) path = url;
      else return false;
    }
    if (revisions.has(url) && !signal.aborted) {
      try {
        if (path !== url) await discardStale(url, revisions, cache, signal);
        if (compressed && path !== url + '.gz') await discardStale(url + '.gz', revisions, cache, signal);
      } catch {
        return false;
      }
    }
    return true;
  }

  await workers(plan.jobs.values(), async job => {
    if ('urls' in job) {
      if (await warmHD(job, cache, signal)) credit(job.bytes);
      else if (!signal.aborted) failed.add(job.urls[0]);
      return;
    }
    if ('modelPart' in job) {
      const mode = needed.get(job.url) ?? 0;
      if ((mode & useChunk) && !await store(job.url, job.bytes)) needed.set(job.url, useOriginal);
      else if (!(mode & useOriginal) && !signal.aborted) credit(job.bytes);
      return;
    }
    const single = 'original' in job;
    let available = true;
    if (single) available = !job.catalog || !missing.has(job.catalog);
    else for (const url of job.catalogs) if (missing.has(url)) { available = false; break; }
    if (available) available = await store(job.url, job.bytes, job.hash);
    let ok = true;
    if (single) ok = await finish(job.original, available, job.url);
    else for (const original of job.originals.values()) {
      if (!await finish(original, available, job.url)) ok = false;
    }
    if (signal.aborted) return;
    if (ok) credit(job.bytes);
    else {
      failed.add(job.url);
      if (single) {
        if (job.group !== undefined) incomplete.add(job.group);
      } else for (const group of job.groups) incomplete.add(group);
    }
  });

  await workers(plan.models.values(), async model => {
    const missingPart = model.parts.find(path => needed.get(path) === useOriginal);
    const available = already.has(model.url) || (!missing.has(model.catalog) && !missingPart);
    if (!await finish(model, available, already.get(model.url)) && !signal.aborted) {
      incomplete.add(model.group);
      failed.add(missingPart ?? model.parts[0]);
    }
  });
  for (const [path, mode] of needed) {
    if ((mode & useOriginal) && !signal.aborted && !failed.has(path)) credit(plan.jobs.get(path)!.bytes);
  }
  return { failed, incomplete };
}
