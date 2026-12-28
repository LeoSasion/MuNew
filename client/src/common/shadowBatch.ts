import { Geometry, Mesh, VertexData } from '../libs/babylon/exports';

const combined = new WeakMap<Geometry, { key: string; geometry: Geometry }>();

/**
 * Map shadows read texture alpha, never colour. Opaque siblings at the
 * same transform with the same skin can therefore share a single draw.
 * Only touch the private shadow clone, never the model or its hit boxes.
 */
export function mergeOpaqueShadows(root: Mesh): void {
  const parts = root.getChildMeshes(false).filter((mesh): mesh is Mesh =>
    mesh instanceof Mesh && mesh.geometry !== null && mesh.getTotalVertices() > 0 &&
    mesh.getTotalIndices() === 0 && mesh.isUnIndexed &&
    mesh.isEnabled() && mesh.isVisible && !mesh.morphTargetManager &&
    mesh.metadata?.diffuseTexture?.hasAlpha === false &&
    mesh.getChildren().length === 0
  );
  if (parts.length < 2) return;
  const first = parts[0];
  const attrs = first.getVerticesDataKinds().join();
  const world = first.computeWorldMatrix(true);
  if (!parts.every(m => m.parent === first.parent && m.skeleton === first.skeleton &&
    m.numBoneInfluencers === first.numBoneInfluencers &&
    m.getVerticesDataKinds().join() === attrs && m.computeWorldMatrix(true).equals(world))) return;

  const source = first.geometry!;
  const key = parts.map(m => m.geometry!.uniqueId).join('/');
  let cached = combined.get(source);
  if (cached?.key !== key || cached.geometry.isDisposed()) {
    const [data, ...rest] = parts.map(m => VertexData.ExtractFromMesh(m, true, true));
    data.merge(rest);
    cached = {key, geometry: new Geometry(Geometry.RandomId(), root.getScene(), data)};
    combined.set(source, cached);
  }
  cached.geometry.applyToMesh(first);
  for (let i = 1; i < parts.length; i++) parts[i].dispose(false, false);
}
