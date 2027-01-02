import type { Vector3Tuple as V3 } from 'raysynapse';
import type { Shot } from './capture';
import type { Surface } from './material';
import { image, type RayStage } from './pipeline';

const clamp = (x: number) => Math.max(0, Math.min(1, x));

// Generate temporary tangent-space relief from the original diffuse image.
// These are estimates for the frozen view; no source PBR maps are overwritten.
export function relief(s: Surface) {
  const { name, width: w, height: h, pixels: src } = s;
  const stone = /ston|wall|tile_house|tile_0|statue/i.test(name);
  const leather = /boot|glove|pant|lower|upper|armor|helm/i.test(name);
  const iron = /steel|metal|armor|helm|sword|badge|shield/i.test(name);
  const timber = /wood|desk|drum|bridge|cart|barrel|chair|horse_drawn/i.test(name);
  const depth = stone ? 3.5 : timber ? 2.5 : leather ? 1.45 : 1;
  const rough = iron ? 0.41 : leather ? 0.56 : stone ? 0.69 : timber ? 0.72 : 0.82;
  const norm = new Uint8Array(w * h * 4),
    orm = new Uint8Array(w * h * 4);
  const luma = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const j = 4 * i;
    luma[i] = (src[j] * 0.25 + src[j + 1] * 0.64 + src[j + 2] * 0.11) / 255;
  }
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x,
        j = i * 4;
      const left = luma[x ? i - 1 : i + w - 1],
        right = luma[x === w - 1 ? i - w + 1 : i + 1];
      const top = luma[y ? i - w : i + (h - 1) * w],
        bottom = luma[y === h - 1 ? x : i + w];
      const nx = depth * (left - right),
        ny = depth * (bottom - top);
      const gain = 127.5 / Math.hypot(1, nx, ny);
      norm[j] = Math.round(127.5 + nx * gain);
      norm[j + 1] = Math.round(127.5 + ny * gain);
      norm[j + 2] = Math.round(127.5 + gain);
      norm[j + 3] = 255;
      const cavity = clamp((left + right + top + bottom) * 0.45 - 1.8 * luma[i]);
      orm[j] = Math.round(255 * (1 - 0.5 * cavity));
      orm[j + 1] = Math.round(255 * clamp(rough + (0.35 - luma[i]) * 0.22 + 0.15 * cavity));
      orm[j + 2] = iron ? 182 : leather ? 33 : 0;
      orm[j + 3] = 255;
    }
  return { normal: norm, orm };
}

export async function dusk(stage: RayStage, shot: Shot) {
  const { renderer: r, models } = stage;
  // Blue-hour fill separates roof edges from the stonework. The moon is
  // angled across the cobbles, away from the player-facing side of the inn.
  await r.setSky(
    { top: [0.12, 0.24, 0.55], horizon: [0.57, 0.66, 0.93], ground: [0.12, 0.13, 0.19] },
    { visible: false }
  );
  r.lighting.clear = [0.075, 0.13, 0.24, 1];
  r.lighting.direction = [-0.71, 0.63, -0.91];
  r.lighting.radiance = [0.78, 1.1, 1.44];
  r.lighting.exposure = 1.15;
  r.effects.environmentScale = 0.42;
  Object.assign(r.effects.ambientOcclusion, {
    enabled: true,
    radius: 0.76,
    strength: 1,
    quality: 'high',
  });
  Object.assign(r.effects.contactShadows, { enabled: true, strength: 0.68, thickness: 0.003 });
  Object.assign(r.effects.fog, {
    extinction: 0.0055,
    albedo: [0.42, 0.64, 0.82],
    layerHeight: 2.12,
    layerExtinction: 0.0105,
    layerFalloff: 1.45,
    anisotropy: 0.34,
    distance: 80,
  });
  Object.assign(r.effects.finish, {
    filmic: true,
    bloom: 0.14,
    contrast: 1.32,
    saturation: 0.98,
    sharpen: 0.36,
  });
  const lamp = (position: V3, intensity: V3, range: number, radius: number) =>
    r.addLight({ position, intensity, range, radius });
  // Point-light anchors are sampled from the original world in the same frame.
  const torches = shot.lamps.map((p) => {
    const hero = Math.abs(p[0] - 135.5) < 0.4 && Math.abs(p[2] + 131.5) < 0.4;
    if (hero) return lamp([p[0] + 0.8, p[1] + 1, p[2] + 1.25], [3.3, 3, 2.4], 4, 0.48);
    if (p[1] > 3) return lamp(p, [25, 9, 2.3], 7, 0.32);
    return lamp(p, [2.2, 2.8, 4.5], 4.7, 0.64);
  });
  // Interior spill at the bar entrance, in converted world coordinates.
  const door = lamp([128.6, 3.0, -132.1], [28, 10.6, 2.4], 6.8, 0.5);
  // Reserve the two rim lights for the actors at the inn. Use their torch
  // anchors so a different camera does not leave a halo in an empty square.
  const nearby = (x: number) =>
    shot.lamps.find((p) => Math.abs(p[0] - x) < 0.4 && Math.abs(p[2] + 131.5) < 0.4);
  const fighter = nearby(135.5),
    fairy = nearby(133.5);
  const rim =
    fighter &&
    lamp([fighter[0] + 0.54, fighter[1] + 0.89, fighter[2] - 0.82], [12.8, 3.16, 0.42], 3.8, 0.46);
  const wings =
    fairy && lamp([fairy[0] - 0.25, fairy[1] + 0.83, fairy[2] + 1], [0.52, 2.4, 3.9], 3.4, 0.6);
  // Paired gate torches, a light on the bridge, and the cask by the inn.
  const left = lamp([131.7, 3.52, -148.52], [21, 5.5, 1.1], 7.2, 0.32);
  const right = lamp([136.4, 3.55, -148.54], [17.4, 4.8, 0.9], 7.2, 0.32);
  const bridge = lamp([132.2, 3.24, -153.4], [77, 18.6, 1.85], 10, 0.55);
  const barrel = lamp([131.06, 2.8, -136.17], [8.3, 2.75, 0.54], 5.6, 0.48);
  const front = fighter && lamp([134.43, 3.52, -130.3], [4.9, 2.2, 0.88], 3.4, 0.4);
  const bounce = lamp([136.98, 3.85, -134.15], [3.3, 5, 7], 5.8, 0.63);
  for (let i = 0; i < shot.draws.length; i++) {
    const { paving: t, surface: s } = shot.draws[i],
      m = models[i];
    if (!m) continue;
    const mat = m.material();
    const tex = t ?? s;
    if (!tex) continue;
    const { width, height } = tex;
    if (t) {
      m.reshape(shot.draws[i].positions, { uvs: t.uvs, normals: shot.draws[i].normals });
      await m.setTexture('surface', image(t.rgba, width, height));
    }
    if (s?.emissive) {
      mat.unlit = true;
      mat.emissive = /wing/i.test(s.name)
        ? [0.025, 0.39, 0.53]
        : /FShoots/i.test(s.name)
          ? [0.08, 0.27, 0.48]
          : [0.92, 0.4, 0.09];
      continue;
    }
    if (s && /light_02|fire_light|candle|brightness/i.test(s.name)) {
      mat.emissive = [1.8, 0.73, 0.19];
      continue;
    }
    if (s && /wing|tree|grass|bird/i.test(s.name)) {
      mat.doubleSided = !shot.draws[i].foliage;
      mat.roughness = 0.82;
      continue;
    }
    const maps = t ?? relief(s!);
    if (!maps.normal || !maps.orm) continue;
    const plate =
      s?.character && /^(upper_03_m|lower_03b?_m|head_03|gloves_03|boots_03|af)$/i.test(s.name);
    if (plate) mat.emissive = [0.05, 0.008, 0.0016];
    mat.metallic = plate ? 0.82 : 1;
    mat.roughness = plate ? 0.64 : 1;
    await m.setTexture('surface', image(maps.normal, width, height), 'normal');
    await m.setTexture('surface', image(maps.orm, width, height), 'surface');
  }
  return { torches, door, rim, wings, left, right, bridge, barrel, front, bounce };
}

export type InnLights = Awaited<ReturnType<typeof dusk>>;
