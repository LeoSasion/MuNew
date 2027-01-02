// Lossless counterpart of model_codec.py. The output is still the original
// GLB, including JSON spelling, alignment, signed zeros and all key times.
import { recentEntries } from './sharedCache.ts';

export const maxModel = 8 * 1024 * 1024;
const bindings = recentEntries<Uint8Array>(128, 256 * 1024, bytes => bytes.length);

function integer(value: unknown, low: number, high: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= low && value <= high;
}

// The signatures reproduce canonical serialized GLB fields only. Keep
// offsets, input/output indices and array sizes bounded before expansion.
function prediction(signature: number[]) {
  const objects = [];
  if (signature[0] === -2) {
    const [, clip, view, count, first, ...codes] = signature;
    if (!integer(clip, 0, 65535) || !integer(view, 0, 65535) ||
        !integer(count, 1, 262144) || !integer(codes.length, 1, 1024)) return;
    let byteOffset = first;
    for (const code of codes) {
      if (!integer(code, 0, 131071) || !integer(byteOffset, 0, maxModel)) return;
      const rotation = code & 1;
      objects.push({
        name: 'anim_' + clip + '_bone_' + (code >> 1) + (rotation ? '_R' : '_T'),
        type: rotation ? 'VEC4' : 'VEC3', componentType: 5126, count, bufferView: view, byteOffset,
      });
      byteOffset += count * (rotation ? 16 : 12);
    }
  } else {
    const [, input, ...deltas] = signature;
    if (!integer(input, 0, 65535) || !integer(deltas.length, 1, 1024)) return;
    let output = input;
    for (const delta of deltas) {
      if (!integer(delta, -65535, 65535) || !integer(output + delta, 0, 65535)) return;
      output += delta;
      objects.push({ input, output, interpolation: 'LINEAR' });
    }
  }
  return new TextEncoder().encode(JSON.stringify(objects).slice(1, -1));
}

// Only immutable serialized skin/channel maps are reusable between models.
// Never share the live joints, transforms, animation state or returned bytes.
function binding(signature: unknown) {
  if (!Array.isArray(signature) || !integer(signature.length, 1, 1029)) return;
  if (signature[0] === -2 || signature[0] === -3) return prediction(signature);
  if (signature.length > 1024) return;
  const skin = signature[0] === -1;
  if (skin ? signature.length !== 3 || !integer(signature[1], 0, 65535) ||
      !integer(signature[2], 1, 1024) : !signature.every(n => integer(n, 0, 131071))) return;
  const key = signature.join(',');
  const cached = bindings.get(key);
  if (cached) return cached;
  const value = skin ? {
    skeleton: signature[1],
    joints: Array.from({ length: signature[2] }, (_, i) => signature[1] + i),
  } : signature.map((code, sampler) => ({
    sampler, target: { node: code >> 1, path: code & 1 ? 'rotation' : 'translation' },
  }));
  const result = new TextEncoder().encode(JSON.stringify(value));
  bindings.set(key, result);
  return result;
}

type Positions = { indices: Uint16Array; data: number; count: number; unit: number };

type Table = {
  width: number; count: number; unique: number; unit: number;
  ids: number; data: number; row: number; next: number; positions?: Positions;
};

// A position ID refers to the exact 12 input bytes, never a rounded value.
// The same point can have different UVs, normals, joints or vertex colours.
function positionMap(src: Uint8Array, start: number, rows: number, count: number) {
  const indices = new Uint16Array(rows);
  let next = 0;
  for (let i = 0; i < rows; i++) {
    const distance = src[start + i] | (count > 255 ? src[start + rows + i] << 8 : 0);
    const id = distance ? next - distance : next++;
    if (id < 0 || id >= count) return;
    indices[i] = id;
  }
  if (next === count) return indices;
}

export function decodeModelBody(
  source: Uint8Array, size: number, expectPositions?: boolean | 'pred'
): Uint8Array | undefined {
  if (!integer(size, 28, maxModel) || !integer(source.length, 5, maxModel)) return;
  const length = new DataView(source.buffer, source.byteOffset, 4).getUint32(0, true);
  if (!integer(length, 1, Math.min(1024 * 1024, source.length - 4))) return;
  let header;
  try {
    header = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(source.subarray(4, 4 + length)));
  } catch {
    return;
  }
  if (!Array.isArray(header) || header.length !== 3) return;
  const [layouts, signatures, ranges] = header;
  if (!Array.isArray(layouts) || layouts.length > 64 ||
      !Array.isArray(signatures) || signatures.length > 256 ||
      !Array.isArray(ranges) || !integer(ranges.length, 1, 32768)) return;

  const tables: Table[] = [];
  let literal = 4 + length, bytes = 0;
  for (const layout of layouts) {
    if (!Array.isArray(layout) || (layout.length !== 4 && layout.length !== 5)) return;
    const [width, count, unique, unit] = layout;
    if ((width !== 4 && !integer(width, 12, 64)) || !integer(count, 1, 262144) ||
        !integer(unique, 0, Math.min(65535, count - 1)) ||
        (unit !== width && unit !== 4 && unit !== 1) || width % unit) return;
    const ids = literal;
    const base = ids + (unique ? count * (unique <= 255 ? 1 : 2) : 0);
    bytes += width * count;
    if (bytes > size) return;
    if (layout.length === 5) {
      const n = layout[4];
      if (![24, 28, 32, 36].includes(width) || (unit !== 1 && unit !== 4) ||
          !integer(n, 1, unique - 1)) return;
      const coords = base + unique * (n <= 255 ? 1 : 2);
      const data = coords + 12 * n;
      literal = data + (width - 12) * unique;
      if (literal > source.length) return;
      const indices = positionMap(source, base, unique, n);
      if (!indices) return;
      tables.push({ width, count, unique, unit: 4, ids, data, row: 0, next: 0,
        positions: { indices, data: coords, count: n, unit } });
    } else {
      literal = base + width * (unique || count);
      if (literal > source.length) return;
      tables.push({ width, count, unique, unit, ids, data: base, row: 0, next: 0 });
    }
  }
  const predicted = signatures.some(s => Array.isArray(s) && (s[0] === -2 || s[0] === -3));
  if (expectPositions !== undefined &&
      expectPositions !== (predicted ? 'pred' : tables.some(t => !!t.positions))) return;

  const maps = new Map<number, Uint8Array>();
  const out = new Uint8Array(size);
  let pos = 0;
  for (const span of ranges) {
    if (!Array.isArray(span) || span.length !== 3) return;
    const [gap, n, id] = span;
    if (!integer(gap, 0, source.length - literal) || !integer(n, 1, size - pos - gap) ||
        !integer(id, -signatures.length, tables.length - 1)) return;
    if (gap) out.set(source.subarray(literal, literal + gap), pos);
    literal += gap;
    pos += gap;
    if (id < 0) {
      const value = maps.get(id) ?? binding(signatures[-id - 1]);
      if (value?.length !== n) return;
      maps.set(id, value);
      out.set(value, pos);
      pos += n;
      continue;
    }

    const t = tables[id];
    const { width, count, unique, unit, ids, data, positions } = t;
    if (n % width || n / width > count - t.row) return;
    // Raw rows span successive ranges of the same table. Copy only the
    // requested run, even if another table is interleaved in the output.
    if (!unique && unit === width) {
      const start = data + t.row * width;
      out.set(source.subarray(start, start + n), pos);
      t.row += n / width;
      pos += n;
      continue;
    }
    const end = pos + n;
    const stride = unit * (unique || count);
    while (pos < end) {
      let index = t.row++;
      if (unique) {
        const distance = source[ids + index] | (unique > 255 ? source[ids + count + index] << 8 : 0);
        index = distance ? t.next - distance : t.next++;
        if (index < 0 || index >= unique) return;
      }
      if (positions) {
        const step = positions.unit;
        let src = positions.data + step * positions.indices[index];
        for (let j = 0; j < 12; j += step, src += step * positions.count)
          for (let b = 0; b < step; b++) out[pos++] = source[src + b];
      }
      // Rows are stored verbatim or split into byte/word columns. Read
      // straight into the final buffer, even when a table spans many clips.
      for (let p = data + unit * index, j = positions ? 12 : 0; j < width; j += unit, p += stride)
        for (let b = 0; b < unit; b++) out[pos++] = source[p + b];
    }
  }
  if (maps.size !== signatures.length || tables.some(t => t.row !== t.count || t.next !== t.unique) ||
      size - pos !== source.length - literal) return;
  if (pos < size) out.set(source.subarray(literal), pos);
  return out;
}
