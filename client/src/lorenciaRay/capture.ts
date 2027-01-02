import { groundName, isGround, type RayMap } from '../worldRay/maps';
import type { WinterLamp } from '../deviasRay/lamps';
import { leafBatch } from './leaves';
import { keeperBatch } from './keeper';
import type { Scene } from '../libs/babylon/exports';
import type { Beacon } from './beacons';
import type { Vector3Tuple as V3 } from 'raysynapse';
import { extractGeometry, type GeometryPart } from './geometry';
import { readSurface, type Surface } from './material';
import { bakeTerrain, type TerrainAtlas } from './terrain';

type Draw = Pick<GeometryPart, 'positions' | 'normals' | 'indices' | 'uvs' | 'colors'> & {
  name: string;
  surface?: Surface;
  foliage?: ReturnType<typeof leafBatch>;
  terrain?: TerrainAtlas;
  paving?: TerrainAtlas;
};
export interface Shot {
  draws: Draw[];
  position: V3;
  direction: V3;
  up: V3;
  fov: number;
  near: number;
  far: number;
  width: number;
  height: number;
  lamps: V3[];
  beacons?: Beacon[];
  winterLamps?: WinterLamp[];
  omitted: Record<string, number>;
}
export const STAND = { yaw: -1.14, pitch: 21, radius: 8.35, fov: 43, lift: 1.06 };
export function frameInn(scene: Scene) {
  const c = scene.activeCamera;
  if (!c || !('alpha' in c) || !('target' in c)) throw Error('Expected the Lorencia camera');
  Object.assign(c, {
    alpha: STAND.yaw,
    beta: ((90 - STAND.pitch) * Math.PI) / 180,
    radius: STAND.radius,
    fov: (STAND.fov * Math.PI) / 180,
  });
  (c.target as { set(x: number, y: number, z: number): void }).set(135.5, 1.65 + STAND.lift, 131.5);
}

// Each unique texture is uploaded once. Positions are baked in the frozen
// pose, so combining identical surfaces cannot affect motion or picking.
function join(parts: GeometryPart[], name: string, surface?: Surface): Draw {
  const size = parts.reduce((n, p) => n + p.positions.length, 0);
  const positions = new Float32Array(size),
    normals = new Float32Array(size);
  const uvs = new Float32Array((size / 3) * 2);
  const indices = new Uint32Array(parts.reduce((n, p) => n + p.indices.length, 0));
  let offset = 0,
    dst = 0;
  for (const p of parts) {
    positions.set(p.positions, offset * 3);
    normals.set(p.normals, offset * 3);
    uvs.set(p.uvs, offset * 2);
    for (const i of p.indices) indices[dst++] = offset + i;
    offset += p.positions.length / 3;
  }
  // Babylon LH to RaySynapse RH. Mirrored source roots are handled at extraction.
  for (let i = 2; i < size; i += 3) {
    positions[i] = -positions[i];
    normals[i] = -normals[i];
  }
  return { name, positions, normals, uvs, indices, surface };
}

export function cameraPose(scene: Scene) {
  const camera = scene.activeCamera!;
  const pos = camera.globalPosition,
    view = camera.getViewMatrix().m;
  return {
    position: [pos.x, pos.y, -pos.z] as V3,
    direction: [view[2], view[6], -view[10]] as V3,
    up: [view[1], view[5], -view[9]] as V3,
    fov: 2 * Math.atan(1 / camera.getProjectionMatrix().m[5]),
    near: camera.minZ,
    far: camera.maxZ,
  };
}

type Bind = (index: number, sources: GeometryPart[]) => void;

export async function capture(scene: Scene, bindLiveDraw?: Bind, map: RayMap = 0): Promise<Shot> {
  const engine = scene.getEngine();
  const shot: Shot = {
    ...cameraPose(scene),
    width: engine.getRenderWidth(),
    height: engine.getRenderHeight(),
    draws: [],
    lamps: [],
    omitted: {},
  };
  for (const light of scene.lights) {
    if (!light.name.startsWith('torchLight') || !light.isEnabled() || light.intensity <= 0)
      continue;
    const p = light.getAbsolutePosition();
    shot.lamps.push([p.x, p.y, -p.z]);
  }
  const parts = extractGeometry(scene, bindLiveDraw ? scene.meshes : undefined);
  const batchKey = map === 0 ? keeperBatch() : (s: Surface) => s.key;
  const winter = map === 2 ? await import('../deviasRay/snow') : undefined;
  const batches = new Map<string, { surface: Surface; parts: GeometryPart[] }>();
  for (const p of parts) {
    if (isGround(p.mesh)) {
      const name = map === 2 ? 'Devias' : 'Lorencia';
      if (p.mesh.name !== groundName(map)) throw Error('Unexpected terrain mesh for ' + name);
      const draw = join([p], name);
      // Live playback only displays the detailed material. Use the same atlas
      // for initial upload, without baking an unused comparison chart.
      const focus: [number, number] = [
        shot.position[0] + shot.direction[0] * 10,
        -shot.position[2] - shot.direction[2] * 10,
      ];
      const a = winter
        ? await winter.bakeSnow(p.mesh, p.uvs, focus)
        : await bakeTerrain(p.mesh, p.uvs, true, bindLiveDraw ? focus : undefined);
      draw.uvs = a.uvs;
      draw.terrain = { width: a.width, height: a.height, uvs: a.uvs, rgba: a.rgba };
      draw.paving = winter || bindLiveDraw ? a : await bakeTerrain(p.mesh, p.uvs, true, focus);
      bindLiveDraw?.(shot.draws.length, [p]);
      shot.draws.push(draw);
    } else if (p.mesh.name === '_grass_field') {
      const draw = join([p], 'Grass');
      draw.colors = p.colors;
      bindLiveDraw?.(shot.draws.length, [p]);
      shot.draws.push(draw);
    } else {
      const surface = await readSurface(p.mesh, p.material);
      if (!surface) {
        const key = p.material.name;
        shot.omitted[key] = (shot.omitted[key] ?? 0) + 1;
        continue;
      }
      const key = batchKey(surface);
      let batch = batches.get(key);
      if (!batch) batches.set(key, (batch = { surface, parts: [] }));
      batch.parts.push(p);
    }
  }
  for (const { surface, parts } of batches.values()) {
    bindLiveDraw?.(shot.draws.length, parts);
    shot.draws.push(join(parts, surface.name || 'prop', surface));
  }
  if (map === 0) {
    for (const draw of shot.draws) draw.foliage = leafBatch(draw);
  }
  if (!shot.draws.some((d) => d.terrain)) throw Error('Map terrain is not visible');
  if (typeof window !== 'undefined' && engine.getRenderingCanvas()) {
    if (map === 2) {
      const { readWinterLamps } = await import('../deviasRay/lamps');
      shot.winterLamps = await readWinterLamps();
    } else {
      const { readBeacons } = await import('./beacons');
      shot.beacons = await readBeacons();
    }
  }
  return shot;
}
