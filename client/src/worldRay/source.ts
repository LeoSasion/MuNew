import type { Model, MeshInput, Renderer } from 'raysynapse';
import { leafFaces } from './leaf';
import { image } from './image';

export type RayStage = {
  renderer: Renderer;
  // The slot index always matches Shot.draws, even when a procedural
  // replacement has already taken over the original mesh.
  models: (Model | undefined)[];
  errors: string[];
  // Record the optional material pipeline reserved at creation. A renderer
  // can have no program errors and still lack that pipeline.
  lobes?: boolean;
};

type Source = {
  name: string;
  positions: Float32Array;
  normals: Float32Array;
  uvs: Float32Array;
  indices: Uint32Array;
  colors?: Float32Array;
  foliage?: 'field' | 'canopy';
  terrain?: { width: number; height: number; rgba: Uint8Array };
  surface?: {
    character: boolean;
    doubleSided: boolean;
    cutoff: number;
    blended: boolean;
    alpha: number;
    emissive: boolean;
    width: number;
    height: number;
    pixels: Uint8Array;
  };
};

type SceneInput = { draws: readonly Source[] };

// A replacement plan is indexed by the original draw list. Never apply it
// to characters, the terrain or partially transparent effect meshes.
function canReplace(draw: Source | undefined) {
  return draw?.surface && !draw.terrain && !draw.surface.character && !draw.surface.blended;
}

// Keep the source ranges intact for the live pose writer. A topology
// change at upload must be mirrored if a streamed crown is reshaped.
export function sourceGeometry(draw: Source) {
  const { positions, normals, uvs, indices, colors, foliage } = draw;
  if (!foliage) return { positions, normals, uvs, indices, colours: colors };
  const colours = colors ?? new Float32Array((positions.length / 3) * 4).fill(1);
  return leafFaces({ positions, normals, uvs, indices, colours }, foliage);
}

export async function populate(stage: RayStage, shot: SceneInput, replaced?: ReadonlySet<number>) {
  const { renderer: r, models } = stage;
  for (const [index, draw] of shot.draws.entries()) {
    if (replaced?.has(index) && canReplace(draw)) {
      models.push(undefined);
      continue;
    }
    const { surface: s, terrain: t, name } = draw;
    const material: MeshInput['material'] = {
      doubleSided: draw.foliage ? false : (s?.doubleSided ?? !t),
      cutoff: s?.cutoff ?? 0,
      blend: s?.blended ?? false,
      base: [1, 1, 1, s?.alpha ?? 1],
      metallic: 0,
      roughness: 0.8,
      unlit: s?.emissive ?? false,
    };
    const model = r.createMesh({
      name,
      ...sourceGeometry(draw),
      material,
    });
    models.push(model);
    const map = t
      ? image(t.rgba, t.width, t.height)
      : s
        ? image(s.pixels, s.width, s.height)
        : null;
    if (map) await model.setTexture('surface', map);
    r.spawn(model);
  }
}

// A comparison view has already uploaded the old models. Preserve its
// stable indices, even when several batches share a material.
export function releaseReplaced(
  { models }: RayStage,
  shot: SceneInput,
  replaced: ReadonlySet<number>
) {
  for (const index of replaced) {
    if (!canReplace(shot.draws[index])) continue;
    models[index]?.unload();
    models[index] = undefined;
  }
}
