import {
  checkSupport,
  createRenderer,
  type Renderer,
  type RendererOptions,
  type Vector3Tuple as V3,
} from 'raysynapse';
import type { RayStage } from '../worldRay/source';
import { probeGrid } from '../worldRay/probes';
import type { Shot } from './capture';

export type Draw = Shot['draws'][number];
export async function start(
  shot: Shot,
  canvas: HTMLCanvasElement,
  signal?: AbortSignal,
  winter = false
) {
  const support = await checkSupport();
  if (!support.ok) throw Error(support.title + ' ' + support.steps.join(' '));
  canvas.width = shot.width;
  canvas.height = shot.height;
  const errors: string[] = [];
  // Keep both passes on the same fixed tier, even on a software adapter.
  // Reserve optional programs before taking either picture.
  // Software Vulkan can exhaust the host while compiling the full lobe
  // programs, even after renderer.ready. Keep the same high scene on it.
  const lobes = !support.slow;
  const options: RendererOptions = {
    canvas,
    quality: 'high',
    budget: { textureBytes: 1073741824 },
    resize: 'manual',
    signal,
    pipeline: {
      ...probeGrid,
      weather: winter,
      // Reserve room beyond the six sun pages. Local shadow support is device dependent.
      shadowPages: 12,
      volumes: 13,
      volumeCells: 196608,
      bloomPyramid: true,
      fogSlices: 96,
      ambientOcclusion: true,
      contactShadows: true,
      lobes,
    },
    effects: {
      exposure: { mode: 'manual' },
      ambientOcclusion: { enabled: true, quality: 'high' },
      contactShadows: { enabled: true },
      fog: { extinction: 0.004, distance: 75 },
    },
    onError: (e) => {
      errors.push(e.message);
      console.error('[RaySynapse]', e.message);
    },
  };
  const renderer = await createRenderer(options);
  try {
    const camera = renderer.camera;
    camera.position = shot.position;
    camera.direction = shot.direction;
    camera.up = shot.up;
    camera.fov = shot.fov;
    camera.near = shot.near;
    camera.far = shot.far;
    renderer.setSunShadows({ distance: 44, reach: 110, cascades: 4 });
    await renderer.ready;
    return { renderer, models: [] as RayStage['models'], errors, lobes };
  } catch (e) {
    await renderer.dispose();
    throw e;
  }
}

export { image } from '../worldRay/image';
export { populate, type RayStage } from '../worldRay/source';
export { renderMoving, renderFrame } from '../worldRay/presentation';

// The browser API reports the active GI technique, but for AO it exposes
// the requested quality only. Keep both in captures without conflating them.
export function captureFeatures({ stats, effects }: Renderer) {
  const { fires, programs, lights, indirectLight, lightPoints, contactShadows, reflections } =
    stats;
  return {
    fires,
    programs,
    lights,
    indirectLight,
    lightPoints,
    contactShadows,
    reflections,
    requestedOcclusion: effects.ambientOcclusion.enabled ? effects.ambientOcclusion.quality : 'off',
  };
}

export function daylight(r: Renderer) {
  r.lighting.exposure = 1.35;
  r.effects.ambientOcclusion.enabled = false;
  r.effects.fog.extinction = 0;
  r.effects.contactShadows.enabled = false;
}
