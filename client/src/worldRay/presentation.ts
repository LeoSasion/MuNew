import type { Renderer } from 'raysynapse';

// On alpha.14 a reshape can leave a clear-only frame while cascaded shadow
// pages are redrawn. Keep all submissions within one presentation and only
// advance the world and fire clocks once.
export function renderMoving(
  renderer: Pick<Renderer, 'render'> & { readonly stats: { shadows: { updates: number } | null } },
  update: (dt: number) => void,
  dt: number
) {
  update(dt);
  renderer.render(0);
  renderer.render(dt);
  // In the forest a second subset of pages can update on the second draw.
  // Bound the retry even on devices that refresh shadows on every draw.
  if (renderer.stats.shadows?.updates) renderer.render(0);
}

// A freshly compiled pipeline can produce a clear-only frame. Read the
// submitted image (the presentation texture may already have been swapped).
async function hasPixels(canvas: HTMLCanvasElement, result: string) {
  const offscreen = canvas as HTMLCanvasElement & { hasPixels?(): Promise<boolean> };
  if (offscreen.hasPixels) return offscreen.hasPixels();
  if (!result || result === 'data:,') return false;
  const img = new Image();
  img.src = result;
  await img.decode();
  const preview = document.createElement('canvas');
  preview.width = 32;
  preview.height = 18;
  const ctx = preview.getContext('2d')!;
  ctx.drawImage(img, 0, 0, 32, 18);
  return ctx.getImageData(0, 0, 32, 18).data.some((value, index) => index % 4 !== 3 && value > 2);
}

export async function renderFrame(
  stage: { renderer: Renderer; errors: readonly string[] },
  count: number,
  signal?: AbortSignal,
  step = 1 / 60
) {
  const r = stage.renderer;
  const queue = (r.device as { queue: { onSubmittedWorkDone(): Promise<void> } }).queue;
  r.resetHistory();
  for (let i = 1; i <= count + 8; i++) {
    signal?.throwIfAborted();
    r.render(step);
    const result = i >= count ? r.canvas.toDataURL('image/png') : '';
    await queue.onSubmittedWorkDone();
    signal?.throwIfAborted();
    if (stage.errors.length) throw Error(stage.errors[0]);
    if (i >= count && (await hasPixels(r.canvas, result))) return result;
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  }
  throw Error('RaySynapse 没有输出有效画面');
}
