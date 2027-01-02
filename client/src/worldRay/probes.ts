import type { Renderer, RendererOptions } from 'raysynapse';

// Reserve this at creation. The SDK can select a smaller tier if the
// adapter cannot bind the full buffer. Inspect stats.indirectLight after drawing.
export const probeGrid = {
  diffuseGrid: true,
  diffuseDraws: 2048,
  // Use the coarse texture colour for bounce instead of a white base factor.
  diffuseTextureMips: true,
} as const satisfies NonNullable<RendererOptions['pipeline']>;

// On WebGPU the probe field and these short visibility rays run in compute.
// The traced AO pass depends on live probes. Its screen-space fallback uses
// the radius already set by the map.
export function traceContacts(effects: Renderer['effects'], strength: number) {
  effects.diffuseLight = 'probes';
  effects.indirect = 1;
  effects.probeTracing = 'software';
  effects.lightPoints = 'everyPixel';
  effects.ambientOcclusion.enabled = true;
  effects.ambientOcclusion.quality = 'traced';
  effects.ambientOcclusion.strength = strength;
}
