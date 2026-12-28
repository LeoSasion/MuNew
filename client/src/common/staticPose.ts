import type { Skeleton } from '../libs/babylon/exports';

// Babylon 7.51 copies every linked transform into its bone in prepare().
// Even identical assignments mark the skeleton dirty and upload the palette.
// Only skip this step when the existing palette still represents every link.
function poseUnchanged(rig: Skeleton): boolean {
  // Fail open if Babylon changes its dirty flag in a future version.
  if (rig['_isDirty'] !== false || rig.needInitialSkinMatrix ||
      rig.onBeforeComputeObservable.hasObservers()) return false;
  for (const bone of rig.bones) {
    const node = bone.getTransformNode();
    if (!node?.rotationQuaternion ||
        !node.position.equals(bone.position) ||
        !node.rotationQuaternion.equals(bone.rotationQuaternion) ||
        !node.scaling.equals(bone.scaling)) return false;
  }
  return true;
}

export function cacheStaticPose(rig: Skeleton): () => void {
  const prepare = rig.prepare;
  let initialized = false;
  function prepareIfChanged(force = false) {
    if (!force && initialized && poseUnchanged(rig)) return;
    prepare.call(rig, force);
    initialized = true;
  }
  rig.prepare = prepareIfChanged;
  return () => {
    if (rig.prepare === prepareIfChanged) rig.prepare = prepare;
  };
}
