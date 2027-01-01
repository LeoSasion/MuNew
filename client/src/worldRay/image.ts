import type { Model } from 'raysynapse';

export function image(bytes: Uint8Array, width: number, height: number) {
  return new ImageData(new Uint8ClampedArray(bytes), width, height);
}

export type PbrMaps = {
  width: number;
  height: number;
  rgba: Uint8Array;
  normal: Uint8Array;
  orm: Uint8Array;
};

// The base colour is sRGB. Surface packs occlusion, roughness and metalness.
export async function bindPbr(model: Model, { rgba, width, height, normal, orm }: PbrMaps) {
  await model.setTexture('surface', image(rgba, width, height));
  await model.setTexture('surface', image(normal, width, height), 'normal');
  await model.setTexture('surface', image(orm, width, height), 'surface');
}
