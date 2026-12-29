import { extractMinAndMax } from '@babylonjs/core/Maths/math.functions';
import {
  BoundingBox, Mesh, VertexBuffer, type IVector3Like, type Plane, type TransformNode,
} from '../libs/babylon/exports';

/**
 * objectShadow projects along a unit horizontal axis. The absolute fold
 * |y * (a + sx) / (y - sy)| is bounded for any sun direction by the
 * maximum relative height and radius of the (dilated) caster. The floor
 * comes from a normalized height texture, independently of caster Y.
 */
export function shadowReach(
  lo: IVector3Like, hi: IVector3Like, origin: IVector3Like,
  sx: number, sy: number, dilate: number
): number {
  const h = Math.max(Math.abs(lo.y - origin.y), Math.abs(hi.y - origin.y));
  if (h >= sy - 0.001) return Infinity;
  const x = Math.max(Math.abs(lo.x - origin.x), Math.abs(hi.x - origin.x));
  const z = Math.max(Math.abs(lo.z - origin.z), Math.abs(hi.z - origin.z));
  const r = Math.sqrt(x * x + z * z) + dilate;
  return dilate + h * (sx + r) / (sy - h);
}

/** Reject only if the far corner is outside the same plane as every other corner. */
export function boxInView(
  planes: readonly Plane[], minX: number, minY: number, minZ: number,
  maxX: number, maxY: number, maxZ: number, padding = 0
): boolean {
  // Side planes reject most off-screen placements. Near/far are also
  // unconditional pass planes during the cascade caster sweep.
  for (let i = planes.length - 1; i >= 0; i--) {
    const plane = planes[i];
    const n = plane.normal;
    const far = n.x * (n.x < 0 ? minX : maxX) +
      n.y * (n.y < 0 ? minY : maxY) +
      n.z * (n.z < 0 ? minZ : maxZ);
    if (far + plane.d < -0.01 - padding) return false;
  }
  return true;
}

/** Only for map shadow clones, after opaque parts have been merged. */
export function installShadowBounds(
  root: Mesh, sx: number, sy: number, dilate: number, minGround: number, range: number
): void {
  for (const mesh of [root, ...root.getChildMeshes(false)]) {
    if (!(mesh instanceof Mesh) || !mesh.getTotalVertices() || !mesh.source ||
        mesh.subMeshes?.length !== 1 || mesh.morphTargetManager || mesh.hasThinInstances) continue;
    const origin: TransformNode | undefined = mesh.metadata?.shadowOriginNode;
    const rig = mesh.skeleton;
    if (!origin || rig?.needInitialSkinMatrix || (rig && (
      !mesh.isVerticesDataPresent(VertexBuffer.MatricesIndicesKind) ||
      !mesh.isVerticesDataPresent(VertexBuffer.MatricesWeightsKind)
    ))) continue;

    // Babylon sorts transparent meshes by their original bounding sphere.
    // Keep the posed box private so the stencil and blending order are intact.
    let box: BoundingBox | undefined;
    let revision = -1;
    mesh.alwaysSelectAsActiveMesh = false;
    mesh.isInFrustum = planes => {
      // markStaticCaster runs after cloning and revokes the flag on play.
      if (!mesh.source?.metadata?.staticCaster || mesh.skeleton !== rig ||
          mesh.source.skeleton !== rig || origin.isDisposed()) return true;
      const world = mesh.getWorldMatrix();
      if (!box) {
        const vertices = mesh.getPositionData(true);
        if (!vertices) return true;
        const { minimum, maximum } = extractMinAndMax(vertices, 0, mesh.getTotalVertices());
        box = new BoundingBox(minimum, maximum, world);
      } else if (revision !== world.updateFlag) {
        box._update(world);
      }
      revision = world.updateFlag;
      const lo = box.minimumWorld, hi = box.maximumWorld;
      const s = shadowReach(lo, hi, origin.getAbsolutePosition(), sx, sy, dilate);
      return !Number.isFinite(s) || boxInView(planes,
        lo.x - s, minGround, lo.z - s, hi.x + s, minGround + range, hi.z + s);
    };
  }
}
