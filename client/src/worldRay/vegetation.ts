import type { Model, Renderer, SpawnOptions } from 'raysynapse';
import { bark, dice, grow, rings, shoots, type Species } from './flora';
import { foliageMaterial, leafThickness, softenFernBacklight, wrapLeafNormals } from './leaf';
import { image } from './image';
import { variation } from './material';

export type Plot = { x: number; z: number; y: number; height: number; spread: number };
export type Plant = {
  species: Species;
  variant: number;
  transform: SpawnOptions;
  wrappedTint?: SpawnOptions['tint'];
};
export type Ground = (x: number, z: number) => number | undefined;

type Draw = {
  name: string;
  positions: Float32Array;
  indices: Uint32Array;
  terrain?: unknown;
  surface?: { character: boolean; cutout: boolean; blended: boolean };
};

type Part = { name: string; cutout: boolean; stride: number };
type Rule = Omit<Part, 'stride'> & {
  // Alternative layouts of the same source are tried in order.
  stride: number | readonly number[];
  rootBand?: number;
  pair?: Part;
  species: Species;
  // Return undefined to keep the entire original batch.
  size: (p: Plot) => number | undefined;
};

export type VegetationProfile = {
  accept: (p: Plot, stride: number) => boolean;
  pairDistance: number;
  rules: readonly Rule[];
};

// S6 concatenates placements with a fixed number of vertices per surface.
// A partial group, crossing index or missing terrain vetoes the whole batch.
function stands(
  draw: Draw,
  stride: number,
  ground: Ground,
  profile: VegetationProfile,
  rootBand?: number
) {
  const p = draw.positions;
  if (
    !Number.isSafeInteger(stride) ||
    stride <= 0 ||
    stride % 3 ||
    !p.length ||
    p.length % (stride * 3) ||
    draw.indices.length !== p.length / 3 ||
    draw.indices.some((v, i) => Math.floor(v / stride) !== Math.floor(i / stride))
  )
    return;
  const list: Plot[] = [];
  for (let i = 0; i < p.length; i += stride * 3) {
    let x0 = Infinity,
      x1 = -Infinity,
      y0 = Infinity,
      y1 = -Infinity,
      z0 = Infinity,
      z1 = -Infinity;
    for (let j = i; j < i + stride * 3; j += 3) {
      x0 = Math.min(x0, p[j]);
      x1 = Math.max(x1, p[j]);
      y0 = Math.min(y0, p[j + 1]);
      y1 = Math.max(y1, p[j + 1]);
      z0 = Math.min(z0, p[j + 2]);
      z1 = Math.max(z1, p[j + 2]);
    }
    const spread = Math.max(x1 - x0, z1 - z0),
      height = y1 - y0;
    if (!(spread > 0 && Number.isFinite(spread) && Number.isFinite(height))) return;
    let x = (x0 + x1) / 2,
      z = (z0 + z1) / 2;
    if (rootBand !== undefined) {
      // Bent crowns can overhang a road. Preserve the actual foot of the tree.
      let n = 0,
        s = 0,
        t = 0;
      for (let j = i; j < i + stride * 3; j += 3)
        if (p[j + 1] < y0 + rootBand) {
          s += p[j];
          t += p[j + 2];
          n++;
        }
      if (!n) return;
      x = s / n;
      z = t / n;
    }
    const y = ground(x, z);
    if (y === undefined || !Number.isFinite(y)) return;
    const plot = { x, z, y, height, spread };
    if (!profile.accept(plot, stride)) return;
    list.push(plot);
  }
  return list;
}

export const variations: Record<Species, number> = {
  pine: 3,
  oak: 3,
  thorn: 2,
  fern: 2,
  sedge: 4,
  stump: 4,
};
export function seedAt(x: number, z: number) {
  return Math.imul(Math.round(x * 100), 73856093) ^ Math.imul(Math.round(z * 100), 19349663);
}

export function place(
  plants: Plant[],
  species: Species,
  plot: Pick<Plot, 'x' | 'y' | 'z'>,
  size: number
) {
  const { x, y, z } = plot,
    random = dice(seedAt(x, z));
  const variant = Math.floor(random() * variations[species]),
    yaw = random() * Math.PI;
  // Neighbouring clumps change colour together, with a little local
  // variation. Warm dry patches contrast with cool green hollows.
  const grass = species === 'sedge' || species === 'fern' || species === 'thorn';
  const dry = grass ? 2 * variation(x / 256, -z / 256, 17, 21) - 1 : 0;
  const hue = random() - 0.5 - dry * 1.25,
    light = 0.81 + random() * 0.39;
  const width = size * (0.87 + random() * 0.22);
  plants.push({
    species,
    variant,
    transform: {
      position: [x, y, z],
      rotation: [0, Math.sin(yaw), 0, Math.cos(yaw)],
      scale: [width, size, width],
      // Dry patches can turn fern pinnae yellow under warm lamps.
      // Limit their shift without changing the neighbouring sedges.
      tint:
        species === 'fern'
          ? [0.94 + 0.11 * hue, 0.94 + (light - 1) * 0.48, 1.01 - 0.085 * hue]
          : [light + 0.33 * hue, light + 0.11 * dry, light - 0.16 * hue],
      pickable: false,
    },
  });
}

export function planVegetation(draws: readonly Draw[], ground: Ground, profile: VegetationProfile) {
  const plants: Plant[] = [],
    hidden = new Set<number>();
  const props = draws
    .map((d, i) => ({ d, i }))
    .filter(({ d }) => d.surface && !d.terrain && !d.surface.character && !d.surface.blended);

  function paired(index: number, trunk: Plot[], pair: Part) {
    for (const { d, i } of props) {
      if (i === index || hidden.has(i) || d.name !== pair.name || d.surface?.cutout !== pair.cutout)
        continue;
      const leaf = stands(d, pair.stride, ground, profile);
      if (
        leaf?.length === trunk.length &&
        trunk.every((p, j) => Math.hypot(p.x - leaf[j].x, p.z - leaf[j].z) < profile.pairDistance)
      )
        return i;
    }
  }

  for (const { d, i } of props) {
    if (hidden.has(i)) continue;
    for (const rule of profile.rules) {
      if (d.name !== rule.name || d.surface?.cutout !== rule.cutout) continue;
      let plots: Plot[] | undefined;
      for (const stride of typeof rule.stride === 'number' ? [rule.stride] : rule.stride) {
        plots = stands(d, stride, ground, profile, rule.rootBand);
        if (plots) break;
      }
      if (!plots) continue;
      const sizes = plots.map(rule.size);
      if (sizes.some((s) => s === undefined || !Number.isFinite(s) || s <= 0)) continue;
      const companion = rule.pair && paired(i, plots, rule.pair);
      if (rule.pair && companion === undefined) continue;
      for (let j = 0; j < plots.length; j++) place(plants, rule.species, plots[j], sizes[j]!);
      if (companion !== undefined && !rule.cutout) hidden.add(companion);
      hidden.add(i);
      if (companion !== undefined && rule.cutout) hidden.add(companion);
      break;
    }
  }
  return { plants, hidden };
}

export async function spawnVegetation(
  r: Renderer,
  models: readonly (Model | undefined)[],
  plan: ReturnType<typeof planVegetation>,
  label: string,
  scatter = false,
  visibility?: { add(index: number, object: { visible: boolean }): void }
) {
  const { plants, hidden } = plan;
  // A verified batch can be fully covered by another planting pass. In
  // comparison mode the source models still need to be hidden in this case.
  if (!plants.length && !hidden.size) return new Set<number>();
  // Select originals by their actual model handles. No reliance on renderer
  // spawn ordering and no changes to Babylon geometry, collisions or picking.
  const originals = new Set([...hidden].map((i) => models[i]));
  const sources = r.objects.filter((o) => originals.has(o.model));
  const barkMap = bark();
  const foliage = new Map<Species, ReturnType<typeof shoots> & { thickness?: Uint8Array }>();
  const library = new Map<string, Model[]>();
  for (const [i, { species, variant, transform, wrappedTint }] of plants.entries()) {
    const key = species + ' ' + variant;
    let parts = library.get(key);
    if (!parts) {
      const { wood, leaves } = grow(species, variant);
      parts = [];
      if (wood.indices.length) {
        const m = r.createMesh({
          name: label + ' / bark ' + key,
          ...wood,
          material: { roughness: 0.88 },
        });
        const { rgba, n, normal } = barkMap;
        await m.setTexture('surface', image(rgba, n, n));
        await m.setTexture('surface', image(normal, n, n), 'normal');
        parts.push(m);
      }
      if (leaves.indices.length) {
        const material = foliageMaterial(species, scatter);
        if (!scatter && species !== 'stump' && species !== 'oak') {
          wrapLeafNormals(leaves);
          if (species === 'fern') softenFernBacklight(leaves);
          material.doubleSided = false;
        }
        const m = r.createMesh({
          name: label + ' / foliage ' + key,
          ...leaves,
          material,
        });
        if (!foliage.has(species)) {
          const chart = species === 'stump' ? rings() : shoots(species);
          foliage.set(species, {
            ...chart,
            thickness: material.lobes?.scatter
              ? leafThickness(species, chart.rgba, chart.n)
              : undefined,
          });
        }
        const { rgba, n, normal, thickness } = foliage.get(species)!;
        await m.setTexture('surface', image(rgba, n, n));
        if (normal) await m.setTexture('surface', image(normal, n, n), 'normal');
        if (thickness) await m.setTexture('surface', image(thickness, n, n), 'scatter');
        parts.push(m);
      }
      library.set(key, parts);
    }
    const instance =
      !scatter && species === 'fern' && wrappedTint
        ? { ...transform, tint: wrappedTint }
        : transform;
    for (const part of parts) {
      const object = r.spawn(part, instance);
      visibility?.add(i, object);
    }
  }
  for (const original of sources) original.visible = false;
  return hidden;
}
