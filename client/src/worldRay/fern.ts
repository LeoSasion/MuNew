import { clamp, hash, slope } from './material';

// A pinnate fern in one 256 px chart. U runs across the paired leaflets,
// V follows the curved stem. Store green in the transparent gutter too:
// small leaves otherwise inherit a grey or black rim from their mip.
export function fernFrond() {
  const n = 256;
  const rgba = new Uint8Array(n * n * 4);
  const normal = new Uint8Array(rgba.length);
  for (let i = 0; i < rgba.length; i += 4) {
    rgba.set([66, 112, 76, 0], i);
    normal.set([128, 128, 255, 255], i);
  }

  // Keep the older pinnae long but let the lowest ones retreat from
  // the root. Alternate the two rows, with a shorter, raised terminal leaf.
  for (let pair = 0; pair < 15; pair++) {
    const v = pair / 14;
    for (const side of [-1, 1]) {
      const seed = 79 + pair * 3 + side;
      const base = 22 + 13.7 * pair + 3 * side + 3 * hash(seed, 1);
      const length =
        (102 + 17 * hash(seed, 2)) * (1 - 0.77 * v * v) * (1 - 0.28 * Math.max(0, 1 - 4 * v));
      const reach = 18 + 8 * hash(seed, 3) + 5 * v;
      const bow = 2.3 + 2.1 * hash(seed, 4);
      const half = (5.25 + hash(seed, 5) * 1.65) * (1 - 0.27 * v);
      const young = 0.65 * v + 0.35 * hash(seed, 7);
      const tone = 0.79 + 0.24 * hash(seed, 8);
      for (let x = 0; x <= length; x++) {
        const u = x / length;
        const center = base + u * reach - bow * 4 * u * (1 - u);
        const serration = 0.96 + 0.08 * Math.sin(0.85 * x + seed);
        const width = (0.54 + half * (1 - u) ** 0.64 * (0.74 + Math.sin(Math.PI * u))) * serration;
        const tilt = (reach - 4 * bow * (1 - 2 * u)) / length;
        for (let y = Math.ceil(center - width); y <= center + width; y++) {
          const k = (y * n + (side < 0 ? 127 - x : 128 + x)) * 4;
          const d = (y - center) / width;
          const rib = Math.exp(-Math.abs(d) * 8);
          const grooves = Math.sin(0.91 * x - Math.abs(d) * 3.7 + seed);
          const light =
            tone *
            (0.88 +
              0.13 * u +
              0.1 * d +
              0.15 * rib +
              0.046 * grooves +
              0.085 * hash(x, y) -
              0.09 * d * d);
          rgba[k] = (60 + 26 * young) * light;
          rgba[k + 1] = (111 + 27 * young) * light;
          rgba[k + 2] = (79 - 6 * young) * light;
          rgba[k + 3] = 255;
          const fold = 0.34 * d + 0.14 * Math.sign(d) * rib;
          slope(normal, k, side * (0.05 * grooves - fold * tilt), -fold);
        }
      }
    }
  }

  for (let y = 0; y < 254; y++) {
    const t = y / 254;
    const tip = clamp((y - 212) / 42);
    const width = 3.4 - t * 2.25 + 6.1 * Math.sin(Math.PI * tip) * (1 - 0.45 * tip);
    for (let x = Math.ceil(127.5 - width); x <= 127.5 + width; x++) {
      const d = (x - 127.5) / width;
      const k = (y * n + x) * 4;
      const shade = 0.72 + 0.2 * t + 0.14 * (1 - Math.abs(d));
      rgba.set([(103 - tip * 27) * shade, (119 + 25 * t) * shade, 68 * shade, 255], k);
      slope(normal, k, 0.36 * d, 0);
    }
  }
  return { n, rgba, normal };
}
