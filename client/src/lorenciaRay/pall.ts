import type { FogVolume } from 'raysynapse';

// Above the water the mist hangs below the bridge deck. The passes over
// the crown of the causeways and the graveyards are thinner.
export const banks: FogVolume[] = [
  [134, 0.66, -160, 33, 1.9, 9.6, 0.048, 1.84],
  [134, 0.82, -96, 34, 1.86, 10.1, 0.05, 1.78],
  [103, 0.83, -128, 10, 2.1, 24, 0.048, 2.02],
  [165, 0.87, -128, 10, 1.83, 24, 0.043, 1.81],
  [141, 2.11, -213, 15, 2.86, 12, 0.039, 2.3],
  [64, 1.55, -123, 13, 3.54, 19, 0.027, 2.75],
  [117, 2.48, -68, 18, 2.84, 13, 0.032, 2.02],
  [129.2, 3.6, -132.3, 3.1, 3.1, 3.1, 0.028, 2.7],
].map(([x, y, z, a, b, c, extinction, falloff]) => ({
  shape: 'box',
  center: [x, y, z],
  size: [a, b, c],
  extinction,
  falloff,
}));
