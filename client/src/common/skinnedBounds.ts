import { Matrix, Vector3, type AbstractMesh, type Mesh } from '../libs/babylon/exports';

const local = Matrix.Identity();
const corner = Vector3.Zero();
const boneWorldTmp = Matrix.Identity();

/**
 * Cache key for anything derived purely from a mesh's vertex data. Every
 * instance of a model is a clone sharing one `Geometry` (modelLoader's
 * container cache), so keying on the geometry means the 40 grass tufts in a
 * field compute this once between them instead of 40 times.
 */
export function vertexDataKey(mesh: AbstractMesh): object {
  return (mesh as Mesh).geometry ?? mesh;
}

// A contiguous run needs only its first bone index. Scattered equipment
// stores an explicit palette offset in front of each box instead.
type Bounds = { count: number; first: number; boxes: Float32Array };
const boneBoundsCache = new WeakMap<object, Bounds | null>();

/**
 * Per-bone AABB of the vertices each bone drives, in the mesh's vertex space
 * (6 floats per bone, min xyz / max xyz; +Inf min marks an unused bone).
 * The BMD→GLB converter stores vertices relative to their bone, so the
 * unskinned bounding box collapses near the origin; this table, transformed by
 * the skeleton's current bone matrices, gives the posed bounds without
 * re-skinning the vertices on the CPU. Computed once per *geometry*.
 */
function boneLocalBounds(
  mesh: AbstractMesh,
  boneCount: number
): Bounds | null {
  const key = vertexDataKey(mesh);
  const cached = boneBoundsCache.get(key);
  if (cached === null) return null;
  if (cached?.count === boneCount) return cached;

  const positions = mesh.getVerticesData('position');
  const indices = mesh.getVerticesData('matricesIndices');
  const weights = mesh.getVerticesData('matricesWeights');
  if (!positions || !indices) {
    boneBoundsCache.set(key, null);
    return null;
  }

  const bounds = new Float32Array(boneCount * 6);
  for (let b = 0; b < boneCount; b++) {
    bounds.fill(Number.POSITIVE_INFINITY, b * 6, b * 6 + 3);
    bounds.fill(Number.NEGATIVE_INFINITY, b * 6 + 3, b * 6 + 6);
  }

  const vertexCount = positions.length / 3;
  for (let v = 0; v < vertexCount; v++) {
    // Dominant influence (the loader sets numBoneInfluencers = 1 anyway).
    let bone = indices[v * 4];
    if (weights) {
      let best = weights[v * 4];
      for (let k = 1; k < 4; k++) {
        if (weights[v * 4 + k] > best) {
          best = weights[v * 4 + k];
          bone = indices[v * 4 + k];
        }
      }
    }
    if (bone < 0 || bone >= boneCount) continue;

    const o = bone * 6;
    const x = positions[v * 3];
    const y = positions[v * 3 + 1];
    const z = positions[v * 3 + 2];
    if (x < bounds[o]) bounds[o] = x;
    if (y < bounds[o + 1]) bounds[o + 1] = y;
    if (z < bounds[o + 2]) bounds[o + 2] = z;
    if (x > bounds[o + 3]) bounds[o + 3] = x;
    if (y > bounds[o + 4]) bounds[o + 4] = y;
    if (z > bounds[o + 5]) bounds[o + 5] = z;
  }

  let first = -1, last = -1, used = 0;
  for (let b = 0; b < boneCount; b++) {
    if (bounds[b * 6] === Infinity) continue;
    if (used === 0) first = b;
    used++;
    last = b;
  }
  let boxes = bounds;
  if (used !== boneCount) {
    if (used && last - first + 1 === used) {
      boxes = bounds.slice(first * 6, (last + 1) * 6);
    } else {
      boxes = new Float32Array(used * 7);
      for (let b = first, j = 0; b >= 0 && b <= last; b++) {
        if (bounds[b * 6] === Infinity) continue;
        boxes[j++] = b * 16;
        for (let k = 0; k < 6; k++) boxes[j++] = bounds[b * 6 + k];
      }
      first = -1;
    }
  }
  const entry = { count: boneCount, first, boxes };
  boneBoundsCache.set(key, entry);
  return entry;
}

// Project each world axis directly from the affine palette. Match Babylon's
// Float32 rounding before applying the transform to either end of the box.
const low = new Float64Array(3), high = new Float64Array(3);
function projectWorld(
  box: Float32Array, i: number, p: Float32Array, o: number, w: Matrix['m'], min: Vector3, max: Vector3
) {
  for (let k = 0; k < 3; k++) {
    const a = w[k], b = w[k + 4], c = w[k + 8];
    const x = Math.fround(p[o] * a + p[o + 1] * b + p[o + 2] * c);
    const y = Math.fround(p[o + 4] * a + p[o + 5] * b + p[o + 6] * c);
    const z = Math.fround(p[o + 8] * a + p[o + 9] * b + p[o + 10] * c);
    const t = Math.fround(p[o + 12] * a + p[o + 13] * b + p[o + 14] * c + w[k + 12]);
    const ax = box[i] * x, bx = box[i + 3] * x;
    const ay = box[i + 1] * y, by = box[i + 4] * y;
    const az = box[i + 2] * z, bz = box[i + 5] * z;
    low[k] = Math.min(ax, bx) + Math.min(ay, by) + Math.min(az, bz) + t;
    high[k] = Math.max(ax, bx) + Math.max(ay, by) + Math.max(az, bz) + t;
  }
  min.minimizeInPlaceFromFloats(low[0], low[1], low[2]);
  max.maximizeInPlaceFromFloats(high[0], high[1], high[2]);
}

function projectPalette(
  box: Float32Array, i: number, m: ArrayLike<number>, o: number, min: Vector3, max: Vector3
) {
  const x0 = box[i], x1 = box[i + 3];
  const y0 = box[i + 1], y1 = box[i + 4];
  const z0 = box[i + 2], z1 = box[i + 5];
  min.minimizeInPlaceFromFloats(
    Math.min(x0 * m[o], x1 * m[o]) + Math.min(y0 * m[o + 4], y1 * m[o + 4]) +
      Math.min(z0 * m[o + 8], z1 * m[o + 8]) + m[o + 12],
    Math.min(x0 * m[o + 1], x1 * m[o + 1]) + Math.min(y0 * m[o + 5], y1 * m[o + 5]) +
      Math.min(z0 * m[o + 9], z1 * m[o + 9]) + m[o + 13],
    Math.min(x0 * m[o + 2], x1 * m[o + 2]) + Math.min(y0 * m[o + 6], y1 * m[o + 6]) +
      Math.min(z0 * m[o + 10], z1 * m[o + 10]) + m[o + 14]
  );
  max.maximizeInPlaceFromFloats(
    Math.max(x0 * m[o], x1 * m[o]) + Math.max(y0 * m[o + 4], y1 * m[o + 4]) +
      Math.max(z0 * m[o + 8], z1 * m[o + 8]) + m[o + 12],
    Math.max(x0 * m[o + 1], x1 * m[o + 1]) + Math.max(y0 * m[o + 5], y1 * m[o + 5]) +
      Math.max(z0 * m[o + 9], z1 * m[o + 9]) + m[o + 13],
    Math.max(x0 * m[o + 2], x1 * m[o + 2]) + Math.max(y0 * m[o + 6], y1 * m[o + 6]) +
      Math.max(z0 * m[o + 10], z1 * m[o + 10]) + m[o + 14]
  );
}

export function extendBySkinnedBounds(
  mesh: AbstractMesh, min: Vector3, max: Vector3, localSpace = false, forcePrepare = false
): boolean {
  const rig = mesh.skeleton;
  if (!rig) return false;
  const count = rig.bones.length;
  const bounds = boneLocalBounds(mesh, count);
  // Multiple poses sampled in one render id must still force a fresh palette.
  if (localSpace) rig.prepare(forcePrepare);
  const palette = rig.getTransformMatrices(mesh);
  if (!bounds || !palette || palette.length < count * 16) return false;
  const world = localSpace ? null : mesh.getWorldMatrix();

  const w = world?.m;
  const affine = !w || (!Matrix.Use64Bits && w[3] === 0 && w[7] === 0 && w[11] === 0 && w[15] === 1);
  const { first, boxes } = bounds;
  const sparse = first < 0;
  for (let i = 0, b = first; i < boxes.length; i += 6, b++) {
    const offset = sparse ? boxes[i++] : b * 16;
    if (affine && palette[offset + 3] === 0 && palette[offset + 7] === 0 &&
        palette[offset + 11] === 0 && palette[offset + 15] === 1) {
      if (w) {
        projectWorld(boxes, i, palette, offset, w, min, max);
      } else {
        projectPalette(boxes, i, palette, offset, min, max);
      }
      continue;
    }
    Matrix.FromArrayToRef(palette, offset, local);
    const transform = world ? local.multiplyToRef(world, boneWorldTmp) : local;
    const m = transform.m;
    if (m[3] === 0 && m[7] === 0 && m[11] === 0 && m[15] === 1) {
      projectPalette(boxes, i, m, 0, min, max);
      continue;
    }
    for (let c = 0; c < 8; c++) {
      Vector3.TransformCoordinatesFromFloatsToRef(boxes[i + (c & 1 ? 3 : 0)],
        boxes[i + (c & 2 ? 4 : 1)], boxes[i + (c & 4 ? 5 : 2)], transform, corner);
      Vector3.CheckExtends(corner, min, max);
    }
  }
  return true;
}

export function extendByPosedLocalBounds(mesh: AbstractMesh, min: Vector3, max: Vector3, forcePrepare = false) {
  return extendBySkinnedBounds(mesh, min, max, true, forcePrepare);
}
