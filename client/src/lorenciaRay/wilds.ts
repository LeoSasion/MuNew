import { lorenciaIvy } from './ivy';
import { plantIvy } from '../worldRay/ivy';
import type { createStandVisibility } from '../worldRay/standVisibility';
import { canScatterLeaves } from '../worldRay/leaf';
import { gardenPlots, inGarden } from './gardens';
import type { Model, Renderer } from 'raysynapse';
import type { Shot } from './capture';
import { canopyFerns, understory } from '../worldRay/grove';
import { SIDE as side, STRIDE, forestFloor } from '../worldRay/ground';
import {
  planVegetation,
  spawnVegetation,
  type Plant,
  type VegetationProfile,
} from '../worldRay/vegetation';
import type { Draw } from './pipeline';

export { forestFloor } from '../worldRay/ground';
export { variations } from '../worldRay/vegetation';

const clamp = (s: number) => Math.max(0.58, Math.min(1.24, s));

// Only Lorencia's verified S6 surfaces and proportions. Keep fallen logs,
// the tavern interior and unknown material packs untouched.
const vegetation: VegetationProfile = {
  accept: ({ x, z, height, spread }, stride) =>
    spread > 0.1 &&
    spread < 6 &&
    (height > 0.22 || (stride === 18 && height < 0.02)) &&
    height < 9 &&
    !(x > 119 && x < 132 && z < -122 && z > -139),
  pairDistance: 0.8,
  rules: [
    {
      name: 'tree_03',
      cutout: false,
      stride: 252,
      species: 'stump',
      pair: { name: 'tree_04', stride: 18, cutout: false },
      size: (p) => (p.height < 0.81 && p.spread < 1.8 ? p.height / 0.38 : undefined),
    },
    {
      name: 'tree_03',
      cutout: false,
      stride: 75,
      species: 'pine',
      rootBand: 0.22,
      pair: { name: 'tree_06', stride: 432, cutout: true },
      size: (p) => (p.height > 3 && p.spread < 1.5 ? clamp(p.height / 5.9) : undefined),
    },
    {
      name: 'tree_03',
      cutout: false,
      stride: 819,
      species: 'oak',
      rootBand: 0.22,
      size: (p) => (p.height > 4 && p.spread > 3 ? clamp(p.height / 5.3) : undefined),
    },
    {
      name: 'tree_07',
      cutout: true,
      stride: [1440, 720],
      species: 'thorn',
      size: (p) => (p.height > 1 && p.spread > 1.5 ? clamp(p.height / 1.9) : undefined),
    },
    {
      name: 'tree_09',
      cutout: true,
      stride: 336,
      species: 'fern',
      size: (p) => (p.height < 2.2 ? clamp(p.height) : undefined),
    },
    {
      name: 'tree_01',
      cutout: true,
      stride: 288,
      species: 'thorn',
      pair: { name: 'tree_02', stride: 96, cutout: true },
      size: (p) => clamp(p.height * 0.67),
    },
  ],
};

type Woods = { plants: Plant[]; hidden: Set<number>; ivy?: ReturnType<typeof lorenciaIvy> };

export function woodland(draws: Draw[]): Woods {
  const terrain = draws.find((d) => d.terrain);
  if (!terrain) return { plants: [] as Plant[], hidden: new Set<number>() };
  const ground = forestFloor(terrain.positions);
  const plan = planVegetation(draws, ground, vegetation);
  const beds = gardenPlots(draws);
  if (beds.length) {
    plan.plants = plan.plants.filter(({ species, transform: { position } }) => {
      if ((species !== 'fern' && species !== 'thorn') || !Array.isArray(position)) return true;
      return !inGarden(beds, position[0], position[1], position[2]);
    });
  }
  const map = terrain.paving?.moor;
  if (map?.length === side * side * STRIDE) {
    const obstacles = draws.filter(
      (d, i) =>
        !plan.hidden.has(i) &&
        !d.terrain &&
        (d.surface?.character ||
          /^(tile_|c_wall|tombstone|grave_|steel_barred|bridge_|ston0|stone_statue|fire_|horse_drawn|drum|well|signboard|streetlight|joint)/.test(
            d.name
          ))
    );
    understory(plan.plants, ground, map, obstacles, {
      grass: 0,
      soil: 1,
      maxStep: 0.12,
      seed: 0x3a4c91,
      allowed: (x, y, z) => y >= 0.95 && y <= 2.48 && !(x > 104 && x < 161 && z < -102 && z > -161),
    });
  }
  canopyFerns(plan.plants);
  const ivy = lorenciaIvy(draws, ground);
  if (ivy) for (const index of ivy.ids) plan.hidden.add(index);
  return { ...plan, ivy };
}

export async function wilds(
  r: Renderer,
  shot: Shot,
  models: readonly (Model | undefined)[],
  plan = woodland(shot.draws),
  lobes = false,
  visibility?: ReturnType<typeof createStandVisibility>
) {
  const scatter = canScatterLeaves(lobes, r.stats?.programs);
  if (plan.ivy) await plantIvy(r, plan.ivy.mesh, 'Lorencia / ivy');
  return spawnVegetation(r, models, plan, 'Lorencia', scatter, visibility);
}
