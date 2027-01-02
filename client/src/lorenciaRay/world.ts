import type { Scene } from '../libs/babylon/exports';

// Scene.render still runs the clock, animation callbacks, camera inputs and
// disposal queue. Replace its default camera draw only after a successful
// RaySynapse frame. Never take ownership of an unrelated custom render pass.
export function handOverWorld(scene: Scene) {
  if (scene.customRenderFunction) throw Error('Another scene renderer is active');
  let error: unknown;
  const sync = () => {
    try {
      const camera = scene.activeCamera;
      if (!camera) return;
      scene.onBeforeCameraRenderObservable.notifyObservers(camera);
      try {
        scene.updateTransformMatrix();
        for (const mesh of scene.meshes) {
          if (!mesh.isEnabled()) continue;
          mesh.computeWorldMatrix(false);
          if (!mesh.skeleton || !mesh.useBones) continue;
          mesh.skeleton.prepare();
          if (
            !mesh.computeBonesUsingShaders &&
            'applySkeleton' in mesh &&
            typeof mesh.applySkeleton === 'function'
          ) {
            mesh.applySkeleton(mesh.skeleton);
          }
        }
      } finally {
        scene.onAfterCameraRenderObservable.notifyObservers(camera);
      }
    } catch (e) {
      error = e;
    }
  };
  scene.customRenderFunction = sync;
  return {
    check() {
      if (error) throw error;
      if (scene.customRenderFunction !== sync) throw Error('Scene renderer changed');
    },
    restore() {
      if (scene.customRenderFunction === sync) scene.customRenderFunction = undefined;
    },
  };
}
