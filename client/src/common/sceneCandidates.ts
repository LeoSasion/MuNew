import { boxInView } from './shadowBounds';
import type { Plane, Scene } from '../libs/babylon/exports';

export function anyPlacementVisible(planes: readonly Plane[], boxes: Float32Array): boolean {
  for (let i = 0; i < boxes.length; i += 6) {
    if (boxInView(planes, boxes[i], boxes[i + 1], boxes[i + 2],
        boxes[i + 3], boxes[i + 4], boxes[i + 5])) return true;
  }
  return false;
}

/** Babylon checks isReady and updates the camera LOD cache even for
 * disabled cells. Filter just these before its walk. Preserve scene order. */
export function filterSceneMeshes(scene: Scene) {
  const source = scene.getActiveMeshCandidates;
  const out: ReturnType<typeof source> = { data: [], length: 0 };
  scene.getActiveMeshCandidates = () => {
    const all = source.call(scene);
    const planes = scene.skipFrustumClipping ? null : scene.frustumPlanes;
    let n = 0;
    for (let i = 0; i < all.length; i++) {
      const mesh = all.data[i];
      if (!mesh.isEnabled()) continue;
      // Only the stationary prop chunks have precomputed world bounds.
      // Test the cheap shared sphere before walking individual boxes.
      if (planes && mesh.metadata?.propBatch && mesh.isWorldMatrixFrozen &&
          !mesh.alwaysSelectAsActiveMesh && !mesh.actionManager) {
        if (!mesh.getBoundingInfo().boundingSphere.isInFrustum(planes)) continue;
        const boxes = mesh.metadata.placementBounds;
        if (boxes && !anyPlacementVisible(planes, boxes)) continue;
      }
      out.data[n++] = mesh;
    }
    out.data.length = out.length = n;
    return out;
  };
}
