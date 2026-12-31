import {
  assetResponse, catalogCache, decodeSized, fetchShared, hasCacheWorker, matchLocal, matchesSha256, readBounded, verifiedBytes,
} from './sharedCache.ts';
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
const catalogs = catalogCache<Catalog>(15);
const batches = new Map<string, { names: Requests; result: Promise<Models | undefined> }>();

function check(ok: unknown): asserts ok {
  if (!ok) throw Error('Invalid gear cache');
}

function positive(value: number, max = limit) {
  check(Number.isSafeInteger(value) && value > 0 && value <= max);
}

async function parseIndex(response: Response): Promise<Catalog> {
  check(assetResponse(response));
  const bytes = await readBounded(response, 64 * 1024);
  return { sets: JSON.parse(new TextDecoder().decode(bytes)), bytes: bytes.length };
}

const downloadIndex = (family: string) => fetchShared(root + family + '.json').then(parseIndex);

// Invert gear.py's row dictionary and byte ranges without interpreting floats.
function blocks(data: Uint8Array, offset: number, layout: Part[], targets: Uint8Array[]) {
  let remaining = limit;
  const images: Uint8Array[] = [];
  for (let block = 0; block < layout.length; block++) {
    const part = layout[block], out = targets[block];
    const length = typeof part === 'number' ? part : part[0];
    positive(length, remaining);
    remaining -= length;
    const start = offset;
    if (typeof part === 'number') {
      offset += length;
      check(offset <= data.length);
      if (out) {
        const bytes = data.subarray(start, offset);
        out.set(bytes);
        if (shareImages && webp(bytes)) images.push(bytes);
      }
      continue;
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
      // Validate even an unrequested slot, but don't expand its vertices.
      if (!out) continue;
      for (let j = 1; j < cuts.length; j++) {
        const a = cuts[j - 1], n = cuts[j] - a;
        const from = table + a * unique + id * n;
        // Avoid allocating four short-lived subarray views per vertex.
        const to = i * stride + a;
        for (let k = 0; k < n; k++) out[to + k] = data[from + k];
      }
    }
    check(!relative || next === unique);
  }
  check(offset === data.length);
  return images;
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
  check(Array.isArray(layout) && layout.length <= 256 && Object.keys(files).length <= slots.length);
  // Decode into the first GLB using each block. The other slots receive
  // independent copies of just the blocks they share with that GLB.
  const targets: Uint8Array[] = [];
  const copies: [Uint8Array, Uint8Array][] = [];
  const models: Models = new Map();
  let remaining = limit;
  for (const name of names.keys()) {
    const [size, , ids] = files[name];
    positive(size, remaining);
    remaining -= size;
    check(Array.isArray(ids) && ids.length <= 128);
    const out = new Uint8Array(size);
    let cursor = 0;
    for (const id of ids) {
      check(Number.isInteger(id) && id >= 0 && id < layout.length);
      const part = layout[id];
      const n = typeof part === 'number' ? part : part[0];
      positive(n, size - cursor);
      const target = out.subarray(cursor, cursor + n);
      if (targets[id]) copies.push([target, targets[id]]);
      else targets[id] = target;
      cursor += n;
    }
    check(cursor === size);
    models.set(name, out);
  }
  const images = blocks(data, start, layout, targets);
  for (const [target, source] of copies) target.set(source);
  await Promise.all([...models].map(async ([name, out]) => check(await matchesSha256(out, files[name][1]))));
  // Only publish verified blocks. The pool copies eligible ranges before
  // hashing so equipment never has to wait for this optional reuse.
  for (const image of images) void rememberGearImage(image).catch(() => {});
  return models;
}

async function load(family: string, number: string, names: Requests) {
  // A warm set can also serve a single slot without a network request.
  // Never fetch a catalog or a whole set over the network for one swap.
  const local = hasCacheWorker();
  if (local) {
    await Promise.all([...names.keys()].map(async name => {
      if (await matchLocal(player + name + '.gz') ||
          await matchLocal(player + name)) names.delete(name);
    }));
  }
  if (!names.size) return;
  const single = names.size === 1;
  const saved = single && local && await matchLocal(root + family + '.json');
  if (single && !saved) return;
  const catalog = saved ? await parseIndex(saved) : await catalogs.get(family, downloadIndex, true);
  if (!catalog) return;
  const { sets, bytes } = catalog;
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
    ? local && await matchLocal(root + key + '.bin')
    : await fetchShared(root + key + '.bin');
  if (!response) return;
  const bytesOnDisk = await verifiedBytes(response, packed, key, 'gear pack');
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
  // The batch closes before loading begins. All duplicate copies are
  // made in these promise reactions before any caller can transfer a GLB.
  const duplicate = batch.names.has(name);
  if (!duplicate) batch.names.set(name, slots.indexOf(slot));
  return batch.result.then(models => {
    const bytes = models?.get(name);
    return duplicate ? bytes?.slice() : bytes;
  });
}
