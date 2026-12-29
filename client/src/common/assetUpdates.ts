// Binary group index, in the same order as the rows of the download picker.
// For each original, then its optional .gz: one SHA-256 prefix for a small
// file, otherwise one per fixed block. Lengths come from the picker.
import type { AssetGroup } from './downloadPlan.ts';
import { decodeSized, sha256Hex } from './sharedCache.ts';

export const BLOCK = 128 * 1024;
export const DIGEST = 16;
export const MAX_UPDATES = 16 * 1024 * 1024;
export const blockCount = (size: number) => Math.max(1, Math.ceil(size / BLOCK));

type Revision = {
  size: number;
  hashes: Uint8Array;
  plain?: Revision;
};

export type Revisions = Map<string, Revision>;

function usable(r: Response) {
  return !r.headers.get('content-type')?.toLowerCase().includes('text/html');
}

export async function readUpdates(
  url: string, slot: string, groups: AssetGroup[], revisions: Revisions, cache: Cache, signal: AbortSignal
) {
  const [key, size] = groups[0].updates!;
  if (!/^[a-f0-9]{64}$/.test(key) || !Number.isSafeInteger(size) ||
      size < DIGEST || size > MAX_UPDATES || size % DIGEST) throw Error('Invalid asset update index');
  if (!globalThis.crypto?.subtle) throw Error('Asset verification requires HTTPS or localhost');

  async function verify(response: Response) {
    if (response.status !== 200 || !usable(response)) throw Error('Missing asset update index');
    const bytes = await decodeSized(response, size, false);
    if (await sha256Hex(bytes) !== key) throw Error('Corrupt asset update index');
    return bytes;
  }

  const hit = await cache.match(slot);
  const saved = hit && await verify(hit).catch(() => undefined);
  signal.throwIfAborted();
  const bytes = saved ?? await verify(await fetch(url, { cache: 'reload', signal }));
  for (const group of groups) {
    let pos = 0;
    function record(path: string, length: number, plain?: Revision) {
      if (!Number.isSafeInteger(length) || length < 0) throw Error('Invalid asset size');
      const end = pos + blockCount(length) * DIGEST;
      if (end > size) throw Error('Truncated asset update index');
      const entry = { size: length, hashes: bytes.subarray(pos, end), plain };
      revisions.set(path, entry);
      pos = end;
      return entry;
    }
    for (const [dir, rows] of group.dirs) {
      for (const [name, raw, gz] of rows) {
        const path = dir + name;
        const plain = record(path, raw);
        if (gz) record(path + '.gz', gz, plain);
      }
    }
    if (pos !== size) throw Error('Unexpected asset update records');
  }
  if (!saved && !signal.aborted) await cache.put(slot, new Response(bytes as BodyInit));
}

async function matches(blob: Blob, rev: Revision, i: number) {
  const start = i * DIGEST;
  const sha = new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()));
  for (let n = 0; n < DIGEST; n++) if (sha[n] !== rev.hashes[start + n]) return false;
  return true;
}

async function valid(blob: Blob, rev: Revision, signal: AbortSignal): Promise<boolean> {
  if (blob.size === rev.size) {
    const count = blockCount(rev.size);
    for (let i = 0; i < count; i++) {
      signal.throwIfAborted();
      const part = count === 1 ? blob : blob.slice(i * BLOCK, (i + 1) * BLOCK);
      if (!(await matches(part, rev, i))) return false;
    }
    return true;
  }
  return false;
}

// Some hosts send .gz with Content-Encoding: gzip. The browser then exposes
// the plain file. Never mix offsets from those two representations.
async function complete(blob: Blob, rev: Revision, signal: AbortSignal) {
  return await valid(blob, rev, signal) || (!!rev.plain && await valid(blob, rev.plain, signal));
}

async function changedRanges(old: Blob, rev: Revision, signal: AbortSignal) {
  const count = blockCount(rev.size);
  const spans: [number, number][] = [];
  let changed = 0;
  for (let i = 0; i < count; i++) {
    signal.throwIfAborted();
    const start = i * BLOCK, end = Math.min(start + BLOCK, rev.size);
    if (end <= old.size && await matches(old.slice(start, end), rev, i)) continue;
    const last = spans.at(-1);
    if (last?.[1] === start) last[1] = end;
    else spans.push([start, end]);
    changed += end - start;
    if (spans.length > 4 || changed > rev.size * 0.75) return;
  }
  return spans;
}

async function patch(
  url: string, old: Blob, rev: Revision, spans: [number, number][], signal: AbortSignal
): Promise<Blob | undefined> {
  const pieces: Blob[] = [];
  let offset = 0;
  for (const [start, end] of spans) {
    signal.throwIfAborted();
    const res = await fetch(url, {
      cache: 'reload', signal, headers: { Range: `bytes=${start}-${end - 1}` },
    });
    // A static host can ignore Range. Use its full body without asking twice.
    if (res.status === 200 && usable(res)) {
      const body = await res.blob();
      if (await complete(body, rev, signal)) return body;
      return;
    }
    if (res.status !== 206 || !usable(res) ||
        res.headers.get('Content-Range') !== `bytes ${start}-${end - 1}/${rev.size}` ||
        !['identity', null].includes(res.headers.get('Content-Encoding'))) {
      await res.body?.cancel();
      return;
    }
    const part = await res.blob();
    const sub = { size: end - start, hashes: rev.hashes.subarray(start / BLOCK * DIGEST) };
    if (!await valid(part, sub, signal)) return;
    pieces.push(old.slice(offset, start), part);
    offset = end;
  }
  pieces.push(old.slice(offset, rev.size));
  return new Blob(pieces, { type: old.type });
}

// Switching from original GLBs to shared models must not fetch a second
// representation of an asset we can already verify in the worker cache.
export async function currentAsset(
  url: string, revisions: Revisions, cache: Cache, signal: AbortSignal
) {
  const rev = revisions.get(url);
  if (!rev || signal.aborted) return false;
  const hit = await cache.match(url);
  return hit?.status === 200 && usable(hit) && await complete(await hit.blob(), rev, signal);
}

export async function updateAsset(
  url: string, rev: Revision, cache: Cache, signal: AbortSignal
) {
  const hit = await cache.match(url);
  let replacement: Blob | undefined;
  if (hit?.status === 200 && usable(hit)) {
    const old = await hit.blob();
    if (blockCount(rev.size) === 1) {
      if (await complete(old, rev, signal)) return true;
    } else {
      if (rev.plain && await valid(old, rev.plain, signal)) return true;
      const spans = await changedRanges(old, rev, signal);
      if (spans && !spans.length && old.size === rev.size) return true;
      if (spans) {
        // The old body remains intact until every new block has passed.
        replacement = await patch(url, old, rev, spans, signal).catch(() => undefined);
      }
    }
  }
  signal.throwIfAborted();
  if (!replacement) {
    const res = await fetch(url, { cache: 'reload', signal });
    if (res.status !== 200 || !usable(res)) return false;
    replacement = await res.blob();
    if (!await complete(replacement, rev, signal)) return false;
  }
  signal.throwIfAborted();
  // Drop 206, Content-Range, Content-Encoding and validators from the source.
  // The service worker always needs a complete, readable representation.
  await cache.put(url, new Response(replacement, {
    headers: { 'Content-Length': String(replacement.size) },
  }));
  return true;
}

// An old plain file can mask a freshly downloaded shared pack, and an old
// .gz can mask a successful plain fallback. Keep still-valid alternatives.
export async function discardStale(
  url: string, revisions: Revisions, cache: Cache, signal: AbortSignal
) {
  const hit = await cache.match(url);
  if (!hit || signal.aborted) return;
  const rev = revisions.get(url);
  if (rev && hit.status === 200 && usable(hit) && await complete(await hit.blob(), rev, signal)) return;
  if (!signal.aborted) await cache.delete(url);
}
