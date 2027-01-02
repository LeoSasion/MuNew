import type { RayMap } from './maps';
import type { Scene } from '../libs/babylon/exports';
import type { openStream } from './stream';

type Stream = Pick<Awaited<ReturnType<typeof openStream>>, 'tick' | 'dispose'>;
type State = 'waiting' | 'loading' | 'active' | 'failed' | 'cancelled';

// Serialize map changes with asynchronous scene capture and GPU teardown. The
// original scene keeps drawing during a rebuild and until the first valid frame.
export function createLiveLoop(
  open: (signal: AbortSignal, map: RayMap) => Promise<Stream>,
  show: (state: State) => void
) {
  let state: State = 'waiting';
  let request: AbortController | undefined;
  let stream: Stream | undefined;
  let busy = false;
  let stable = 0;
  let stale = 0;
  let last: RayMap | undefined;

  function transition(next: State) {
    if (state === next) return;
    state = next;
    show(next);
  }

  async function release(previous: Stream) {
    try {
      await previous.dispose();
    } catch (error) {
      console.warn('RaySynapse renderer disposal failed', error);
    }
  }

  function stop(next: State) {
    transition(next);
    stable = 0;
    request?.abort();
    request = undefined;
    if (stream) {
      busy = true;
      const previous = stream;
      stream = undefined;
      void release(previous).finally(() => {
        busy = false;
      });
    }
  }

  function fail(error: unknown) {
    stop('failed');
    console.warn('RaySynapse unavailable. Keeping the game canvas.', error);
  }

  async function start(map: RayMap) {
    busy = true;
    transition('loading');
    const controller = (request = new AbortController());
    try {
      const fresh = await open(controller.signal, map);
      if (controller.signal.aborted) await release(fresh);
      else stream = fresh;
    } catch (error) {
      if (!controller.signal.aborted) fail(error);
    } finally {
      busy = false;
    }
  }

  return {
    cancel: () => stop('cancelled'),
    frame(map: RayMap | undefined, dt: number) {
      if (state === 'cancelled') return;
      if (state === 'failed' && (map == null || map === last)) return;
      if (last !== map) {
        stale = 0;
        stop('waiting');
        last = map;
      }
      if (map == null) return;
      // Give active meshes, equipment and camera four completed game frames.
      if (busy || ++stable < 4) return;
      if (!stream) {
        void start(map);
        return;
      }
      try {
        if (!stream.tick(dt)) {
          // Do not endlessly allocate renderers on unsupported scene layouts.
          if (++stale >= 3) throw Error('Repeatedly stale world capture');
          stop('waiting');
          return;
        }
        stale = 0;
        transition('active');
      } catch (error) {
        fail(error);
      }
    },
  };
}

export function installLive(scene: Scene) {
  const source = scene.getEngine().getRenderingCanvas()!;
  const canvas = document.createElement('canvas');
  canvas.setAttribute('aria-hidden', 'true');
  canvas.style.cssText =
    'position:absolute;inset:0;width:100%;height:100%;pointer-events:none;visibility:hidden';
  source.dataset.ray = 'waiting';
  const notice = document.createElement('button');
  notice.type = 'button';
  notice.style.cssText =
    'position:fixed;top:12px;left:50%;transform:translateX(-50%);z-index:1000;background:#161817ed;color:#f3debb;border:1px solid #796244;padding:6px 12px;border-radius:4px;cursor:pointer;font:13px/1.4 system-ui,sans-serif';
  let timer: ReturnType<typeof setTimeout> | undefined;
  const loop = createLiveLoop(
    async (signal, map) => {
      const { openStream } = await import('./stream');
      signal.throwIfAborted();
      canvas.id = map === 2 ? 'devias-live' : 'lorencia-live';
      return openStream(scene, canvas, signal, map);
    },
    (state) => {
      source.dataset.ray = state;
      canvas.style.visibility = state === 'active' ? 'visible' : 'hidden';
      clearTimeout(timer);
      notice.remove();
      if (state !== 'loading' && state !== 'active') canvas.remove();
      if (state === 'loading') {
        // Between the game's input/picking canvas and its React HUD.
        source.after(canvas);
        notice.textContent = '正在准备 RaySynapse · 取消';
        notice.onclick = loop.cancel;
        document.body.append(notice);
      } else if (state === 'failed') {
        notice.textContent = 'RaySynapse 暂不可用，已恢复原画面 · 关闭';
        notice.onclick = () => notice.remove();
        document.body.append(notice);
        timer = setTimeout(() => notice.remove(), 6000);
      }
    }
  );
  scene.onDisposeObservable.addOnce(loop.cancel);
  return loop;
}
