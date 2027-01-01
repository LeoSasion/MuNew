// Retain the two resolved S6 layer IDs and coverage at the four corners.
// Empty overlay ID -1 becomes 255, the world's unused texture slot.
export const SIDE = 256;
export const STRIDE = 6;

export function packMoor(layers: Int16Array, colours: ArrayLike<number>) {
  if (layers.length !== SIDE * SIDE * 8 || colours.length !== SIDE * SIDE * 16)
    throw Error('Expected four layer pairs and four RGBA values per terrain cell.');
  const map = new Uint8Array(STRIDE * SIDE * SIDE);
  for (let i = 0; i < SIDE * SIDE; i++) {
    const k = i * STRIDE;
    map[k] = layers[i * 8];
    map[k + 1] = layers[i * 8 + 1];
    for (let corner = 0; corner < 4; corner++)
      map[k + corner + 2] = Math.round(255 * colours[i * 16 + 3 + corner * 4]);
  }
  return map;
}

export function coverage(map: Uint8Array, k: number, x: number, z: number) {
  return (
    (x > z
      ? map[k + 2] * (1 - x) + map[k + 3] * (x - z) + map[k + 4] * z
      : map[k + 2] * (1 - z) + map[k + 5] * (z - x) + map[k + 4] * x) / 255
  );
}

function tileAt(p: Float32Array, k: number) {
  const x = p[k],
    z = -p[k + 2];
  if (
    !Number.isInteger(x) ||
    !Number.isInteger(z) ||
    x < 0 ||
    x >= SIDE ||
    z < 0 ||
    z >= SIDE ||
    p[k + 3] !== x + 1 ||
    p[k + 5] !== -z ||
    p[k + 6] !== x + 1 ||
    p[k + 8] !== -z - 1 ||
    p[k + 9] !== x ||
    p[k + 11] !== -z - 1
  )
    return -1;
  return z * SIDE + x;
}

// S6 encodes NoGround with four vertices at -10000. Do not plant there
// or include hidden cells in the detailed material batch.
export function solid(p: Float32Array, k: number) {
  const a = p[k + 1],
    b = p[k + 4],
    c = p[k + 7],
    d = p[k + 10];
  return Math.min(a, b, c, d) > -100 && Math.max(a, b, c, d) < 100;
}
// The camera crop compacts tiles, so a tile number is not a vertex offset.
// Store the actual four corners and sample the same diagonal as the ground.
export function forestFloor(p: Float32Array) {
  const cells = new Int32Array(SIDE * SIDE).fill(-1);
  for (let k = 0; k + 11 < p.length; k += 12) {
    const cell = tileAt(p, k);
    if (cell >= 0) cells[cell] = k;
  }
  return (x: number, z: number) => {
    if (!(x >= 0 && x < SIDE && z <= 0 && z > -SIDE)) return;
    const u = Math.floor(x),
      v = Math.floor(-z),
      k = cells[v * SIDE + u];
    if (k < 0) return;
    const a = p[k + 1],
      b = p[k + 4],
      c = p[k + 7],
      d = p[k + 10];
    if (!solid(p, k)) return;
    const s = x - u,
      t = -z - v;
    return s > t ? a * (1 - s) + b * (s - t) + c * t : a * (1 - t) + d * (t - s) + c * s;
  };
}

export type GroundDraw = {
  positions: Float32Array;
  normals: Float32Array;
  indices: Uint32Array;
  paving?: { width: number; height: number; moor?: Uint8Array; uvs: Float32Array };
};

// Map-specific cells with a unique earth surface need a place on the
// packed road atlas, including unpaved cells bordering a mixed verge.
export type SoilPatch = {
  cell: (x: number, z: number) => boolean;
  cover: (x: number, z: number, noise: number) => number;
};

export type GroundProfile = {
  soil?: SoilPatch;
  /** Only cells whose base and any overlay are in this set can be replaced. */
  layers: readonly number[];
  /** Width of one repeat in world metres. */
  span: number;
  /** RGB reference values for the original atlas, used to retain large-scale shading. */
  tint: readonly [number, number, number];
};

const sat = (v: number) => Math.max(0, Math.min(1, v));
// Sample the same nine texels for a forest vertex and for the verge
// baked against it. Convert the averaged tint to a linear multiplier.
export function cornerTint(
  target: Float32Array,
  offset: number,
  rgb: Uint8Array,
  width: number,
  height: number,
  u: number,
  v: number,
  tint: GroundProfile['tint']
) {
  const x = Math.round(u),
    y = Math.round(v);
  for (let c = 0; c < 3; c++) {
    let sum = 0;
    for (let dx = -2; dx <= 2; dx += 2)
      for (let dy = -2; dy <= 2; dy += 2) {
        const ix = Math.max(0, Math.min(x + dx, width - 1)),
          iy = Math.max(0, Math.min(y + dy, height - 1));
        sum += rgb[4 * (iy * width + ix) + c];
      }
    target[offset + c] = sat(((sum / 9 + 7) / tint[c]) ** 2);
  }
}
// Partition by complete S6 quads. Both sides share the original positions,
// normals, winding and diagonal. A mixed shoreline or paved cell stays in
// the splat atlas. No raised overlay, no view-dependent patch switching.
export function partitionGround(
  d: GroundDraw,
  rgb: Uint8Array,
  { layers, span, tint, soil }: GroundProfile
) {
  const a = d.paving,
    map = a?.moor;
  if (!a || !map || map.length !== STRIDE * SIDE * SIDE || rgb.length !== 4 * a.width * a.height)
    return;
  if (
    !Number.isInteger(a.width) ||
    !Number.isInteger(a.height) ||
    a.width <= 0 ||
    a.height <= 0 ||
    !(span > 0 && Number.isFinite(span)) ||
    tint.some((v) => !(v > 0 && Number.isFinite(v))) ||
    !layers.length ||
    layers.some((n) => !Number.isInteger(n) || n < 0 || n >= 255)
  )
    return;
  const { positions: p, normals: n, indices: t } = d;
  if (
    p.length % 12 ||
    t.length !== p.length / 2 ||
    n.length !== p.length ||
    a.uvs.length * 3 !== p.length * 2
  )
    return;
  const detailCells: number[] = [],
    other: number[] = [];

  let localSoil = false;
  for (let i = 0; i < p.length; i += 12) {
    const tile = tileAt(p, i);
    if (tile < 0) return;
    const cell = tile * STRIDE,
      base = map[cell],
      overlay = map[cell + 1];
    const field =
      solid(p, i) && layers.includes(base) && (overlay === 255 || layers.includes(overlay));
    const patch = field && soil?.cell(p[i], -p[i + 2]);
    if (patch) localSoil = true;
    (field && !patch ? detailCells : other).push(i / 3);
  }
  if ((!detailCells.length && !localSoil) || !other.length) return;
  const batch = (ids: number[], detail: boolean) => {
    const positions = new Float32Array(ids.length * 12),
      normals = new Float32Array(positions.length),
      uvs = new Float32Array(ids.length * 8),
      indices = new Uint32Array(ids.length * 6),
      colours = detail ? new Float32Array(ids.length * 16) : undefined;
    for (let j = 0; j < ids.length; j++) {
      const src = ids[j];
      positions.set(p.subarray(3 * src, 3 * src + 12), 12 * j);
      normals.set(n.subarray(3 * src, 3 * src + 12), 12 * j);
      for (let k = 0; k < 6; k++) {
        const idx = t[(src / 2) * 3 + k] - src;
        if (idx < 0 || idx > 3) return;
        indices[j * 6 + k] = j * 4 + idx;
      }
      if (!colours) {
        uvs.set(a.uvs.subarray(2 * src, 2 * src + 8), j * 8);
        continue;
      }
      for (let k = 0; k < 4; k++) {
        const v = src + k,
          dst = 4 * j + k;
        uvs[dst * 2] = p[3 * v] / span;
        uvs[dst * 2 + 1] = -p[3 * v + 2] / span;
        cornerTint(
          colours,
          4 * dst,
          rgb,
          a.width,
          a.height,
          a.uvs[2 * v] * a.width,
          a.uvs[2 * v + 1] * a.height,
          tint
        );
        colours[4 * dst + 3] = 1;
      }
    }
    return { positions, normals, uvs, indices, colours };
  };
  const land = batch(other, false),
    floor = batch(detailCells, true);
  if (land && floor) return { land, floor };
}
