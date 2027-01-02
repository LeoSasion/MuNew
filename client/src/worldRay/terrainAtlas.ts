import { packMoor } from './ground';
import type { RayMap } from './maps';
import type { AbstractMesh } from '../libs/babylon/exports';
import type { TilePixels } from '../common/terrain/tilePack';
import { TERRAIN_SIZE as SIDE } from '../common/terrain/consts';

/**
 * Bake a camera crop of a map's splat material, independent of Babylon
 * lighting. One row of pixels runs along +X, the next is in +Z. Both renderers
 * therefore see the same tile edges even when the index buffer is partitioned.
 */
export type TerrainAtlas = {
  width: number;
  height: number;
  uvs: Float32Array;
  rgba: Uint8Array<ArrayBuffer>;
  normal?: Uint8Array<ArrayBuffer>;
  orm?: Uint8Array<ArrayBuffer>;
  pavingMask?: Uint8Array;
  /** S6 source slots and vertex coverage for the outdoor surface pass. */
  moor?: Uint8Array;
  worldX?: Float32Array;
  worldZ?: Float32Array;
};

export type Ground = {
  layers: Int16Array;
  colours: ArrayLike<number>;
  tiles: TilePixels[];
  waterU: number;
};

// One independent cache per map. A scene can retain a mesh across a reload.
const snapshots = new Map<RayMap, WeakMap<AbstractMesh, Promise<Ground>>>();

// A map painter writes colour and ORM at a shared texel, returning relief in metres.
// The atlas owns the layer interpolation, texel scale and tangent convention.
export type PaintGround = (
  rgba: Uint8Array,
  orm: Uint8Array,
  p: number,
  x: number,
  y: number,
  a: number,
  b: number,
  mix: number,
  focus: boolean,
  pavingMask?: Uint8Array
) => number;

async function readGround(mesh: AbstractMesh, map: RayMap): Promise<Ground> {
  const layers = mesh.subMeshes[0]?.getRenderingMesh().getVertexBuffer('uv2')?.getData();
  const colours = mesh.getVerticesData('color');
  if (
    !(layers instanceof Int16Array) ||
    layers.length !== SIDE * SIDE * 8 ||
    !colours ||
    colours.length !== SIDE * SIDE * 16
  ) {
    throw new Error('Expected the S6 ground with its packed UV2 layers and vertex alpha.');
  }
  const { terrainClock } = await import('../libs/mu/terrainLighting');
  const waterU = map === 2 ? 0 : (Math.floor(terrainClock() * 50) % 20000) * 0.0005;
  // Read through the client's normal world-file resolver. The packed GPU
  // 2D-array texture itself cannot be read as a single Babylon image.
  const { terrainFilesFor, fetchTerrainFile } = await import('../libs/mu/prefetchWorld');
  const { decodeJpegPixels } = await import('../libs/mu/terrainJpeg');
  const names = terrainFilesFor(map);
  const files = new Set(names);
  const tiles = await Promise.all(
    names
      .slice(5)
      .map(async (name) => decodeJpegPixels((await fetchTerrainFile(name, files)).subarray(24)))
  );
  return { layers, colours, tiles, waterU };
}

export async function bakeAtlas(
  map: RayMap,
  paint: PaintGround,
  mesh: AbstractMesh,
  uvs: Float32Array,
  detailed: boolean,
  focus?: [number, number]
): Promise<TerrainAtlas> {
  let cache = snapshots.get(map);
  if (!cache) snapshots.set(map, (cache = new WeakMap()));
  let source = cache.get(mesh);
  if (!source) {
    source = readGround(mesh, map);
    cache.set(mesh, source);
    source.catch(() => cache.delete(mesh));
  }
  return splatAtlas(paint, await source, uvs, detailed, focus);
}

// Units per texel follow tileTextureArray. Offset by half a texel for linear
// filtering and wrap both ends, including when a layer scrolls through zero.
function sample(tile: TilePixels, u: number, v: number, shift: number, pixel: Float32Array) {
  const { width, height, data } = tile;
  const scale = (height === 256 ? 64 : height) / SIDE;
  const x = (u * scale + shift) * width - 0.5,
    y = v * scale * height - 0.5;
  const ix = Math.floor(x),
    iy = Math.floor(y);
  const sx = x - ix,
    sy = y - iy;
  const left = (ix + width) % width,
    top = (iy + height) % height;
  const right = (left + 1) % width,
    bottom = (top + 1) % height;
  const a = (top * width + left) * 4,
    b = (top * width + right) * 4;
  const c = (bottom * width + left) * 4,
    d = (bottom * width + right) * 4;
  for (let k = 0; k < 3; ++k) {
    pixel[k] =
      (data[a + k] * (1 - sx) + data[b + k] * sx) * (1 - sy) +
      (data[c + k] * (1 - sx) + data[d + k] * sx) * sy;
  }
}

// One contiguous chart. Assign whole numbers of texels to each world cell,
// so the shared corners stay continuous and no mesh needs re-triangulation.
// The basic pass keeps the uniform chart for comparison.
export function tileAxis(origin: number, count: number, density: number, focus?: number) {
  const lo = focus == null ? 0 : Math.min(count, Math.max(0, Math.floor(focus) - origin - 12));
  const hi = focus == null ? 0 : Math.min(count, Math.max(0, Math.ceil(focus) - origin + 12));
  const near = hi - lo;
  const far =
    focus == null
      ? density
      : Math.min(16, Math.floor((4096 - near * 72) / Math.max(1, count - near)));
  const rate = near ? Math.min(96, Math.floor((4096 - far * (count - near)) / near)) : far;
  const size = far * (count - near) + rate * near;
  const before = lo * far,
    after = before + near * rate;
  return {
    size,
    project: (world: number) => {
      const t = world - origin;
      return (t * far + Math.min(near, Math.max(0, t - lo)) * (rate - far)) / size;
    },
    sample: (i: number) =>
      origin +
      (i < before
        ? (i + 0.5) / far
        : i < after
          ? lo + (i - before + 0.5) / rate
          : hi + (i - after + 0.5) / far),
    density: (i: number) => (i >= before && i < after ? rate : far),
  };
}

export function splatAtlas(
  paint: PaintGround,
  ground: Ground,
  uv: Float32Array,
  detailed: boolean,
  focus?: [number, number]
): TerrainAtlas {
  const { layers, colours, tiles, waterU } = ground;
  let x0 = SIDE,
    y0 = SIDE,
    x1 = 0,
    y1 = 0;
  for (let i = 0; i < uv.length; i += 2) {
    const x = uv[i] * SIDE,
      y = uv[i + 1] * SIDE;
    x0 = Math.min(x0, x);
    x1 = Math.max(x1, x);
    y0 = Math.min(y0, y);
    y1 = Math.max(y1, y);
  }
  if (!(x0 >= 0 && x1 <= SIDE && y0 >= 0 && y1 <= SIDE && x1 > x0 && y1 > y0)) {
    throw new Error('Expected an unmodified UV crop of the world terrain.');
  }
  // Keep valid texels around each crop for anisotropic filtering and mipmaps.
  x0 = Math.max(0, Math.floor(x0) - 1);
  y0 = Math.max(0, Math.floor(y0) - 1);
  const spanX = Math.min(SIDE, Math.ceil(x1) + 1) - x0;
  const spanY = Math.min(SIDE, Math.ceil(y1) + 1) - y0;
  const density = Math.min(96, Math.floor(3072 / Math.max(spanX, spanY)));
  const axisX = tileAxis(x0, spanX, density, focus?.[0]),
    axisY = tileAxis(y0, spanY, density, focus?.[1]);
  const width = axisX.size,
    height = axisY.size;
  const uvs = new Float32Array(uv.length);
  for (let i = 0; i < uv.length; i += 2) {
    uvs[i] = axisX.project(uv[i] * SIDE);
    uvs[i + 1] = axisY.project(uv[i + 1] * SIDE);
  }
  const rgba = new Uint8Array(width * height * 4);
  // Carry the world positions and actual tile coverage into the wet-stone pass.
  // A shared mesh can also cover grass, water and the inn floor.
  const pavingMask = focus ? new Uint8Array(width * height) : undefined;
  const worldX = focus
    ? Float32Array.from({ length: width }, (_, i) => axisX.sample(i))
    : undefined;
  const worldZ = focus
    ? Float32Array.from({ length: height }, (_, i) => axisY.sample(i))
    : undefined;
  const heights = detailed ? new Float32Array(width * height) : null;
  const orm = detailed ? new Uint8Array(rgba.length) : undefined;
  const base = new Float32Array(3),
    overlay = new Float32Array(3);
  for (let py = 0; py < height; ++py) {
    const y = axisY.sample(py),
      iy = Math.floor(y),
      fy = y - iy;
    for (let px = 0; px < width; ++px) {
      const x = axisX.sample(px),
        ix = Math.floor(x),
        fx = x - ix;
      const tile = iy * SIDE + ix;
      const a = layers[tile * 8],
        b = layers[tile * 8 + 1];
      const i = py * width + px,
        p = 4 * i;
      if (tiles[a]) sample(tiles[a], x, y, a === 5 ? waterU : 0, base);
      else base.fill(0);
      let mix = 0;
      if (tiles[b]) {
        sample(tiles[b], x, y, b === 5 ? waterU : 0, overlay);
        // groundArrays draws triangles 0-1-2 and 3-0-2. Bilinear alpha
        // would smear a diagonal transition across the other triangle.
        const c = tile * 16 + 3;
        mix =
          fx > fy
            ? colours[c] * (1 - fx) + colours[c + 4] * (fx - fy) + colours[c + 8] * fy
            : colours[c] * (1 - fy) + colours[c + 12] * (fy - fx) + colours[c + 8] * fx;
      }
      for (let k = 0; k < 3; ++k) rgba[p + k] = Math.round(base[k] * (1 - mix) + overlay[k] * mix);
      rgba[p + 3] = 255;

      if (!orm || !heights) continue;
      heights[i] = paint(rgba, orm, p, x, y, a, b, mix, !!focus, pavingMask);
    }
  }
  if (!heights) return { width, height, uvs, rgba };
  // Match RaySynapse's normal convention: +tangent towards the right,
  // +bitangent towards the top of the image, with heights in world units.
  const normal = new Uint8Array(rgba.length);
  for (let y = 0; y < height; ++y)
    for (let x = 0; x < width; ++x) {
      const i = y * width + x;
      const nx =
        (heights[x ? i - 1 : i] - heights[x + 1 === width ? i : i + 1]) * axisX.density(x) * 0.5;
      const ny =
        (heights[y + 1 === height ? i : i + width] - heights[y ? i - width : i]) *
        axisY.density(y) *
        0.5;
      const length = 127.5 / Math.sqrt(1 + nx * nx + ny * ny);
      normal[i * 4] = Math.round(127.5 + nx * length);
      normal[i * 4 + 1] = Math.round(127.5 + ny * length);
      normal[i * 4 + 2] = Math.round(127.5 + length);
      normal[i * 4 + 3] = 255;
    }
  const moor = focus ? packMoor(layers, colours) : undefined;
  return { width, height, uvs, rgba, normal, orm, pavingMask, worldX, worldZ, moor };
}
