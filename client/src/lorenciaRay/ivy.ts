import { footings, type Footing } from '../worldRay/runners';
import { stock } from './stock';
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
  const edges: Footing[] = [];
  for (const d of draws) {
    if (
      !/^(joint|c_wall04|c_wall06)$/.test(d.name) ||
      d.surface?.character ||
      d.surface?.blended ||
      !d.positions ||
      !d.indices
    )
      continue;
    for (const edge of footings(d.positions, d.indices, ground)) edges.push(edge);
  }
  if (draws.some((d) => d.paving)) {
    for (const [x, z, y, size, a] of stock) {
      if (Math.abs((ground(x, z) ?? Infinity) - y) >= 0.045) continue;
      for (let k = 0; k < 4; k++) {
        const u = Math.cos(a + (k * Math.PI) / 2),
          v = Math.sin(a + (k * Math.PI) / 2);
        edges.push({
          x: x + 0.5 * size * (u + v),
          z: z + 0.5 * size * (v - u),
          dx: -size * v,
          dz: size * u,
          outside: [u, v],
        });
      }
    }
  }
  // Grass01 and Grass02 each contain five groups of four crossing strips.
  const canopy = growIvy(runners, ground, perPatch, edges, 4);
  if (canopy) return { ...canopy, ids };
}
