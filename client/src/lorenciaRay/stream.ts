import { devQuery } from '../common/devSeams';
import type { Scene } from '../libs/babylon/exports';
import { checkSupport, type Light, type Vector3Tuple as V3 } from 'raysynapse';
import { woodland } from './wilds';
import { captureLive } from './motion';
import { handOverWorld } from './world';
import { start, populate, renderFrame, renderMoving } from './pipeline';
import { dusk, type InnLights } from './dusk';
import { ember, EMBER_DT, EMBER_FRAMES } from './ember';
import type { Shot } from './capture';

// Slots in the original game's light pool may be reassigned to spell effects.
// Anchor the dedicated fill and rim to the equipment, not to a pool index.
export function followLights(scene: Scene, shot: Shot, rig: InnLights) {
  const anchors = scene.lights.filter(
    (l) => l.name.startsWith('torchLight') && l.isEnabled() && l.intensity > 0
  );
  const pooled = rig.torches.map((lamp, i) => {
    const light = anchors[i];
    const start = shot.lamps[i],
      power = lamp.intensity;
    const x = lamp.position[0] - start[0],
      y = lamp.position[1] - start[1],
      z = lamp.position[2] - start[2];
    return () => {
      if (!light || light.isDisposed() || !light.isEnabled() || light.intensity <= 0) {
        lamp.intensity = [0, 0, 0];
        return;
      }
      const p = light.getAbsolutePosition();
      lamp.position = [p.x + x, p.y + y, -p.z + z];
      lamp.intensity = power;
    };
  });
  const follow = (name: string, lights: (Light | undefined)[]) => {
    const p = shot.draws.find((d) => d.surface?.character && d.surface.name === name)?.positions;
    if (!p?.length) return () => {};
    function center(a: Float32Array): V3 {
      let x = 0,
        y = 0,
        z = 0;
      for (let i = 0; i < a.length; i += 3) {
        x += a[i];
        y += a[i + 1];
        z += a[i + 2];
      }
      const n = a.length / 3;
      return [x / n, y / n, z / n];
    }
    const initial = center(p);
    const offsets = lights.flatMap((l) =>
      l ? [{ lamp: l, offset: l.position.map((v, i) => v - initial[i]) }] : []
    );
    return () => {
      const [x, y, z] = center(p);
      for (const { lamp, offset } of offsets)
        lamp.position = [x + offset[0], y + offset[1], z + offset[2]];
    };
  };
  const hero = follow('upper_03_m', [rig.front, rig.rim, rig.bounce]);
  const wings = follow('FArmor', [rig.wings]);
  return () => {
    hero();
    wings();
    for (const sync of pooled) sync();
  };
}

export async function openStream(scene: Scene, canvas: HTMLCanvasElement, signal: AbortSignal) {
  signal.throwIfAborted();
  // A software WebGPU process can take the game's WebGL context down with
  // it during shader compilation. Check before extracting any scene data.
  const support = await checkSupport();
  signal.throwIfAborted();
  if (!support.ok) throw Error(support.title);
  if (support.slow && devQuery('ray') !== 'ember') {
    throw Error('WebGPU 软件适配器可能导致图形设备丢失，已跳过自动接管');
  }
  const { shot, update } = await captureLive(scene);
  signal.throwIfAborted();
  const stage = await start(shot, canvas, signal);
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
    // The live path never displays the comparison modes, so there is no
    // reason to send fully replaced plants to this renderer even once.
    const plan = woodland(shot.draws);
    await populate(stage, shot, plan.hidden);
    signal.throwIfAborted();
    const rig = await dusk(stage, shot);
    signal.throwIfAborted();
    const lights = followLights(scene, shot, rig);
    const { updateInlay, flicker } = await ember(stage, shot, rig, plan);
    // Keep the game visible until the shaders and first visible image are ready.
    await renderFrame(stage, EMBER_FRAMES, signal, EMBER_DT);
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
      lights();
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
