import { FrustumSnapshot } from './frustumSnapshot';
import { boxInView } from './shadowBounds';
import type { AbstractMesh, BoundingInfo, Plane, Scene } from '../libs/babylon/exports';

export function anyPlacementVisible(planes: readonly Plane[], boxes: Float32Array, padding = 0): boolean {
  if (boxes.length === 6) {
    return boxInView(planes, boxes[0], boxes[1], boxes[2], boxes[3], boxes[4], boxes[5], padding);
  }
  // Neighbouring placements usually fail against the same side. Start
  // at the last rejecting plane, then wrap around to check all the rest.
  let start = planes.length - 1;
  nextBox: for (let i = 0; i < boxes.length; i += 6) {
    for (let k = planes.length, p = start; k; k--, p = p ? p - 1 : planes.length - 1) {
      const { normal: n, d } = planes[p];
      if (n.x * boxes[i + (n.x < 0 ? 0 : 3)] + n.y * boxes[i + (n.y < 0 ? 1 : 4)] +
          n.z * boxes[i + (n.z < 0 ? 2 : 5)] + d < -0.01 - padding) {
        start = p;
        continue nextBox;
      }
    }
    return true;
  }
  return false;
}

/** The sun sees casters behind the camera. Use only the cascade's own
 * side planes, allowing for the shader's displacement along the normal.
 * Both cached depth and live redraws must select the same static casters. */
export function filterCascadeCasters(
  source: readonly AbstractMesh[], count: number, sides: Plane[],
  normalBias: number, out: AbstractMesh[], boxPlanes: Plane[] = sides
): AbstractMesh[] {
  const padding = Math.abs(normalBias);
  let n = 0;
  for (let i = 0; i < count; i++) {
    const mesh = source[i];
    if (!mesh.isInFrustum(sides)) continue;
    const meta = mesh.metadata;
    if (meta?.propBatch && meta.placementBounds && mesh.isWorldMatrixFrozen &&
        !anyPlacementVisible(boxPlanes, meta.placementBounds, padding)) continue;
    out[n++] = mesh;
  }
  out.length = n;
  return out;
}

/** Babylon checks isReady and updates the camera LOD cache even for
 * disabled cells. Filter just these before its walk. Preserve scene order. */
export function filterSceneMeshes(scene: Scene) {
  const source = scene.getActiveMeshCandidates;
  const view = new FrustumSnapshot();
  // Frozen prop batches publish immutable arrays. While the camera rests,
  // reuse both tests by checking those arrays and the exact world spheres.
  // Probe by encounter order. Reorders and streamed replacements recompute
  // on mismatched inputs. Drop references past the last slot each pass.
  const boxesAt: Float32Array[] = [];
  let hits = new Float64Array(0);
  function cachedVisibility(
    index: number, sphere: BoundingInfo['boundingSphere'], boxes: Float32Array, planes: Plane[]
  ): boolean {
    const k = index * 5, c = sphere.centerWorld;
    if (k === hits.length) {
      const next = new Float64Array(Math.max(80, k * 2));
      next.set(hits);
      hits = next;
    }
    if (boxesAt[index] !== boxes || hits[k] !== c.x || hits[k + 1] !== c.y ||
        hits[k + 2] !== c.z || hits[k + 3] !== sphere.radiusWorld) {
      boxesAt[index] = boxes;
      hits[k] = c.x;
      hits[k + 1] = c.y;
      hits[k + 2] = c.z;
      hits[k + 3] = sphere.radiusWorld;
      hits[k + 4] = sphere.isInFrustum(planes) && anyPlacementVisible(planes, boxes) ? 1 : 0;
    }
    return hits[k + 4] === 1;
  }

  const out: ReturnType<typeof source> = { data: [], length: 0 };
  scene.getActiveMeshCandidates = () => {
    const { data, length } = source.call(scene);
    const planes = scene.skipFrustumClipping ? null : scene.frustumPlanes;
    const stationary = planes && view.unchanged(planes);
    if (!stationary && boxesAt.length) boxesAt.length = 0;
    let n = 0, slot = 0;
    for (let i = 0; i < length; i++) {
      const mesh = data[i];
      if (!mesh.isEnabled()) continue;
      // Only the stationary prop chunks have precomputed world bounds.
      // Test the cheap shared sphere before walking individual boxes.
      const meta = mesh.metadata;
      if (planes && meta?.propBatch && mesh.isWorldMatrixFrozen &&
          !mesh.alwaysSelectAsActiveMesh && !mesh.actionManager) {
        const boxes: Float32Array | undefined = meta.placementBounds;
        const sphere = mesh.getBoundingInfo().boundingSphere;
        if (stationary && boxes && sphere.centerWorld) {
          if (!cachedVisibility(slot++, sphere, boxes, planes)) continue;
        } else if (!sphere.isInFrustum(planes) || (boxes && !anyPlacementVisible(planes, boxes))) {
          continue;
        }
      }
      out.data[n++] = mesh;
    }
    if (boxesAt.length !== slot) boxesAt.length = slot;
    if (out.length !== n) out.data.length = out.length = n;
    return out;
  };
}
