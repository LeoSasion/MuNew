import type { Surface } from './material';

const unit = (n: number) => Math.max(0, Math.min(n, 1));
const byte = (n: number) => Math.round(unit(n) * 255);

/** Materials for the little 32px inn atlases, in their original sampler order.
 * candle2 is a separate sprite. Only the solid candlestick belongs here. */
export function cellar(s: Surface) {
  const name = s.name.toLowerCase();
  const bottle = name === 'bottle',
    candle = name === 'candle',
    clay = name === 'pot';
  if (!bottle && !candle && !clay && name !== 'pot2' && name !== 'winecup') return;
  if (
    s.character ||
    s.emissive ||
    s.blended ||
    s.alpha !== 1 ||
    (!bottle && (s.cutout || s.cutoff > 0)) ||
    s.width !== 32 ||
    s.height !== 32
  )
    return;
  const scale = 8,
    width = 32 * scale,
    height = width;
  const rgba = new Uint8Array(width * height * 4);
  const normal = new Uint8Array(rgba.length),
    orm = new Uint8Array(rgba.length);
  const relief = new Float32Array(width * height);
  const src = s.pixels;
  let seed = 5939;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x,
        j = i * 4;
      // Reconstruct the original bilinear alpha coverage including the repeat.
      const u = (x + 0.5) / scale - 0.5,
        v = (y + 0.5) / scale - 0.5;
      const a = Math.floor(u),
        b = Math.floor(v),
        tx = u - a,
        ty = v - b;
      let r = 0,
        g = 0,
        blue = 0,
        alpha = 0;
      for (let k = 0; k < 4; k++) {
        const dx = k & 1,
          dy = k >> 1;
        const p = 4 * (((a + dx) & 31) + 32 * ((b + dy) & 31));
        const w = (dx ? tx : 1 - tx) * (dy ? ty : 1 - ty);
        const coverage = w * src[p + 3];
        r += src[p] * coverage;
        g += src[p + 1] * coverage;
        blue += src[p + 2] * coverage;
        alpha += coverage;
      }
      const denom = 255 * (alpha || 1);
      r /= denom;
      g /= denom;
      blue /= denom;
      const l = 0.25 * r + 0.65 * g + 0.1 * blue;
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const grain = seed / 2147483648 - 1;
      // Horizontal turning marks follow the vessels around the UV seam.
      const ring = Math.sin((2 * Math.PI * 37 * (y + 0.5)) / height);
      let rough: number,
        metal = 0,
        depth: number;
      if (bottle) {
        // Dark amber glass with a raised, uncoated paper label. Keep the
        // label's dark lettering on paper even where its luma matches glass.
        const paper = unit(Math.min(u - 5, 26 - u, v - 16, 25 - v) * 3);
        const value = 0.147 + 0.33 * l;
        r = value + paper * (0.24 + 0.42 * r) + grain * 0.014 * paper;
        g = value * 0.72 + paper * (0.24 + 0.44 * g) + grain * 0.014 * paper;
        blue = value * 0.4 + paper * (0.2 + 0.46 * blue) + grain * 0.014 * paper;
        rough = 0.194 + 0.52 * paper + 0.024 * grain;
        depth = 0.04 * l + 0.23 * paper + grain * (0.004 + 0.038 * paper);
      } else if (clay) {
        // Cobalt glaze and an iron oxide stripe on the fired jug.
        const oxide = unit((r - blue - 0.04) * 4);
        r = 0.065 + 0.6 * r;
        g = 0.055 + 0.57 * g;
        blue = 0.06 + 0.61 * blue;
        rough = 0.28 + 0.12 * oxide + 0.044 * grain + 0.025 * ring;
        depth = 0.16 * l + 0.05 * ring + 0.018 * grain;
      } else {
        // The strip and the smaller cap beside it map to the wax. Keep
        // bright brass glints elsewhere metallic.
        const wax = candle
          ? unit((v - 9) * 2) *
            Math.max(unit((7.5 - u) * 2), unit(Math.min(13 - u, v - 19, 26 - v) * 2)) *
            unit((g - 0.46) * 3)
          : 0;
        const silver = name === 'winecup';
        const shine = 0.35 + 0.64 * l + 0.023 * grain;
        r = shine * (silver ? 0.97 : 1.07) * (1 - wax) + wax * 0.73;
        g = shine * (silver ? 0.92 : 0.79) * (1 - wax) + wax * 0.655;
        blue = shine * (silver ? 0.85 : 0.46) * (1 - wax) + wax * 0.48;
        metal = (1 - wax) * (0.67 + 0.31 * unit(l * 2));
        rough = 0.48 - 0.22 * l + 0.04 * grain + 0.02 * ring + 0.24 * wax;
        depth = (0.56 * l + 0.03 * ring + 0.045 * grain) * (1 - wax) + wax * (0.4 + 0.025 * grain);
      }
      rgba[j] = byte(r);
      rgba[j + 1] = byte(g);
      rgba[j + 2] = byte(blue);
      rgba[j + 3] = Math.round(alpha);
      orm[j] = byte(bottle ? 1 : 0.84 + 0.16 * unit(2 * l));
      orm[j + 1] = byte(rough);
      orm[j + 2] = byte(metal);
      orm[j + 3] = 255;
      relief[i] = depth;
    }
  }
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const nx =
        relief[y * width + ((x + width - 1) % width)] - relief[y * width + ((x + 1) % width)];
      const ny =
        relief[((y + 1) % height) * width + x] - relief[((y + height - 1) % height) * width + x];
      const z = 1 / Math.hypot(nx, ny, 1);
      normal[i * 4] = byte(0.5 + 0.5 * nx * z);
      normal[i * 4 + 1] = byte(0.5 + 0.5 * ny * z);
      normal[i * 4 + 2] = byte(0.5 + 0.5 * z);
      normal[i * 4 + 3] = 255;
    }
  }
  return { width, height, rgba, normal, orm };
}
