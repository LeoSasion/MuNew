import { decodeModelBody, maxModel } from './modelCodec.ts';

const keyPattern = /^[0-9a-f]{32}$/;
const maxBundle = 256 * 1024;
// A string body is a v96 standalone model with empty image slots. Bundles
// omit those slots. Numeric image references address the same inflated bundle.
// An optional fourth field estimates the extra bytes of a cold, single
// bundle read compared with this member's own gzip URL.
export type Bundle = readonly [key: string, offset: number, total: number, extra?: number];
type PackedBody = readonly [key: string, inflated: number, positions?: 'xyz'];
export type Part = readonly [offset: number, length: number, image: string | number];
export type Recipe = readonly [sha: string, body: string | Bundle | PackedBody, size: number, parts: readonly Part[]];

export function bodySize(body: Recipe[1], size: number) {
  return typeof body === 'string' ? size : typeof body[2] === 'number' ? body[2] : body[1];
}

export function valid(value: unknown): value is Recipe {
  if (!Array.isArray(value) || value.length !== 4) return false;
  const [sha, body, size, parts] = value;
  if (!Number.isSafeInteger(size) || size < 28 || size > maxModel ||
      typeof sha !== 'string' || !/^[0-9a-f]{64}$/.test(sha) ||
      !Array.isArray(parts) || parts.length > 64) return false;
  const packed = Array.isArray(body) &&
    (body.length === 2 || (body.length === 3 && body[2] === 'xyz'));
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

  let end = 28, compact = size, firstImage = Infinity;
  for (const part of parts) {
    if (!Array.isArray(part) || part.length !== 3) return false;
    const [at, n, key] = part;
    if (!Number.isSafeInteger(at) || at < end || !Number.isSafeInteger(n) || n < 1 || at + n > size)
      return false;
    if (typeof key === 'string') {
      if (!keyPattern.test(key)) return false;
    } else {
      if (packed || typeof body === 'string' || !Number.isSafeInteger(key) || key < 0 || key + n > body[2])
        return false;
      firstImage = Math.min(firstImage, key);
    }
    end = at + n;
    compact -= n;
  }
  if (packed || typeof body === 'string') return true;
  const last = body[1] + compact;
  return last <= body[2] && last <= firstImage;
}

// Both the build and the runtime use the same validated recipe. Sources
// are immutable, and each caller checks the result against the original.
export function restoreModel(
  [, body, size, parts]: Recipe,
  source: Uint8Array,
  tiles: readonly (Uint8Array | undefined)[]
): Uint8Array | undefined {
  if (source.length !== bodySize(body, size)) return;
  if (typeof body !== 'string' && typeof body[2] !== 'number') {
    const model = decodeModelBody(source, size, body[2] === 'xyz');
    if (!model) return;
    for (const [i, [at, n]] of parts.entries()) {
      const image = tiles[i];
      if (image?.length !== n) return;
      model.set(image, at);
    }
    return model;
  }
  // The caller may mutate or transfer the result. Never expose the shared buffer.
  const model = new Uint8Array(size);
  let cursor = typeof body === 'string' ? 0 : body[1];
  let end = 0;
  for (const [i, [at, n, key]] of parts.entries()) {
    model.set(source.subarray(cursor, cursor + at - end), end);
    // Skip image placeholders in standalone bodies. Bundles omit them.
    cursor += at - end + (typeof body === 'string' ? n : 0);
    const image = typeof key === 'number' ? source.subarray(key, key + n) : tiles[i];
    if (image?.length !== n) return;
    model.set(image, at);
    end = at + n;
  }
  model.set(source.subarray(cursor, cursor + size - end), end);
  return model;
}
