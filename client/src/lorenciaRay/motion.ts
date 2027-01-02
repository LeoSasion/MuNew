import { isGround, type RayMap } from '../worldRay/maps';
import type { AbstractMesh, Scene, Material } from '../libs/babylon/exports';
import { sourceGeometry } from '../worldRay/source';
import { cameraPose, capture, type Shot } from './capture';
import { extractGeometry } from './geometry';
import type { Draw, RayStage } from './pipeline';

export function updateCamera(scene: Scene, stage: RayStage) {
  Object.assign(stage.renderer.camera, cameraPose(scene));
}

// Offsets refer to the original material batch, never to the order of the
// active-mesh list. On a camera turn Babylon may reorder or cull that list.
type Range = {
  batch: number;
  start: number;
  count: number;
  material: Material;
};
type Source = {
  ranges: Range[];
  texture: unknown;
  hidden: boolean;
  transform: number;
};

function visible(mesh: AbstractMesh) {
  return (
    mesh.isVisible && mesh.visibility > 0 && mesh.isEnabled() && !mesh.metadata?.hiddenByScript
  );
}

// Include streamed buildings and newly equipped player parts, but don't
// invalidate an entire level each time a transient particle is spawned.
function resident(mesh: AbstractMesh) {
  const data = mesh.metadata;
  return (
    (data?.characterAsset || data?.propBatch || isGround(mesh)) &&
    visible(mesh) &&
    mesh.subMeshes?.length &&
    mesh.getTotalVertices() &&
    !mesh.material?.name.startsWith('objectShadow')
  );
}

function writePose(
  destination: Draw,
  range: Range,
  positions: Float32Array,
  normals: Float32Array,
  uvs: Float32Array
) {
  const { start } = range;
  destination.uvs.set(uvs, start * 2);
  for (let p = 0, k = start * 3; p < positions.length; p += 3, k += 3) {
    destination.positions[k] = positions[p];
    destination.positions[k + 1] = positions[p + 1];
    destination.positions[k + 2] = -positions[p + 2];
    destination.normals[k] = normals[p];
    destination.normals[k + 1] = normals[p + 1];
    destination.normals[k + 2] = -normals[p + 2];
  }
}

export async function captureLive(scene: Scene, map: RayMap = 0) {
  const bound = new Map<AbstractMesh, Source>();
  // Take the revision before the first await. Uploading the ground may
  // overlap several Babylon frames, including a player walking or changing gear.
  const initial = new Map(
    scene.meshes.map(
      (mesh) =>
        [
          mesh,
          {
            transform: mesh.getWorldMatrix().updateFlag,
            texture: mesh.metadata?.diffuseTexture,
            resident: resident(mesh),
          },
        ] as const
    )
  );

  const shot = await capture(scene, (batch, parts) => {
    let start = 0;
    for (const { mesh, material, positions } of parts) {
      if (mesh.name === '_grass_field') continue;
      let source = bound.get(mesh);
      if (!source) {
        const { texture, transform } = initial.get(mesh)!;
        source = { ranges: [], texture, hidden: false, transform };
        bound.set(mesh, source);
      }
      const count = positions.length / 3;
      source.ranges.push({ batch, start, count, material });
      start += count;
    }
  }, map);

  // Model.reshape preserves topology, textures and the renderer history. A
  // changed material layout or a new map cell needs another staged capture.
  function update(
    stage: RayStage,
    onReshape?: (index: number, draw: Shot['draws'][number]) => void
  ): boolean {
    if (scene.isDisposed || !scene.activeCamera) return false;
    updateCamera(scene, stage);
    for (const mesh of scene.meshes) {
      if (!initial.get(mesh)?.resident && resident(mesh)) return false;
    }
    const dirty = new Set<number>();
    for (const [mesh, src] of bound) {
      if (mesh.isDisposed()) return false;
      if (isGround(mesh)) continue;
      const hidden = !visible(mesh);
      if (hidden) {
        if (src.hidden) continue;
        // Several actors can share one material. Collapse only these triangles
        // to one point, so disabling a part doesn't hide its neighbours.
        for (const { batch, start, count } of src.ranges) {
          const draw = shot.draws[batch];
          const base = start * 3;
          for (let i = 1; i < count; i++) {
            draw.positions.copyWithin(base + 3 * i, base, base + 3);
            draw.normals.copyWithin(base + 3 * i, base, base + 3);
          }
          dirty.add(batch);
        }
        src.hidden = true;
        continue;
      }
      if (src.texture !== mesh.metadata?.diffuseTexture) return false;
      const transform = mesh.getWorldMatrix().updateFlag;
      if (
        !src.hidden &&
        src.transform === transform &&
        !mesh.skeleton &&
        !mesh.morphTargetManager &&
        !mesh.metadata?.uvScroll &&
        !mesh.metadata?.characterAsset
      )
        continue;

      const current = extractGeometry(scene, [mesh]);
      // Untextured parts can be omitted, and material order in the scene
      // can differ from batch order when two meshes share only one shader.
      for (const range of src.ranges) {
        const part = current.find((p) => p.material === range.material);
        if (!part || part.positions.length !== range.count * 3) return false;
        writePose(shot.draws[range.batch], range, part.positions, part.normals, part.uvs);
        dirty.add(range.batch);
      }
      src.transform = transform;
      src.hidden = false;
    }
    for (const index of dirty) {
      const model = stage.models[index];
      if (!model) continue;
      const draw = shot.draws[index];
      const { positions, normals, uvs } = sourceGeometry(draw);
      model.reshape(positions, { normals, uvs });
      onReshape?.(index, draw);
    }
    return true;
  }
  return { shot, update };
}
