import { dressGardens } from './gardens';
import { dressFrontages } from './frontage';
import { releaseReplaced } from '../worldRay/source';
import { bindPbr } from '../worldRay/image';
import { forestMaterial } from './understory';
import { moat } from './backwater';
import { contacts, dressRoads } from './wayside';
import { highlands } from './ridges';
import { lightQuays } from './quay';
import { causeways } from './causeway';
import { banks } from './pall';
import { createStandVisibility } from '../worldRay/standVisibility';
import { wilds, woodland } from './wilds';
import { citadel } from './citadel';
import { harvest } from './harvest';
import { vintage } from './vintage';
import { workwear } from './keeper';
import { resizeProps } from './proportion';
import { decorate } from './decorate';
import { runner } from './runner';
import { overcast } from './overcast';
import type { Light, Renderer } from 'raysynapse';
import type { Shot } from './capture';
import type { InnLights } from './dusk';
import { armour } from './armour';
import { masonry } from './masonry';
import { oak, floorboards } from './oak';
import { cellar } from './cellar';
import { lantern } from './lantern';
import { floorShadows } from './footprints';
import { flagstone } from './flagstone';
import { hearths, flame, mountFixtures, campfires } from './hearth';
import { image, type RayStage } from './pipeline';

export const EMBER_FRAMES = 16;
export const EMBER_DT = 1 / 24;

export async function moonlight(r: Renderer, lamps: InnLights) {
  await r.setSky(overcast(), { visible: true });
  r.lighting.clear = [0.051, 0.114, 0.194, 1];
  r.lighting.radiance = [0.58, 0.89, 1.14];
  r.lighting.direction = [-0.76, 0.61, -0.93];
  r.lighting.exposure = 1.09;
  r.effects.environmentScale = 0.297;
  Object.assign(r.effects.finish, {
    filmic: true,
    contrast: 1.414,
    bloomFilter: 'pyramid',
    bloom: 0.19,
    saturation: 0.93,
    sharpen: 0.225,
  });
  Object.assign(r.effects.fog, {
    extinction: 0.0069,
    albedo: [0.53, 0.695, 0.756],
    anisotropy: 0.41,
    ambientScale: 0.87,
    layerHeight: 2.02,
    layerExtinction: 0.018,
    layerFalloff: 1.21,
    distance: 90,
    volumes: banks,
  });
  r.effects.ambientOcclusion.radius = 0.88;
  r.effects.ambientOcclusion.strength = 1;
  r.effects.contactShadows.strength = 0.77;
  lamps.door.intensity = [14, 5.8, 1.6];
  lamps.bounce.intensity = [1.44, 2.59, 4.29];
  if (lamps.front) lamps.front.intensity = [6.23, 3.91, 2.28];
  if (lamps.wings) lamps.wings.intensity = [0.48, 1.19, 1.64];
  if (lamps.rim) lamps.rim.intensity = [16, 4.76, 1.02];
}

export function fireside(r: Renderer, rig: InnLights) {
  const lamps: Light[] = [rig.left, rig.right, rig.bridge, rig.barrel];

  hearths.forEach(({ at: [x, y, z], size: s }, i) => {
    const lamp = lamps[i];
    lamp.position = [x + (i === 3 ? 0.14 : 0), y + 0.29 * s, z + (i < 2 ? 0.1 : 0)];
    lamp.radius = 0.31 * s;
    lamp.range = i === 3 ? 5.5 : 8.5;
    r.addFire(flame(i));
  });
  // A stable bed of coals keeps lighting the wall between gusts.
  const energy = [32, 27, 61, 8];
  let time = 0;
  const flicker = (dt: number) => {
    time += dt;
    lamps.forEach((lamp, i) => {
      const t = time * (1 + 0.043 * i);
      const power =
        energy[i] *
        (1 + 0.075 * Math.sin(9 * t) + 0.044 * Math.sin(16.3 * t) + 0.029 * Math.sin(29.6 * t));
      lamp.intensity = [power, power * 0.258, power * 0.052];
    });
  };
  flicker(0);
  return flicker;
}

// Only bright incisions receive a second unlit pass. RaySynapse alpha.14
// exposes uniform emission but no separate emissive texture slot.
async function inlay(
  r: Renderer,
  d: Shot['draws'][number],
  mask: Uint8Array,
  width: number,
  height: number
) {
  if (!mask.some((v, i) => i % 4 === 3 && v > 10)) return;
  const positions = d.positions.map((v, i) => v + 0.0018 * d.normals[i]);
  const m = r.createMesh({
    name: d.name + ' / inlay',
    positions,
    normals: d.normals,
    uvs: d.uvs,
    indices: d.indices,
    material: {
      unlit: true,
      emissive: [2.2, 0.22, 0.018],
      blend: true,
      base: [1, 1, 1, 0.84],
    },
  });
  await m.setTexture('surface', image(mask, width, height));
  r.spawn(m);
  return () => {
    for (let i = 0; i < positions.length; i++)
      positions[i] = d.positions[i] + 0.0018 * d.normals[i];
    m.reshape(positions, { normals: d.normals, uvs: d.uvs });
  };
}

export async function finishSurfaces({ renderer: r, models }: RayStage, shot: Shot) {
  const details = new Map<number, () => void>();
  for (const [i, d] of shot.draws.entries()) {
    let m = models[i];
    if (!m) continue;
    const s = d.surface;
    const gear = s && armour(s);
    const uniform = s && workwear(s);
    if (s && uniform) {
      m.material().roughness = 0.69;
      await m.setTexture('surface', image(uniform, s.width, s.height));
      continue;
    }
    const maps = d.paving
      ? flagstone(d.paving)
      : (gear ?? (s && (cellar(s) ?? oak(s) ?? masonry(s, d.positions))));
    if (!maps) continue;
    if (d.paving) {
      floorboards(maps, d.paving);
      runner(maps, d.paving);
      floorShadows(maps, d.paving, shot.draws);
      contacts(shot.draws, d.paving, maps);
      const land = await forestMaterial(r, d, maps);
      if (land) {
        m.unload();
        m = models[i] = land.model;
        if (!land.needsAtlas) continue;
      }
    }
    const { width, height } = maps;
    const mat = m.material();
    mat.roughness = 1;
    mat.metallic = 1;
    mat.emissive = [0, 0, 0];
    await bindPbr(m, maps);
    if (gear) {
      const sync = await inlay(r, d, gear.emissive, width, height);
      if (sync) details.set(i, sync);
    }
  }
  return (index: number) => details.get(index)?.();
}

export async function ember(
  stage: RayStage,
  shot: Shot,
  rig: InnLights,
  plan?: ReturnType<typeof woodland>
) {
  const r = stage.renderer;
  await moonlight(r, rig);
  const props = resizeProps(stage, shot.draws);
  const refreshFruit = harvest(stage, props.adjusted);
  const refreshGlass = await vintage(stage, props.adjusted);
  const updateDetail = await finishSurfaces(stage, {
    ...shot,
    draws: props.adjusted,
  });
  const updateInlay = (i: number) => {
    props.refresh(i);
    refreshFruit(i, shot.draws[i]);
    refreshGlass(i, shot.draws[i]);
    updateDetail(i);
  };
  mountFixtures(r);
  await highlands(r);
  await lightQuays(r);
  await causeways(r);
  const current = await moat(r, shot);
  await dressRoads(r, shot);
  const fixtures = await dressFrontages(r, shot);
  await dressGardens(stage, shot);
  const woods = plan ?? woodland(shot.draws);
  const stands = createStandVisibility(r, woods.plants);
  const replaced = await wilds(r, shot, stage.models, woods, stage.lobes, stands);
  stands.update();
  const reveal = await citadel(r, shot);
  const coals = fireside(r, rig);
  const tavern = lantern(stage, shot, rig);
  for (const camp of campfires(shot)) r.addFire(camp);
  const decor = await decorate(stage, props.adjusted);
  // Delay unloading originals until all material lookups have completed.
  releaseReplaced(stage, shot, replaced);
  releaseReplaced(stage, shot, fixtures);
  const flicker = (dt: number) => {
    stands.update();
    reveal();
    current?.(dt);
    coals(dt);
    tavern(dt);
    decor.tick();
  };
  return { updateInlay, flicker };
}
