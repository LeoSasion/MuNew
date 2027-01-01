import type { Renderer } from 'raysynapse';
import { partitionGround, type GroundDraw, type GroundProfile } from './ground';
import { roadAtlas, type RoadProfile } from './road';
import { bindPbr, type PbrMaps } from './image';

export type GroundDetail = GroundProfile & {
  road?: RoadProfile;
  detailName: string;
  landName: string;
  makeTexture: (span: number) => PbrMaps;
};

// The tracked model can be the road itself if a crop has no other surfaces.
// Only a remaining land mesh needs the source atlas bound by the caller.
// Never allocate a detail texture for an unsupported layout or empty split.
export async function spawnGroundDetail(
  r: Renderer,
  d: GroundDraw,
  rgb: Uint8Array,
  profile: GroundDetail,
  atlas?: PbrMaps
) {
  const parts = partitionGround(d, rgb, profile);
  if (!parts) return;
  const material = { roughness: 1, metallic: 1, doubleSided: true };
  const field = profile.makeTexture(profile.span);
  if (parts.floor.indices.length) {
    const m = r.createMesh({
      ...parts.floor,
      name: profile.detailName,
      material: { ...material },
    });
    await bindPbr(m, field);
    r.spawn(m);
  }
  let remaining = parts.land;
  if (profile.road && atlas && d.paving?.moor) {
    const road = roadAtlas(parts.land, d.paving.moor, atlas, field, profile, profile.road);
    if (road) {
      const lanes = r.createMesh({
        ...road.mesh,
        name: profile.road.name,
        material: { ...material },
      });
      await bindPbr(lanes, road.maps);
      r.spawn(lanes);
      if (!road.land.indices.length) return { model: lanes, needsAtlas: false };
      remaining = { ...road.land, colours: undefined };
    }
  }
  const land = r.createMesh({ ...remaining, name: profile.landName, material });
  r.spawn(land);
  return { model: land, needsAtlas: true };
}
