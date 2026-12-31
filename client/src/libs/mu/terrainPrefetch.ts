// Gate / login hints share one speculative queue. The real loader must not
// queue behind a different warp (or a slow, abandoned network request).
const LIMIT = 3;
type Read = (url: string, files?: ReadonlySet<string>) => Promise<Uint8Array>;
type Entry = { bytes: Promise<Uint8Array>; settled: boolean };

export function terrainPrefetch(read: Read) {
  const entries = new Map<string, Entry>();
  let target: number | undefined;
  let wanted: ReadonlySet<string> = new Set();
  let waiting = new Set<string>();
  let running = 0;

  function start(url: string, files?: ReadonlySet<string>, speculative = false) {
    waiting.delete(url);
    const hit = entries.get(url);
    if (hit) return hit.bytes;
    const entry = { bytes: read(url, files), settled: false };
    entries.set(url, entry);
    if (speculative) running++;
    function finish(ok: boolean) {
      entry.settled = true;
      // Retain only the current hint. Grass reads (not in the terrain
      // list) share work while pending but never accumulate across maps.
      if ((!ok || !wanted.has(url)) && entries.get(url) === entry) entries.delete(url);
      if (speculative) {
        running--;
        pump();
      }
    }
    entry.bytes.then(() => finish(true), () => finish(false));
    return entry.bytes;
  }

  function pump() {
    while (running < LIMIT && waiting.size) {
      const next = waiting.values().next().value!;
      start(next, wanted, true);
    }
  }

  function prune(keep: ReadonlySet<string>) {
    // A -> B -> A may still reuse A's in-flight reads. Their completion
    // handler drops them if nobody wants them by then.
    for (const [url, entry] of entries) if (entry.settled && !keep.has(url)) entries.delete(url);
  }

  function hint<T extends number>(
    map: T, list: (map: T) => string[],
    plan?: (files: string[]) => Promise<{ order: string[] } | undefined> | undefined
  ) {
    if (map === target) return; // Login may hint the same world every frame.
    const files = list(map);
    target = map;
    wanted = new Set(files);
    prune(wanted);
    // The scenery warmer also needs the object list. Start it immediately,
    // plus one image that needn't wait for the first gzip probe.
    const pending = plan?.(files);
    const owner = wanted;
    waiting = new Set([
      ...files.filter(f => f.endsWith('.obj')),
      ...files.filter(f => f.endsWith('/TerrainLight.OZJ')),
      ...(pending ? files.slice(0, 5) : files),
    ]);
    if (pending) {
      const addTiles = (hint?: { order: string[] }) => {
        if (wanted !== owner) return; // consumed or superseded during the catalog read
        for (const file of hint?.order ?? files.slice(5)) waiting.add(file);
        pump();
      };
      pending.then(addTiles, () => addTiles());
    }
    pump();
  }

  function consume(url: string, files?: ReadonlySet<string>, signal?: AbortSignal) {
    signal?.throwIfAborted();
    if (target !== undefined && files) {
      // prepareTerrain takes its whole set synchronously in a single turn.
      // Drop any other destination and let demand start every queued URL.
      target = undefined;
      waiting.clear();
      wanted = new Set();
      prune(files);
    }
    const bytes = start(url, files);
    const entry = entries.get(url)!;
    // The parser can transfer the backing ArrayBuffer to a worker.
    entries.delete(url);
    if (signal && !entry.settled) {
      // Return only pending reads. Settled buffers may already be detached.
      // A cancelled consumer checks its signal before parsing or decoding.
      const handBack = () => {
        // Only another destination benefits from reusing a cancelled read.
        // A timed-out attempt must let its retry start a fresh download.
        if (signal.reason?.name === 'TimeoutError') return;
        if (!entry.settled && !entries.has(url)) entries.set(url, entry);
      };
      const done = () => signal.removeEventListener('abort', handBack);
      signal.addEventListener('abort', handBack, { once: true });
      bytes.then(done, done);
    }
    return bytes;
  }

  return { hint, consume, fetch: (url: string, files?: ReadonlySet<string>) => start(url, files) };
}
