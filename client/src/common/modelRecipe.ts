import { decodeModelBody, maxModel } from './modelCodec.ts';

const keyPattern = /^[0-9a-f]{32}$/;
const maxBundle = 256 * 1024;
// A string body is a v96 standalone model with empty image slots. Bundles
// omit those slots. Numeric image references address the same inflated bundle.
// An optional fourth field estimates the extra bytes of a cold, single
// bundle read compared with this member's own gzip URL.
export type Bundle = readonly [key: string, offset: number, total: number, extra?: number];
type PackedBody = readonly [key: string, inflated: number, layout?: 'xyz' | 'pred'];
export type Part = readonly [offset: number, length: number, image: string | number] |
  readonly [offset: number, length: number, image: string, start: number, total: number];

// Concatenated images are read once, then sliced at their original byte boundaries.
export function imageSize(part: Part) {
  return part.length === 5 ? part[4] : part[1];
}

type MapLabels = readonly [from: string, to: string, offsets: readonly number[]];
export type Recipe = readonly [
  sha: string, body: string | Bundle | PackedBody, size: number, parts: readonly Part[], labels?: MapLabels
];

// Only equal-width map numbers inside an exact JSON name field can differ.
// Offsets refer to the restored GLB's bytes, never UTF-16 string positions.
const labelPrefix = '"name":"Object';
function validLabels(value: unknown, end: number): value is MapLabels {
  if (!Array.isArray(value) || value.length !== 3) return false;
  const [from, to, offsets] = value;
  if (typeof from !== 'string' || !/^[0-9]{1,4}$/.test(from) ||
      typeof to !== 'string' || !/^[0-9]{1,4}$/.test(to) || from.length !== to.length || from === to ||
      !Array.isArray(offsets) || !offsets.length || offsets.length > 64) return false;
  let next = 20 + labelPrefix.length;
  for (const at of offsets) {
    if (!Number.isSafeInteger(at) || at < next || at + from.length >= end) return false;
    next = at + from.length + 1 + labelPrefix.length;
  }
  return true;
}

export function bodyKey(body: Recipe[1]) {
  return typeof body === 'string' ? body : body[0];
}

export function bodySize(body: Recipe[1], size: number) {
  return typeof body === 'string' ? size : typeof body[2] === 'number' ? body[2] : body[1];
}

export function valid(value: unknown): value is Recipe {
  if (!Array.isArray(value) || (value.length !== 4 && value.length !== 5)) return false;
  const [sha, body, size, parts] = value;
  if (!Number.isSafeInteger(size) || size < 28 || size > maxModel ||
      typeof sha !== 'string' || !/^[0-9a-f]{64}$/.test(sha) ||
      !Array.isArray(parts) || parts.length > 64) return false;
  const packed = Array.isArray(body) &&
    (body.length === 2 || (body.length === 3 && (body[2] === 'xyz' || body[2] === 'pred')));
  if (!packed && !parts.length) return false;
  if (packed) {
    if (typeof body[0] !== 'string' || !keyPattern.test(body[0]) ||
        !Number.isSafeInteger(body[1]) || body[1] < 5 || body[1] > maxModel) return false;
  } else if (typeof body === 'string') {
    if (!keyPattern.test(body)) return false;
  } else if (!Array.isArray(body) || (body.length !== 3 && body.length !== 4) ||
      (body.length === 4 && (!Number.isSafeInteger(body[3]) || body[3] <= 0 || body[3] > 8192)) ||
      typeof body[0] !== 'string' ||
      !keyPattern.test(body[0]) || !Number.isSafeInteger(body[1]) || body[1] < 0 ||
      !Number.isSafeInteger(body[2]) || body[2] > maxBundle || size > maxBundle) return false;

  // Whole images only need their length. A shared atlas can arrive in any
  // order, but its distinct ranges must form one chain from zero to total.
  const images = new Map<string, number | { total: number; slices: Map<number, number> }>();
  let end = 28, compact = size, firstImage = Infinity;
  for (const part of parts) {
    if (!Array.isArray(part) || (part.length !== 3 && part.length !== 5)) return false;
    const [at, n, key] = part;
    if (!Number.isSafeInteger(at) || at < end || !Number.isSafeInteger(n) || n < 1 || at + n > size)
      return false;
    if (typeof key === 'string') {
      if (!keyPattern.test(key)) return false;
      const total = part.length === 5 ? part[4] : n;
      const start = part.length === 5 ? part[3] : 0;
      if (part.length === 5 && (!Number.isSafeInteger(start) || start < 0 ||
          !Number.isSafeInteger(total) || total > maxBundle || start + n > total)) return false;
      const image = images.get(key);
      if (n === total) {
        if (image !== undefined && image !== n) return false;
        images.set(key, n);
      } else if (image === undefined) {
        images.set(key, { total, slices: new Map([[start, n]]) });
      } else {
        if (typeof image === 'number' || image.total !== total ||
            (image.slices.has(start) && image.slices.get(start) !== n)) return false;
        image.slices.set(start, n);
      }
    } else {
      if (part.length !== 3 || packed || typeof body === 'string' || !Number.isSafeInteger(key) || key < 0 || key + n > body[2])
        return false;
      firstImage = Math.min(firstImage, key);
    }
    end = at + n;
    compact -= n;
  }
  if (value.length === 5 && !validLabels(value[4], (parts[0]?.[0] ?? size) - 8)) return false;
  // Every consumer uses the whole image file. A malformed index must not
  // make a tiny GLB fetch an unrelated tail or overlapping image ranges.
  for (const image of images.values()) {
    if (typeof image === 'number') continue;
    const { total, slices } = image;
    let cursor = 0;
    for (let i = 0; i < slices.size; i++) {
      const n = slices.get(cursor);
      if (!n) return false;
      cursor += n;
    }
    if (cursor !== total) return false;
  }
  if (packed || typeof body === 'string') return true;
  const last = body[1] + compact;
  return last <= body[2] && last <= firstImage;
}

// Both the build and the runtime use the same validated recipe. Sources
// are immutable, and each caller checks the result against the original.
export function restoreModel(
  entry: Recipe,
  source: Uint8Array,
  tiles: readonly (Uint8Array | undefined)[]
): Uint8Array | undefined {
  const model = restoreBody(entry, source, tiles);
  if (!model || entry.length === 4) return model;
  if (entry.length !== 5 || model.length < 28) return;
  const header = new DataView(model.buffer, model.byteOffset, model.length);
  const end = 20 + header.getUint32(12, true);
  if (header.getUint32(0) !== 0x676c5446 || header.getUint32(4, true) !== 2 ||
      header.getUint32(8, true) !== model.length || header.getUint32(16) !== 0x4a534f4e ||
      end % 4 || end + 8 > model.length || header.getUint32(end + 4) !== 0x42494e00 ||
      header.getUint32(end, true) !== model.length - end - 8 ||
      entry[3].some(([at]) => at < end + 8) || !validLabels(entry[4], end)) return;
  const [from, to, offsets] = entry[4];
  const expected = labelPrefix + from + '/';
  for (const at of offsets) {
    const start = at - labelPrefix.length;
    for (let i = 0; i < expected.length; i++)
      if (model[start + i] !== expected.charCodeAt(i)) return;
    for (let i = 0; i < to.length; i++) model[at + i] = to.charCodeAt(i);
  }
  return model;
}

function restoreBody(
  [, body, size, parts]: Recipe,
  source: Uint8Array,
  tiles: readonly (Uint8Array | undefined)[]
): Uint8Array | undefined {
  if (source.length !== bodySize(body, size)) return;
  // A decoded body already includes the gaps. Standalone bodies have
  // placeholders for the images, while bundles omit them entirely.
  const packed = typeof body !== 'string' && typeof body[2] !== 'number';
  const model = packed
    ? decodeModelBody(source, size, body[2] === 'pred' ? 'pred' : body[2] === 'xyz')
    : new Uint8Array(size);
  if (!model) return;
  let cursor = typeof body === 'string' ? 0 : body[1];
  let end = 0;
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i], [at, n, key] = part;
    if (!packed) {
      if (at > end) model.set(source.subarray(cursor, cursor + at - end), end);
      cursor += at - end + (typeof body === 'string' ? n : 0);
    }
    let image = tiles[i];
    if (typeof key === 'number') {
      if (packed) return;
      image = source.subarray(key, key + n);
    } else {
      if (!image || image.length !== imageSize(part)) return;
      if (part.length === 5) image = image.subarray(part[3], part[3] + n);
    }
    if (image.length !== n) return;
    model.set(image, at);
    end = at + n;
  }
  if (!packed && end < size) model.set(source.subarray(cursor, cursor + size - end), end);
  return model;
}
