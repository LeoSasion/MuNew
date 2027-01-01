import { growIvy, ivyStrips } from '../worldRay/ivy';
import type { Ground } from '../worldRay/vegetation';
import type { Draw } from './pipeline';

// S6 Object1 Grass01 and Grass02. The straw bales called grass_01,
// custom HD packs, animated materials and other maps are not candidates.
export function lorenciaIvy(draws: readonly Draw[], ground: Ground) {
  const perPatch = 20,
    ids: number[] = [];
  const runners: NonNullable<ReturnType<typeof ivyStrips>> = [];
  for (const [i, d] of draws.entries()) {
    const s = d.surface;
    if (
      d.name !== 'tree_08' ||
      s?.name !== d.name ||
      s.width !== 32 ||
      s.height !== 32 ||
      s.pixels?.length !== 4096 ||
      !d.uvs ||
      !d.positions ||
      !d.indices ||
      d.terrain ||
      d.colors ||
      s.character ||
      s.emissive ||
      s.blended ||
      s.alpha !== 1 ||
      !s.cutout ||
      !s.doubleSided ||
      s.cutoff !== 0.25
    )
      continue;
    const strips = ivyStrips(d, ground, perPatch);
    if (!strips) continue;
    ids.push(i);
    for (const row of strips) runners.push(row);
  }
  if (!ids.length) return;
  const canopy = growIvy(runners, ground, perPatch);
  if (canopy) return { ...canopy, ids };
}
