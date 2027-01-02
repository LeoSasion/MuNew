import type { Vector3Tuple as V3 } from 'raysynapse';
import type { Shot } from '../lorenciaRay/capture';
import { populate, type RayStage } from '../worldRay/source';
import { image } from '../worldRay/image';
import { traceContacts } from '../worldRay/probes';
import { relief } from '../worldRay/relief';
import { terrainNormals } from '../worldRay/terrainNormals';
import { overcast } from '../worldRay/overcast';
import { lightWindows } from './windows';

export const WINTER_FRAMES = 6;
export const WINTER_DT = 1 / 24;

async function surfaces(stage: RayStage, shot: Shot) {
  for (const [i, d] of shot.draws.entries()) {
    const model = stage.models[i];
    if (!model) continue;
    const s = d.surface,
      t = d.paving,
      mat = model.material();
    if (s?.emissive) {
      mat.emissive = /ice|aurora/i.test(d.name) ? [0.06, 0.27, 0.48] : [0.94, 0.35, 0.065];
      continue;
    }
    if (!s && !t) continue;
    // World3 badge_03 is a cloth banner, despite the shared metal badge convention.
    if (s?.cutout && /stree|^badge_03$/i.test(d.name)) {
      mat.roughness = 0.84;
      continue;
    }
    const maps = t ?? relief(s!);
    const { width, height } = t ?? s!;
    if (!maps.normal || !maps.orm) continue;
    mat.metallic = 1;
    mat.roughness = /^ice/i.test(d.name) ? 0.33 : 1;
    await model.setTexture('surface', image(maps.normal, width, height), 'normal');
    await model.setTexture('surface', image(maps.orm, width, height), 'surface');
  }
}

export async function winter(stage: RayStage, shot: Shot, signal?: AbortSignal) {
  const r = stage.renderer;
  await populate(stage, {
    draws: shot.draws.map((d) =>
      d.terrain ? { ...d, normals: terrainNormals(d.positions, d.normals) } : d
    ),
  });
  signal?.throwIfAborted();
  await r.setSky(overcast(), { visible: true });
  r.lighting.direction = [-0.84, 0.58, -0.38];
  r.lighting.radiance = [1.3, 1.62, 1.95];
  r.lighting.exposure = 1.18;
  r.effects.environmentScale = 1.76;
  Object.assign(r.effects.finish, {
    filmic: true,
    contrast: 1.23,
    bloomFilter: 'local',
    bloom: 0.08,
    saturation: 0.9,
    sharpen: 0.26,
  });
  Object.assign(r.effects.fog, {
    extinction: 0.009,
    albedo: [0.63, 0.795, 0.94],
    anisotropy: 0.35,
    ambientScale: 0.93,
    layerHeight: 1.94,
    layerExtinction: 0.024,
    layerFalloff: 0.95,
    distance: 90,
  });
  Object.assign(r.effects.weather, {
    temperature: -9,
    humidity: 0.73,
    precipitation: 0.44,
    snowFraction: 1,
    wind: [1.2, -0.65],
    gustiness: 0.26,
    groundRoughness: 0.67,
  });
  Object.assign(r.effects.weatherLook, {
    detail: 0.036,
    brightness: 0.54,
    veil: 0.85,
    shutter: 0.014,
    splashes: false,
  });
  traceContacts(r.effects, 1);
  r.effects.ambientOcclusion.radius = 0.77;
  r.effects.contactShadows.strength = 0.74;
  lightWindows(stage, shot);
  await surfaces(stage, shot);
  signal?.throwIfAborted();
  const flickers: ((time: number) => void)[] = [];
  for (const [i, { position, kind }] of (shot.winterLamps ?? []).entries()) {
    const fire = kind !== 'candle';
    const power: V3 = !fire
      ? [2.4, 1.14, 0.33]
      : kind === 'camp'
        ? [19, 5.3, 0.92]
        : [12, 3.6, 0.7];
    const lamp = r.addLight({
      position,
      intensity: power,
      range: fire ? 6.3 : 4.4,
      radius: fire ? 0.48 : 0.22,
    });
    flickers.push((time) => {
      const t = time * 4.6 + i * 3.7;
      const gain = 1 + 0.042 * Math.sin(t) + 0.028 * Math.sin(t * 2.4);
      lamp.intensity = [power[0] * gain, power[1] * gain, power[2] * gain];
    });
  }
  let elapsed = 0;
  return (dt: number) => {
    elapsed += dt;
    for (const f of flickers) f(elapsed);
  };
}
