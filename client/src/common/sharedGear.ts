import { decodeSized, matchesSha256, readBounded, sha256Hex } from './sharedCache.ts';
import { rememberGearImage } from './texturePool.ts';

const root = './munew-gear/';
const player = './game-assets/Player/';
const namePattern = /^((?:CW_|HDK_)?)(Helm|Armor|Pant|Glove|Boot)(Class|Male|ElfC?|Monk)([0-9]{2,3})\.glb$/;
const slots = ['Helm', 'Armor', 'Pant', 'Glove', 'Boot'];
const limit = 1024 * 1024;
const params = new URLSearchParams(globalThis.location?.search);
const enabled = params.get('sharedGear') === '1' && !params.has('nogz') &&
  typeof DecompressionStream !== 'undefined' && !!globalThis.crypto?.subtle;
const shareImages = enabled && params.get('sharedModels') === '1';

type Entry = [key: string, size: number, packed: number, costs: number[]];
type Catalog = { sets: Record<string, Entry>; bytes: number };
type Part = number | [length: number, stride: number, unique: number, relative?: 1];
type Recipe = [length: number, hash: string, ids: number[]];
type Requests = Map<string, number>;
type Models = Map<string, Uint8Array>;
const catalogs = new Map<string, Promise<Catalog>>();
const batches = new Map<string, { names: Requests; result: Promise<Models | undefined> }>();

function check(ok: unknown): asserts ok {
  if (!ok) throw Error('Invalid gear cache');
}

function positive(value: number, max = limit) {
  check(Number.isSafeInteger(value) && value > 0 && value <= max);
}

async function read(path: string) {
  const response = await fetch(root + path, {
    cache: path.endsWith('.json') ? 'no-cache' : 'default',
    signal: AbortSignal.timeout(8000),
  });
  check(response.ok && response.body && !response.headers.get('content-type')?.includes('text/html'));
  return response;
}

async function parseIndex(response: Response): Promise<Catalog> {
  const bytes = await readBounded(response, 64 * 1024);
  return { sets: JSON.parse(new TextDecoder().decode(bytes)), bytes: bytes.length };
}

function catalog(family: string) {
  let pending = catalogs.get(family);
  if (!pending) {
    pending = read(family + '.json').then(parseIndex);
    catalogs.set(family, pending);
    pending.catch(() => catalogs.delete(family));
  }
  return pending;
}

// Invert gear.py's row dictionary and byte ranges without interpreting floats.
function blocks(data: Uint8Array, offset: number, layout: Part[]) {
  let remaining = limit;
  check(Array.isArray(layout) && layout.length <= 256);
  const result = layout.map(part => {
    const length = typeof part === 'number' ? part : part[0];
    positive(length, remaining);
    remaining -= length;
    const start = offset;
    if (typeof part === 'number') {
      offset += length;
      check(offset <= data.length);
      return data.subarray(start, offset);
    }
    check(Array.isArray(part) && (part.length === 3 || (part.length === 4 && part[3] === 1)));
    const [, stride, unique, relative] = part;
    positive(stride, 64);
    check(stride >= 24 && length % stride === 0);
    const count = length / stride;
    positive(unique, count);
    const width = unique <= (relative ? 255 : 256) ? 1 : 2;
    const table = start + count * width;
    offset = table + unique * stride;
    check(offset <= data.length);
    const out = new Uint8Array(length);
    const cuts = [0, 12, 16, relative ? 23 : 24, stride];
    // Legacy IDs are little endian. Relative distances have separate
    // low/high bytes and zero introduces the next dictionary row.
    const step = relative ? 1 : width;
    const high = relative ? count : 1;
    let next = 0;
    for (let i = 0; i < count; i++) {
      const at = start + i * step;
      const value = data[at] + (width === 2 ? data[at + high] * 256 : 0);
      const id = relative ? next - value : value;
      check(id >= 0 && id < unique);
      if (relative && value === 0) next++;
      for (let j = 1; j < cuts.length; j++) {
        const a = cuts[j - 1], n = cuts[j] - a;
        const from = table + a * unique + id * n;
        // Avoid allocating four short-lived subarray views per vertex.
        const to = i * stride + a;
        for (let k = 0; k < n; k++) out[to + k] = data[from + k];
      }
    }
    check(!relative || next === unique);
    return out;
  });
  check(offset === data.length);
  return result;
}

// The pack keeps each embedded image in its own literal block. Only
// consider complete WebP containers, never scan a mesh for embedded magic.
function webp(block: Uint8Array) {
  if (block.length < 20 || block[0] !== 82) return false;
  const view = new DataView(block.buffer, block.byteOffset, 20);
  // RIFF / WEBP followed by VP8, VP8L or VP8X.
  const kind = view.getUint32(12);
  const chunk = view.getUint32(16, true);
  return view.getUint32(0) === 0x52494646 && view.getUint32(4, true) === block.length - 8 &&
    view.getUint32(8) === 0x57454250 && (kind === 0x56503820 || kind === 0x5650384c || kind === 0x56503858) &&
    chunk > 0 && chunk + (chunk & 1) <= block.length - 20;
}

async function restore(data: Uint8Array, names: Requests) {
  const start = 4 + new DataView(data.buffer, data.byteOffset, data.length).getUint32(0, true);
  check(start <= data.length && start <= 64 * 1024);
  const [layout, files]: [Part[], Record<string, Recipe>] =
    JSON.parse(new TextDecoder().decode(data.subarray(4, start)));
  check(Object.keys(files).length <= slots.length);
  const parts = blocks(data, start, layout);
  const models: Models = new Map();
  const images = shareImages ? new Set<Uint8Array>() : undefined;
  let remaining = limit;
  await Promise.all([...names.keys()].map(async name => {
    const [size, hash, ids] = files[name];
    positive(size, remaining);
    remaining -= size;
    check(Array.isArray(ids) && ids.length <= 128);
    const out = new Uint8Array(size);
    let cursor = 0;
    for (const id of ids) {
      check(Number.isInteger(id) && id >= 0 && id < parts.length);
      if (images && typeof layout[id] === 'number' && webp(parts[id])) images.add(parts[id]);
      out.set(parts[id], cursor);
      cursor += parts[id].length;
    }
    check(cursor === size && await matchesSha256(out, hash));
    models.set(name, out);
  }));
  // Only publish verified blocks. The pool copies eligible ranges before
  // hashing so equipment never has to wait for this optional reuse.
  if (images) for (const image of images)
    void rememberGearImage(image).catch(() => {});
  return models;
}

async function load(family: string, number: string, names: Requests) {
  // A warm set can also serve a single slot without a network request.
  // Never fetch a catalog or a whole set over the network for one swap.
  const options = { cacheName: 'mu-assets-v1' };
  const local = !!globalThis.navigator?.serviceWorker?.controller && !!globalThis.caches;
  if (local) {
    await Promise.all([...names.keys()].map(async name => {
      if (await caches.match(player + name + '.gz', options) ||
          await caches.match(player + name, options)) names.delete(name);
    }));
  }
  if (!names.size) return;
  const single = names.size === 1;
  const saved = single && local && await caches.match(root + family + '.json', options);
  if (single && !saved) return;
  const { sets, bytes } = saved ? await parseIndex(saved) : await catalog(family);
  if (sets[number]) return readPack(sets[number], names, local, single, bytes);
  // A missing or damaged slot only falls back for its own GLB. The catalog
  // has already been fetched and is shared across all simultaneous misses.
  const results: Models = new Map();
  await Promise.all([...names].map(async ([name, slot]) => {
    const item = sets[number + '/' + slots[slot]];
    if (!item) return;
    try {
      const model = await readPack(item, new Map([[name, slot]]), local, single, 0);
      const file = model?.get(name);
      if (file) results.set(name, file);
    } catch { /* the caller can still fetch this original */ }
  }));
  return results;
}

async function readPack(entry: Entry, names: Requests, local: boolean, single: boolean, bytes: number) {
  const options = { cacheName: 'mu-assets-v1' };
  const [key, size, packed, costs] = entry;
  check(typeof key === 'string' && /^[0-9a-f]{32}$/.test(key));
  positive(size);
  positive(packed);
  check(Array.isArray(costs) && costs.length === slots.length);
  let separate = 0;
  for (const slot of names.values()) {
    positive(costs[slot]);
    separate += costs[slot];
  }
  const cacheOnly = single || packed + bytes + 256 >= separate;
  const response = cacheOnly
    ? local && await caches.match(root + key + '.bin', options)
    : await read(key + '.bin');
  if (!response) return;
  const bytesOnDisk = await decodeSized(response, packed, false);
  check((await sha256Hex(bytesOnDisk)).slice(0, 32) === key);
  const data = await decodeSized(new Response(bytesOnDisk as BodyInit), size, true);
  return restore(data, names);
}

// Group only simultaneous misses in the existing scene container cache.
// Never wait for a future frame or keep decoded GLBs after dispatch.
export function sharedGear(path: string) {
  if (!enabled || !path.startsWith(player)) return;
  const name = path.slice(player.length);
  const match = namePattern.exec(name);
  if (!match) return;
  const [, prefix, slot, kind, number] = match;
  const family = prefix + kind, id = family + number;
  let batch = batches.get(id);
  if (!batch) {
    const names: Requests = new Map();
    const result = Promise.resolve().then(() => {
      batches.delete(id);
      return load(family, number, names);
    }).catch(() => undefined);
    batch = { names, result };
    batches.set(id, batch);
  }
  batch.names.set(name, slots.indexOf(slot));
  return batch.result.then(models => models?.get(name)?.slice());
}
