import type { ThinEngine } from '@babylonjs/core/Engines/thinEngine';
import type { RawTexture } from '../libs/babylon/exports';

type Dirty = { x0: number; x1: number; z0: number; z1: number };

/**
 * Snow and burn masks have one byte per texel and sides divisible by four.
 * WebGL can unpack with a four-byte row stride. Include the actual neighbour
 * texels on each edge, not zero padding that would erase an earlier stroke.
 */
export function maskUpload(side: number) {
  let scratch = new Uint8Array(0);
  return (texture: RawTexture, data: Uint8Array, dirty: Dirty): boolean => {
    const target = texture.getInternalTexture();
    const engine = texture.getScene()?.getEngine() as ThinEngine | undefined;
    if (!target?.isReady || !engine) return false;

    const x = dirty.x0 - dirty.x0 % 4;
    const width = Math.ceil((dirty.x1 + 1 - x) / 4) * 4;
    const height = dirty.z1 - dirty.z0 + 1;
    const size = width * height;
    const start = dirty.z0 * side + x;
    let bytes: Uint8Array;
    if (width === side || height === 1) {
      bytes = data.subarray(start, start + size);
    } else {
      if (scratch.length < size) scratch = new Uint8Array(size);
      for (let i = 0, src = start; i < size; i += width, src += side) {
        scratch.set(data.subarray(src, src + width), i);
      }
      bytes = scratch.subarray(0, size);
    }
    engine.updateTextureData(target, bytes, x, dirty.z0, width, height);
    return true;
  };
}
