import { Quaternion, type Skeleton } from '../libs/babylon/exports';

const euler = Quaternion.Identity();

// Babylon 7.51 copies every linked transform into its bone in prepare().
// Even identical assignments mark the skeleton dirty and upload the palette.
// Only skip this step when the existing palette still represents every link.
function poseUnchanged(rig: Skeleton): boolean {
  // Fail open if Babylon changes its dirty flag in a future version.
  if (rig['_isDirty'] !== false || rig.needInitialSkinMatrix ||
      rig.onBeforeComputeObservable.hasObservers()) return false;
  const bones = rig.bones;
  for (let i = 0; i < bones.length; i++) {
    const bone = bones[i];
    const node = bone.getTransformNode();
    if (!node || !node.position.equals(bone.position)) return false;
    // Same yaw/pitch/roll conversion as Bone.setRotation, without allocating.
    const rotation = node.rotationQuaternion ?? Quaternion.FromEulerVectorToRef(node.rotation, euler);
    if (!rotation.equals(bone.rotationQuaternion) || !node.scaling.equals(bone.scaling)) return false;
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
