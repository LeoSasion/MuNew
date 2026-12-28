import {
  CreateBox,
  Matrix,
  Quaternion,
  StandardMaterial,
  Vector3,
} from '../../libs/babylon/exports';
import type { ISystemFactory } from '../world';

export const DrawDebugSystem: ISystemFactory = world => {
  const vec3Tmp = new Vector3();
  const qTmp = Quaternion.Identity();
  const boundingBoxQuery = world.with('transform', 'modelObject', 'visibility');

  const box = CreateBox(
    '__bb__',
    { width: 1, height: 1, depth: 1 },
    world.scene
  );
  box.setParent(world.mapParent);
  box.position.set(0, 0, 0);
  box.scaling.setAll(1);
  const boxMaterial = new StandardMaterial('__bb__mat', world.scene);
  boxMaterial.alpha = 0.6;
  boxMaterial.disableLighting = true;
  box.alwaysSelectAsActiveMesh = true;
  box.material = boxMaterial;
  box.thinInstanceEnablePicking = true;
  box.isPickable = true;
  let delay = 1;
  const cache = new WeakMap<object, number>();

  return {
    update: dt => {
      delay -= dt;
      if (delay > 0) return;
      delay = 0.1;

      for (const {
        transform,
        modelObject,
        visibility,
        attributeSystem,
      } of boundingBoxQuery) {
        if (!modelObject.Ready) continue;
        if (!attributeSystem) continue;
        if (visibility.state === 'hidden') continue;

        modelObject.UpdateBoundings();

        const bb = modelObject.BoundingBoxLocal;

        const size = bb.maximumWorld.subtractToRef(bb.minimumWorld, vec3Tmp);
        const pos = bb.maximumWorld.add(bb.minimumWorld).scaleInPlace(0.5);

        Quaternion.FromEulerAnglesToRef(
          transform.rot.x,
          transform.rot.y,
          transform.rot.z,
          qTmp
        );

        const m = Matrix.Compose(size, qTmp, pos);

        const index = cache.get(transform);
        if (index === undefined) cache.set(transform, box.thinInstanceAdd(m, false));
        else box.thinInstanceSetMatrixAt(index, m, false);
      }

      box.thinInstanceBufferUpdated('matrix');
    },
  };
};
