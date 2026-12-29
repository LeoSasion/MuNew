import type { AssetGroup, downloadPlan } from './downloadPlan.ts';
import { discardStale, readUpdates, updateAsset, type Revisions } from './assetUpdates.ts';
import { decodeSized, sha256Hex } from './sharedCache.ts';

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
    if (!response.ok || response.headers.get('content-type')?.includes('text/html'))
      throw Error('Missing item icon list');
    const bytes = await decodeSized(response, size, false);
    if (globalThis.crypto?.subtle && !(await sha256Hex(bytes)).startsWith(key))
      throw Error('Invalid icon index digest');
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
    return dirs;
  }
  const hit = await cache.match(url);
  let dirs = hit && await parse(hit).catch(() => undefined);
  if (!dirs) {
    const response = await fetch(url, { signal });
    dirs = await parse(response.clone());
    if (!signal.aborted) await cache.put(url, response);
  }
  return groups.map(g => g === group ? { ...g, dirs: dirs! } : g);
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
    async function run() {
      for (const item of queue) {
        if (signal.aborted) return;
        await work(item);
      }
    }
    await Promise.all(Array.from({ length: concurrency }, run));
  }

  // Fetch and authenticate the selected indexes before any payloads. Drain
  // concurrent cache writes even when another index fails or we are cancelled.
  const revisions: Revisions = new Map();
  let indexError: unknown;
  await workers(plan.updates.entries(), async ([url, { slot, groups }]) => {
    if (indexError) return;
    try {
      await readUpdates(url, slot, groups, revisions, cache, signal);
      if (!signal.aborted) credit(groups[0].updates![1]);
    } catch (error) {
      indexError = error;
    }
  });
  if (indexError && !signal.aborted) throw indexError;

  async function store(url: string, size?: number, expected?: string): Promise<boolean> {
    if (signal.aborted) return false;
    const key = expected ?? /^\.\/munew-(?:sprites|terrain|gear)\/([a-f0-9]+)\./.exec(url)?.[1];
    async function valid(response: Response) {
      if (!response.ok || response.headers.get('content-type')?.includes('text/html')) return false;
      if (!key || !size) return true;
      if (!Number.isSafeInteger(size) || size < 1 || size > 16 * 1024 * 1024) return false;
      try {
        const bytes = await decodeSized(response.clone(), size, false);
        if (globalThis.crypto?.subtle && !(await sha256Hex(bytes)).startsWith(key)) return false;
        if (url.endsWith('.json')) {
          const parsed = JSON.parse(new TextDecoder().decode(bytes));
          return !!parsed && typeof parsed === 'object' && !Array.isArray(parsed);
        }
        return true;
      } catch {
        return false;
      }
    }
    try {
      const rev = revisions.get(url);
      if (rev) return await updateAsset(url, rev, cache, signal);
      const hit = await cache.match(url);
      if (hit && await valid(hit)) return true;
      if (signal.aborted) return false;
      if (hit) await cache.delete(url);
      const response = await fetch(url, { cache: key ? 'reload' : 'no-store', signal });
      if (!await valid(response) || signal.aborted) return false;
      await cache.put(url, response);
      return true;
    } catch {
      return false;
    }
  }

  await workers(plan.catalogs.values(), async ([url, bytes, , hash]) => {
    if (!await store(url, bytes, hash)) missing.add(url);
    if (!signal.aborted) credit(bytes);
  });

  await workers(plan.jobs.values(), async job => {
    let ok = ![...job.catalogs].some(url => missing.has(url)) && await store(job.url, job.bytes, job.hash);
    const kept = new Set<string>();
    if (ok) kept.add(job.url);
    else {
      ok = true;
      for (const { url, gzip } of job.originals.values()) {
        if (signal.aborted) return;
        if (gzip && job.url !== url + '.gz' && await store(url + '.gz')) kept.add(url + '.gz');
        else if (job.url !== url && await store(url)) kept.add(url);
        else ok = false;
      }
    }
    if (ok && revisions.size) {
      try {
        for (const { url, compressed } of job.originals.values()) {
          if (!revisions.has(url) || signal.aborted) continue;
          if (!kept.has(url)) await discardStale(url, revisions, cache, signal);
          if (compressed && !kept.has(url + '.gz')) await discardStale(url + '.gz', revisions, cache, signal);
        }
      } catch {
        ok = false;
      }
    }
    if (signal.aborted) return;
    if (ok) credit(job.bytes);
    else {
      failed.add(job.url);
      for (const group of job.groups) incomplete.add(group);
    }
  });
  return { failed, incomplete };
}
