import type { Scene } from '../libs/babylon/exports';
import { capture } from './capture';
import { captureLive } from './motion';
import { viewpoints, frameView, rememberCamera, type FixedView } from './views';
import { daylight, populate, renderFrame, renderMoving, start, type RayStage } from './pipeline';
import { dusk } from './dusk';
import { ember, EMBER_FRAMES, EMBER_DT } from './ember';

type Inputs = {
  scene: Scene;
  available: () => boolean;
  pause: (enabled: boolean) => void;
};
const labels = ['现有画质', 'RaySynapse 基础', 'RaySynapse 定制', '暮火'];
const names = ['Babylon', 'RaySynapse-Basic', 'RaySynapse-Dusk', 'RaySynapse-Ember'];
const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

type Preview = {
  stage: RayStage;
  playing: boolean;
  pending: boolean;
  lastFrame: number;
  flicker: (dt: number) => void;
};

/** Offline photo mode. Keep the engine, input, inventory and map owned by MU. */
export function installComparison({ scene, available, pause }: Inputs) {
  const engine = scene.getEngine(),
    source = engine.getRenderingCanvas()!;
  const root = document.createElement('div');
  root.id = 'lorencia-comparison';
  root.setAttribute('aria-label', '勇者大陆渲染对比');
  root.innerHTML = `<style>
  #lorencia-comparison {position:fixed;inset:0;z-index:2147483646;pointer-events:none;color:#eee8dc;font:13px/1.4 system-ui,sans-serif}
  #lorencia-comparison [hidden]{display:none!important}
  #lorencia-comparison :is(img,canvas) {background:#080b0f;pointer-events:auto;object-fit:contain;width:100%;height:100%;position:absolute;inset:0}
  #lorencia-comparison .bar {position:absolute;pointer-events:auto;display:flex;left:50%;transform:translateX(-50%);top:12px;max-width:96vw;width:max-content;align-items:center;justify-content:center;gap:3px;flex-wrap:wrap;padding:5px;background:#0c1116f2;border:1px solid #756040;border-radius:5px;box-shadow:0 3px 16px #0008}
  #lorencia-comparison button{font:inherit;display:inline-flex;align-items:center;gap:6px;cursor:pointer;padding:7px 9px;border:0;border-radius:2px;color:inherit;background:none}
  #lorencia-comparison select {font:inherit;color:inherit;background:#191e23;border:1px solid #756040;padding:5px 7px;border-radius:2px}
  #lorencia-comparison select:focus-visible {outline:2px solid #ffd99b;outline-offset:1px}
  #lorencia-comparison button:disabled {opacity:.42;cursor:default}
  #lorencia-comparison button[aria-pressed=true]{color:#171510;background:#dfc28c}
  #lorencia-comparison button:enabled:hover{color:#fff4d7;background:#59442c}
  #lorencia-comparison button:focus-visible {outline:2px solid #ffd99b;outline-offset:1px}
  #lorencia-comparison kbd {font:11px system-ui;border:1px solid currentColor;opacity:.72;border-radius:2px;padding:0 3px}
  #lorencia-comparison output{padding:0 8px;color:#dfc28c;max-width:min(80vw,440px);overflow-wrap:anywhere;font-variant-numeric:tabular-nums}
  @media(max-width:720px){#lorencia-comparison .bar{top:6px;font-size:12px}#lorencia-comparison button{padding:5px 6px}#lorencia-comparison kbd{display:none}}
  </style><img alt="勇者大陆渲染画面" hidden><div class="bar"><output aria-live="polite"></output></div>`;
  document.body.append(root);
  const img = root.querySelector('img')!,
    bar = root.querySelector<HTMLElement>('.bar')!;
  const status = root.querySelector('output')!;
  // Only the saved stills are exported, including while the preview is playing.
  const files: string[] = [];
  let active = 0,
    flight: AbortController | undefined,
    recover: (() => void) | undefined,
    preview: Preview | undefined;
  function button(label: string, act: () => void, shortcut?: string) {
    const b = document.createElement('button');
    b.textContent = label;
    b.type = 'button';
    b.onclick = act;
    if (shortcut) {
      const k = document.createElement('kbd');
      k.setAttribute('aria-hidden', 'true');
      k.textContent = shortcut;
      b.prepend(k);
      b.setAttribute('aria-keyshortcuts', shortcut === 'Esc' ? 'Escape' : shortcut);
    }
    bar.append(b);
    return b;
  }
  const views = document.createElement('select');
  views.setAttribute('aria-label', '选择固定机位');
  views.add(new Option('酒馆外广场', 'street'));
  for (const [key, view] of Object.entries(viewpoints)) views.add(new Option(view.label, key));
  bar.append(views);
  const inn = button('酒馆固定机位', () => void run(views.value as FixedView));
  views.onchange = () => {
    inn.textContent = views.value === 'street' ? '酒馆固定机位' : '取固定机位';
  };
  const here = button('取当前机位', () => void run());
  const tabs = labels.map((x, i) => button(x, () => select(i), String(i + 1)));
  const play = button('预览水面与火焰', () => {
    if (!preview || active !== 3) return;
    if (preview.playing) return stopPreview();
    preview.playing = true;
    preview.lastFrame = performance.now();
    play.textContent = '返回定格';
    play.setAttribute('aria-pressed', 'true');
    if (!preview.pending) void animate(preview);
  });
  const save = button('保存定格 PNG', () => {
    const a = document.createElement('a');
    a.href = files[active];
    const view = root.dataset.view;
    const suffix = view && view !== 'street' && view !== 'current' ? '-' + view : '';
    a.download = 'Lorencia-' + names[active] + suffix + '.png';
    a.click();
  });
  const close = button('返回游戏', resume, 'Esc');

  function stopPreview() {
    if (!preview) return;
    preview.playing = false;
    preview.stage.renderer.canvas.hidden = true;
    img.hidden = false;
    play.textContent = '预览水面与火焰';
    play.setAttribute('aria-pressed', 'false');
  }

  function releasePreview() {
    if (!preview) return;
    stopPreview();
    const { renderer } = preview.stage;
    preview = undefined;
    play.hidden = true;
    renderer.canvas.remove();
    void renderer.dispose().catch((e) => console.error('Lorencia preview disposal', e));
  }

  async function animate(view: Preview) {
    // Only one outstanding GPU submission, even across rapid stop/start clicks.
    view.pending = true;
    try {
      const { renderer: r, errors } = view.stage;
      const { queue } = r.device as { queue: { onSubmittedWorkDone(): Promise<void> } };
      while (view.playing) {
        await nextFrame();
        if (!view.playing || preview !== view) break;
        const now = performance.now();
        const dt = Math.max(0, Math.min(0.05, (now - view.lastFrame) / 1000));
        view.lastFrame = now;
        r.canvas.hidden = false;
        renderMoving(r, view.flicker, dt);
        img.hidden = true;
        await queue.onSubmittedWorkDone();
        if (errors.length) throw Error(errors[0]);
      }
    } catch (e) {
      if (preview !== view) return;
      releasePreview();
      status.textContent = '动态预览已停止，定格图仍可保存';
      root.dataset.state = 'error';
      console.error('Lorencia preview', e);
    } finally {
      view.pending = false;
    }
  }

  function select(i: number) {
    if (!files[i]) return;
    stopPreview();
    active = i;
    img.src = files[i];
    img.alt = labels[i];
    img.hidden = false;
    tabs.forEach((b, j) => {
      b.disabled = !files[j];
      b.setAttribute('aria-pressed', String(i === j));
    });
    play.hidden = i !== 3 || !preview;
    save.disabled = false;
  }
  function resume() {
    releasePreview();
    flight?.abort();
    flight = undefined;
    recover?.();
    recover = undefined;
    pause(false);
    files.length = 0;
    img.hidden = true;
    img.removeAttribute('src');
    status.textContent = '勇者大陆';
    root.dataset.state = 'idle';
    delete root.dataset.view;
    delete root.dataset.capture;
    delete root.dataset.features;
    for (const b of [...tabs, play, close, save]) b.hidden = true;
    views.hidden = inn.hidden = here.hidden = false;
  }
  resume();
  async function run(fixed?: FixedView) {
    if (flight) return;
    if (!available()) {
      status.textContent = '请先进入勇者大陆并等待加载结束';
      return;
    }
    recover = rememberCamera(scene);
    root.dataset.view = fixed ?? 'current';
    flight = new AbortController();
    const { signal } = flight;
    let stage: RayStage | undefined;
    pause(true);
    views.hidden = inn.hidden = here.hidden = true;
    close.hidden = save.hidden = false;
    save.disabled = true;
    for (const b of tabs) {
      b.hidden = false;
      b.disabled = true;
      b.setAttribute('aria-pressed', 'false');
    }
    root.dataset.state = 'working';
    status.textContent = '固定机位…';
    try {
      if (fixed) frameView(scene, fixed);
      // Settle visibility and the camera projection without ticking the ECS.
      for (let i = 0; i < 4; i++) {
        await nextFrame();
        signal.throwIfAborted();
        engine.beginFrame();
        try {
          // Preserve orbit inertia and bypass gameplay zoom limits in photo mode.
          scene.render(false);
          if (i === 3) files[0] = source.toDataURL('image/png');
        } finally {
          engine.endFrame();
        }
      }
      select(0);
      status.textContent = '读取当前帧材质…';
      // Include all resident occluders at close range, even outside the camera.
      const shot =
        fixed && fixed !== 'street' ? (await captureLive(scene)).shot : await capture(scene);
      signal.throwIfAborted();
      root.dataset.capture = JSON.stringify({
        view: root.dataset.view,
        position: shot.position,
        near: shot.near,
        direction: shot.direction,
        fov: shot.fov,
        width: shot.width,
        height: shot.height,
        draws: shot.draws.length,
        omitted: shot.omitted,
      });
      status.textContent = '准备 WebGPU 着色器…';
      const canvas = document.createElement('canvas');
      stage = await start(shot, canvas, signal);
      signal.throwIfAborted();
      daylight(stage.renderer);
      await populate(stage, shot);
      signal.throwIfAborted();
      status.textContent = '基础渲染中…';
      const basic = await renderFrame(stage, 3, signal);
      signal.throwIfAborted();
      files[1] = basic;
      select(1);
      status.textContent = '定制渲染中…';
      const rig = await dusk(stage, shot);
      signal.throwIfAborted();
      const finished = await renderFrame(stage, 6, signal);
      signal.throwIfAborted();
      files[2] = finished;
      select(2);
      status.textContent = '暮火渲染中…';
      const { flicker } = await ember(stage, shot, rig);
      signal.throwIfAborted();
      const frame = await renderFrame(stage, EMBER_FRAMES, signal, EMBER_DT);
      signal.throwIfAborted();
      const { fires, programs, lights } = stage.renderer.stats;
      root.dataset.features = JSON.stringify({ fires, programs, lights });
      files[3] = frame;
      canvas.hidden = true;
      canvas.setAttribute('aria-label', '暮火动态预览');
      img.before(canvas);
      preview = { stage, flicker, playing: false, pending: false, lastFrame: 0 };
      select(3);
      const label = fixed && fixed !== 'street' ? viewpoints[fixed].label + ' · ' : '';
      status.textContent = label + shot.width + ' × ' + shot.height;
      root.dataset.state = 'ready';
      // The preview owns this renderer until resume, scene disposal or a device error.
      stage = undefined;
    } catch (e) {
      if (signal.aborted) return;
      releasePreview();
      root.dataset.state = 'error';
      status.textContent = e instanceof Error ? e.message : String(e);
      console.error('Lorencia comparison', e);
    } finally {
      await stage?.renderer.dispose();
    }
  }
  const key = (e: KeyboardEvent) => {
    if (!flight) return;
    if (e.key === 'Escape') resume();
    else if (['1', '2', '3', '4'].includes(e.key)) select(+e.key - 1);
    else if (e.key === 'Tab' || e.key === 'Enter' || e.key === ' ') return;
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  window.addEventListener('keydown', key, true);
  scene.onDisposeObservable.addOnce(() => {
    window.removeEventListener('keydown', key, true);
    resume();
    root.remove();
  });
}
