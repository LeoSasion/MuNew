import { drop, taperScale } from './proportion';
import type { FireOptions, Renderer, Vector3Tuple as V3 } from 'raysynapse';
import type { Shot } from './capture';
import type { InnLights } from './dusk';
import type { Beacon } from './beacons';
import type { RayStage } from './pipeline';
import { traceContacts } from '../worldRay/probes';

// Centres, wick height and horizontal arms measured on Candle01's crossed
// flame triangles. Keep the shortened stems and the flames together.
const originals = [
  [122.466, 3.467, -134.418, 0.076, -0.131],
  [124.554, 3.467, -134.646, 0.131, -0.076],
  [126.615, 3.467, -134.489, 0.131, -0.076],
  [126.584, 3.217, -128.253, 0.076, -0.131],
  [125.31, 3.217, -122.533, 0, 0.151],
] as const;

export const stands = originals.map(
  ([x, y, z, u, v]) =>
    [
      x,
      z < -134 ? 2.75 + (y - 2.75) * taperScale : 2.513 - drop + (y - 2.5) * taperScale,
      z,
      u,
      v,
    ] as const
);

export function candleFire(index: number): FireOptions {
  const [x, y, z, u, v] = stands[index];
  return {
    lower: [x - 0.214, y - 0.098, z - 0.214],
    upper: [x + 0.214, y + 0.248, z + 0.214],
    scale: 0.165,
    rate: 60,
    steady: true,
    seed: 739 + index * 13,
    wind: [0.014, 0, -0.007],
    turbulence: 0.55,
    roll: 0.38,
    cooling: 1.18,
    fade: 1.25,
    sources: [-1, 0, 1].map((k) => {
      const h = y - (k ? 0.054 * taperScale : 0);
      return {
        a: [x + k * u, h, z + k * v] as V3,
        b: [x + k * u, h + 0.013, z + k * v] as V3,
        radius: 0.0135,
        strength: 1.38,
        velocity: [0, 0.27, 0] as V3,
        soot: 0.009,
        breakup: 0.27,
      };
    }),
    flame: {
      brightness: 2.55,
      body: [1, 0.28, 0.022],
      core: [1.62, 1.17, 0.51],
      baseStrength: 0.055,
    },
    smoke: { density: 0.03 },
    sparks: { count: 0 },
  };
}

const smooth = (d: number) => {
  const t = Math.max(0, Math.min(1, d));
  return t * t * (3 - 2 * t);
};

// An eye inside the room, or the ground under the reticle of the overhead
// game camera. Do not adapt to a room seen down the street.
export function inRoom(eye: readonly number[], dir: readonly number[]) {
  const cast = dir[1] < -0.26 ? Math.max(0, (eye[1] - 2.25) / -dir[1]) : 0;
  const t = cast * smooth((eye[1] - 3.9) / 2.7);
  const x = eye[0] + t * dir[0],
    z = -eye[2] - t * dir[2];
  return smooth(Math.min(x - 120.75, 129.43 - x, z - 120.75, 137.25 - z) * 0.64);
}

export function duplicate([x, y, z]: V3, beacons: readonly Beacon[]) {
  const match = ([a, b, c]: readonly number[]) =>
    Math.abs(x - a) < 0.21 && Math.abs(z - c) < 0.21 && Math.abs(y - b) < 0.42;
  return originals.some(match) || stands.some(match) || beacons.some((b) => match(b.position));
}

const recipes = {
  // Candela, green and blue fractions, reach and radius. The two sides
  // of a bridge are closer than the tall street lamps.
  street: [18, 0.494, 0.195, 7.8, 0.225],
  fire: [27, 0.22, 0.036, 8.5, 0.37],
  torch: [16.4, 0.374, 0.099, 6.7, 0.205],
  bridge: [3.45, 0.46, 0.18, 4.8, 0.19],
} as const;

function streetLights(r: Renderer, beacons: readonly Beacon[]) {
  for (const { kind, position } of beacons) {
    const [power, g, b, range, radius] = recipes[kind];
    r.addLight({
      position: [...position],
      intensity: [power, g * power, b * power],
      range,
      radius,
    });
  }
}

export function lantern({ renderer: r, models }: RayStage, shot: Shot, rig: InnLights) {
  const beacons = shot.beacons ?? [];
  traceContacts(r.effects, 1);
  r.effects.diffuseSamples = 16;
  r.effects.screenReflections = {
    quality: 'high',
    maxRoughness: 0.55,
    thickness: 0.12,
    maxDistance: 18,
    edgeFade: 0.13,
  };
  Object.assign(r.effects.contactShadows, {
    enabled: true,
    strength: 0.91,
    lamps: 4,
    thickness: 0.0045,
  });
  r.effects.ambientOcclusion.radius = 0.72;
  Object.assign(r.effects.finish, {
    bloom: 0.182,
    contrast: 1.447,
    saturation: 0.877,
    sharpen: 0.246,
  });
  r.lighting.clear = [0.025, 0.065, 0.131, 1];
  r.lighting.radiance = [0.56, 0.809, 0.953];
  for (const [i, d] of shot.draws.entries()) {
    const mat = models[i]?.material();
    if (!mat) continue;
    if (/^tile_wood0[23]$/.test(d.name)) mat.doubleSided = true;
    if (d.name === 'light_02') {
      mat.base = [0, 0, 0, 0];
      mat.emissive = [0, 0, 0];
    }
    if (d.name === 'candle2') {
      mat.emissive = [6.4, 2.95, 0.74];
      mat.base = [1, 1, 1, 0.38];
    }
    if (d.name === 'streetlight_brightness2') mat.emissive = [4.2, 1.7, 0.33];
  }
  streetLights(r, beacons);
  // Split the narrow pools of candlelight from the omnidirectional fill.
  // The latter reaches the wall and the rafters.
  const groups = stands.map(([x, y, z], i) => {
    r.addFire(candleFire(i));
    const position: V3 = [x, y + 0.057, z];
    const globe = r.addLight({ position, range: 4.24, radius: 0.23 });
    const pool = r.addLight({
      position: [x, y + 0.098, z + 0.08],
      range: 3.88,
      radius: 0.24,
      direction: [0, -1, 0],
      inner: 0.66,
      outer: 1.315,
    });
    return { globe, pool };
  });
  // Cool grazing light through the doorway and two back windows.
  rig.door.position = [130.4, 4.67, -132.04];
  rig.door.direction = [-0.906, -0.421, 0.042];
  rig.door.inner = 0.24;
  rig.door.outer = 0.65;
  rig.door.range = 8.5;
  rig.door.intensity = [7.5, 13.9, 22.2];
  const shaft = (position: V3, direction: V3, intensity: V3, range: number, outer: number) =>
    r.addLight({ position, direction, intensity, radius: 0.39, range, inner: outer * 0.51, outer });
  shaft([124.55, 3.68, -137.59], [-0.155, -0.49, 0.858], [3.42, 6.94, 11.65], 5.4, 0.76);
  shaft([121.43, 3.6, -127.98], [0.85, -0.51, -0.13], [5.1, 10.9, 17.7], 6.6, 0.87);
  shaft([125.3, 3.66, -121.27], [0.149, -0.53, -0.835], [4.1, 8.53, 13], 5.7, 0.74);
  // Warm light returned by the oak, below the line of the counter.
  shaft([124.45, 3.09, -132.17], [0, -0.49, -0.872], [2.4, 1.02, 0.32], 4.7, 1.18);
  shaft([126.2, 3.24, -131.8], [0.955, -0.257, 0.145], [6.5, 2.85, 0.92], 5.8, 1.28);
  shaft([123.8, 3.18, -129.3], [-0.686, -0.609, 0.398], [4.78, 8.32, 13.46], 5.2, 1.14);
  shaft([126.52, 3.62, -125.21], [-0.62, -0.5, -0.6], [3.4, 5.87, 10.2], 6.1, 1.16);
  shaft([124.08, 3.42, -133.41], [0.56, 0.025, -0.83], [6.87, 3.38, 1.24], 4.85, 1.01);
  shaft([124.93, 3.81, -133.86], [-0.648, -0.21, -0.73], [4.72, 2.46, 0.874], 4.75, 1.23);
  // Cool rim through the end window on the near glasses and the cask.
  shaft([126.78, 3.58, -136.78], [-0.16, -0.34, 0.927], [4.2, 8.85, 16.52], 6.2, 0.77);
  shaft([127.8, 3.87, -129.32], [-0.74, -0.55, 0.39], [4.1, 1.87, 0.57], 4.4, 1.08);
  let t = 0,
    adapt = inRoom(r.camera.position.toArray(), r.camera.direction);
  const advance = (dt: number) => {
    t += dt;
    const room = inRoom(r.camera.position.toArray(), r.camera.direction);
    adapt += (room - adapt) * (1 - Math.exp(-dt * (room > adapt ? 2.6 : 4.7)));
    r.lighting.exposure = 1.09 + 0.222 * adapt;
    // A cool sky feeds the probes in the woods. Keep its contribution
    // lower under the roof and reuse the continuous doorway adaptation.
    r.effects.environmentScale = 1.43 - 0.86 * adapt;
    r.effects.fog.extinction = 0.0074 - 0.0044 * adapt;
    r.effects.fog.layerExtinction = 0.016 - 0.011 * adapt;
    for (const l of rig.torches) if (duplicate(l.position, beacons)) l.intensity = [0, 0, 0];
    groups.forEach(({ globe, pool }, i) => {
      const a = t * (1 + 0.049 * i) + i * 2.37;
      const p =
        (i < 3 ? 1 : 1.27) *
        (1 + 0.042 * Math.sin(8.2 * a) + 0.024 * Math.sin(17.1 * a) + 0.01 * Math.sin(31.2 * a));
      globe.intensity = [3.84 * p, 1.505 * p, 0.406 * p];
      pool.intensity = [5.12 * p, 2.04 * p, 0.54 * p];
    });
  };
  advance(0);
  return advance;
}
