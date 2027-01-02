import type { Scene } from '../libs/babylon/exports';
import { devQuery } from '../common/devSeams';
import { checkSupport } from 'raysynapse';
import { captureLive } from '../lorenciaRay/motion';
import { handOverWorld } from '../lorenciaRay/world';
import { start, renderFrame, renderMoving } from '../lorenciaRay/pipeline';
import type { RayMap } from './maps';

// Share one handover and disposal protocol across maps. Only the selected
// map's lighting and dressing are loaded, after checking hardware support.
export async function openStream(
  scene: Scene,
  canvas: HTMLCanvasElement,
  signal: AbortSignal,
  map: RayMap
) {
  signal.throwIfAborted();
  // A software WebGPU process can take the game's WebGL context down with
  // it during shader compilation. Check before extracting any scene data.
  const support = await checkSupport();
  signal.throwIfAborted();
  if (!support.ok) throw Error(support.title);
  if (support.slow && devQuery('ray') !== 'ember') {
    throw Error('WebGPU 软件适配器可能导致图形设备丢失，已跳过自动接管');
  }
  const { shot, update } = await captureLive(scene, map);
  signal.throwIfAborted();
  const stage = await start(shot, canvas, signal, map === 2);
  const r = stage.renderer,
    engine = scene.getEngine();
  let disposed = false;
  let world: ReturnType<typeof handOverWorld> | undefined;
  const dispose = async () => {
    if (!disposed) {
      disposed = true;
      world?.restore();
      await r.dispose();
    }
  };
  try {
    signal.throwIfAborted();
    let lights: (() => void) | undefined;
    let updateInlay: ((index: number) => void) | undefined;
    let flicker: (dt: number) => void;
    if (map === 2) {
      const { winter, WINTER_DT, WINTER_FRAMES } = await import('../deviasRay/winter');
      signal.throwIfAborted();
      flicker = await winter(stage, shot, signal);
      await renderFrame(stage, WINTER_FRAMES, signal, WINTER_DT);
    } else {
      const { lorencia } = await import('../lorenciaRay/stream');
      signal.throwIfAborted();
      ({ lights, updateInlay, flicker } = await lorencia(stage, shot, scene, signal));
    }
    signal.throwIfAborted();
    let width = shot.width,
      height = shot.height;
    const tick = (dtSeconds: number) => {
      if (disposed || signal.aborted) return false;
      world?.check();
      if (stage.errors.length) throw Error(stage.errors[0]);
      if (!update(stage, updateInlay)) return false;
      const w = engine.getRenderWidth(),
        h = engine.getRenderHeight();
      if (w > 0 && h > 0 && (w !== width || h !== height)) {
        r.resize(w, h);
        width = w;
        height = h;
        r.resetHistory();
      }
      const dt = Math.min(0.05, Math.max(0, dtSeconds));
      lights?.();
      renderMoving(r, flicker, dt);
      world ??= handOverWorld(scene);
      return true;
    };
    return { tick, dispose };
  } catch (err) {
    await dispose();
    throw err;
  }
}
