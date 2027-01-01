import { bramble, brambleMaps } from './bramble';
import type { gardenBed, GardenBed } from './gardenBed';
import { kerb, kerbMaps } from './kerb';
import { loam } from './loam';

type Mesh = ReturnType<typeof kerb>;
type Maps = ReturnType<typeof loam>;
type Bed = ReturnType<typeof gardenBed> & { bed: GardenBed };
type V = [number, number, number];
type Model = {
  setTexture(name: string, data: ImageData, slot: 'colour' | 'normal' | 'surface'): Promise<void>;
  unload(): void;
};
// Keep map and mesh generation independent of the runtime renderer package.
export interface GardenRenderer<M extends Model = Model> {
  createMesh(
    input: Mesh & { name: string; material: { doubleSided: boolean; roughness: number } }
  ): M;
  spawn(
    model: M,
    options: {
      pickable: false;
      position?: V;
      scale?: number;
      rotation?: [number, number, number, number];
      tint?: V;
    }
  ): unknown;
}
function combine(input: Mesh[]): Mesh {
  const out: Mesh = { positions: [], indices: [], normals: [], colours: [], uvs: [] };
  for (const m of input) {
    const offset = out.positions.length / 3;
    for (const i of m.indices) out.indices.push(i + offset);
    for (const key of ['positions', 'normals', 'uvs', 'colours'] as const)
      for (const v of m[key]) out[key].push(v);
  }
  return out;
}
function textures({ width, height, rgba, normal, orm }: Maps) {
  const image = (data: Uint8Array) => new ImageData(new Uint8ClampedArray(data), width, height);
  return { colour: image(rgba), normal: image(normal), surface: image(orm) };
}
export async function plantGardens<M extends Model>(r: GardenRenderer<M>, beds: Bed[]) {
  const models: M[] = [];
  const dispose = () => {
    for (const m of models.splice(0)) m.unload();
  };
  const stats = { plots: beds.length, bush: 0, rosette: 0, tuft: 0, triangles: 0 };
  if (!beds.length) return { stats, dispose };
  const build = async (
    name: string,
    mesh: Mesh,
    maps: ReturnType<typeof textures>,
    twoSided = false
  ) => {
    const model = r.createMesh({
      ...mesh,
      name,
      material: { doubleSided: twoSided, roughness: 1 },
    });
    models.push(model);
    for (const slot of ['colour', 'normal', 'surface'] as const)
      await model.setTexture('surface', maps[slot], slot);
    return model;
  };
  try {
    const borders = combine(
      beds.map(({ bed: b }) =>
        kerb(
          b.edge.map(([x, z]) => [x, b.level, z]),
          b.width,
          0.307,
          b.seed,
          b.closed
        )
      )
    );
    const soil = combine(beds.map((b) => b.soil));
    const stone = await build('garden stone', borders, textures(kerbMaps()));
    const earth = await build('garden loam', soil, textures(loam()));
    stats.triangles = (borders.indices.length + soil.indices.length) / 3;
    const atlas = textures(brambleMaps()),
      plants = beds.flatMap((b) => b.plants);
    const prototypes = new Map<string, { model: M; faces: number }>();
    const instances = [];
    for (const p of plants) {
      const key = p.habit + p.variant;
      let asset = prototypes.get(key);
      if (!asset) {
        const mesh = bramble(301 + 71 * p.variant, p.habit);
        asset = {
          model: await build('garden ' + key, mesh, atlas, true),
          faces: mesh.indices.length / 3,
        };
        prototypes.set(key, asset);
      }
      stats[p.habit]++;
      stats.triangles += asset.faces;
      instances.push({ model: asset.model, p });
    }
    // No visible changes until the last upload succeeds. Source objects stay intact.
    r.spawn(stone, { pickable: false });
    r.spawn(earth, { pickable: false });
    for (const { model, p } of instances) {
      const a = p.angle * 0.5,
        w = p.warmth;
      r.spawn(model, {
        pickable: false,
        position: [p.x, p.y, p.z],
        scale: p.scale,
        rotation: [0, Math.sin(a), 0, Math.cos(a)],
        tint: [0.67 + 0.33 * w, 0.97 - 0.19 * w, 1 - 0.43 * w],
      });
    }
    return { stats, dispose };
  } catch (e) {
    dispose();
    throw e;
  }
}
