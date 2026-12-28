import { Constants, SpriteManager, type Scene, type Sprite, type Observer } from '../libs/babylon/exports';
import { effectJpeg } from './effectTexture';
import { hasDataFile } from '../libs/mu/dataFolder';
import { EFFECT_RENDERING_GROUP, keepDepthForEffects } from '../effects/core';

export type Blend = 'add' | 'subtract' | 'dark';
export type Sheet = { file: string; size: number; height?: number; frames?: number };
export type Pool = {
  manager: SpriteManager;
  pixelSize: number;
  frames: number;
  free: Sprite[];
  cover: number;
};

/**
 * The sheet as coverage: black, alpha = luminance stretched to the sheet's
 * brightest texel (clud64 peaks at 0.51), so a sprite's own alpha can carry
 * a gain past the sheet's level without the product running over 1.
 */
async function coverageSheet(jpeg: Blob): Promise<{ blob: Blob; cover: number }> {
  const bitmap = await createImageBitmap(jpeg);
  const { width, height } = bitmap;
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext('2d')!;
  try {
    context.drawImage(bitmap, 0, 0);
  } finally {
    bitmap.close();
  }

  const image = context.getImageData(0, 0, width, height);
  const px = image.data;
  let peak = 1;
  for (let i = 0; i < px.length; i += 4) {
    peak = Math.max(peak, 0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2]);
  }
  for (let i = 0; i < px.length; i += 4) {
    const luma = 0.2126 * px[i] + 0.7152 * px[i + 1] + 0.0722 * px[i + 2];
    px[i] = px[i + 1] = px[i + 2] = 0;
    px[i + 3] = Math.round((luma / peak) * 255);
  }
  context.putImageData(image, 0, 0);

  const png = await canvas.convertToBlob({ type: 'image/png' });
  return { blob: png, cover: peak / 255 };
}

/** One owner for the pending request, published manager and blob URL of each sheet. */
export class EffectSheets {
  private scene: Scene | null = null;
  private observer: Observer<Scene> | null = null;
  private readonly ready = new Map<string, Pool>();
  private readonly pending = new Map<string, Promise<Pool | null>>();

  constructor(private readonly capacity: number, private readonly reset: () => void) {}

  peek(target: Scene, name: string): Pool | undefined {
    return target === this.scene ? this.ready.get(name) : undefined;
  }

  load(
    target: Scene, name: string, sheet: Sheet, blend: Blend,
    group: number = EFFECT_RENDERING_GROUP, fog = true
  ): Promise<Pool | null> | null {
    if (target.isDisposed || !hasDataFile(sheet.file)) return null;
    if (target !== this.scene) {
      if (this.scene) this.reset();
      this.scene = target;
      this.observer = target.onDisposeObservable?.addOnce(this.reset);
    }

    const existing = this.pending.get(name);
    if (existing) return existing;

    const request: Promise<Pool | null> = effectJpeg(sheet.file).then(async source => {
      if (this.pending.get(name) !== request) return null;
      const { blob, cover } = blend === 'dark' ? await coverageSheet(source) : { blob: source, cover: 1 };
      // A map change can race either the download or dark-sheet conversion.
      if (this.pending.get(name) !== request || target.isDisposed) return null;

      const url = URL.createObjectURL(blob);
      const { size, height = size, frames = 1 } = sheet;
      let manager: SpriteManager;
      try {
        manager = new SpriteManager(name, url, this.capacity, { width: size, height }, target);
      } catch (error) {
        URL.revokeObjectURL(url);
        throw error;
      }
      manager.onDisposeObservable?.addOnce(() => {
        URL.revokeObjectURL(url);
        if (this.pending.get(name) === request) {
          this.ready.delete(name);
          this.pending.delete(name);
        }
      });
      manager.blendMode = blend === 'add' ? Constants.ALPHA_ONEONE
        : blend === 'dark' ? Constants.ALPHA_COMBINE : Constants.ALPHA_SUBTRACT;
      manager.disableDepthWrite = true;
      manager.isPickable = false;
      // Alpha-keyed scenery writes depth in the transparent queue before these sprites.
      manager.renderingGroupId = group;
      manager.fogEnabled = fog;
      if (group !== 0) keepDepthForEffects(target);
      const pool: Pool = { manager, pixelSize: size, frames, free: [], cover };
      this.ready.set(name, pool);
      return pool;
    }).catch(error => {
      if (this.pending.get(name) === request) {
        this.pending.delete(name);
        console.warn('Effect sheet unavailable', sheet.file, error);
      }
      return null;
    });
    this.pending.set(name, request);
    return request;
  }

  clear(): void {
    this.pending.clear();
    this.scene?.onDisposeObservable?.remove(this.observer);
    this.observer = null;
    this.scene = null;
    for (const pool of this.ready.values()) pool.manager.dispose();
    this.ready.clear();
  }
}
