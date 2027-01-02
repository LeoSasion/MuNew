// Noise on a horizontal cloud deck. Projecting the viewing direction onto
// the deck compresses distant clouds and keeps both poles and the seam closed.
const grid = new Float32Array(256 * 256);
let seed = 5309;
for (let i = 0; i < grid.length; i++) {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  grid[i] = seed / 2147483648 - 1;
}

function smooth(t: number) {
  t = Math.min(1, Math.max(0, t));
  return t * t * (3 - 2 * t);
}

function noise(x: number, z: number) {
  const i = Math.floor(x),
    j = Math.floor(z);
  const u = smooth(x - i),
    v = smooth(z - j);
  const a = i & 255,
    b = (i + 1) & 255,
    c = (j & 255) * 256,
    d = ((j + 1) & 255) * 256;
  return (
    (grid[c + a] * (1 - u) + grid[c + b] * u) * (1 - v) +
    (grid[d + a] * (1 - u) + grid[d + b] * u) * v
  );
}

function bank(x: number, z: number) {
  let sum = 0,
    amp = 0.54;
  for (let k = 0; k < 7; k++) {
    sum += amp * noise(x, z);
    const next = 1.63 * x + 1.24 * z + 19;
    z = 1.63 * z - 1.24 * x + 31;
    x = next;
    amp *= 0.59;
  }
  return sum;
}

/** Linear RGB for the same visible sky, reflections and ambient lighting. */
export function overcast() {
  const width = 2048,
    height = 1024,
    data = new Float32Array(width * height * 3);
  const dx = new Float64Array(width),
    dz = new Float64Array(width);
  for (let x = 0; x < width; x++) {
    const angle = 2 * Math.PI * (x / (width - 1) - 0.5);
    dx[x] = Math.sin(angle);
    dz[x] = -Math.cos(angle);
  }
  const cover = new Float32Array(width * 6);
  for (let y = 0; y < height; y++) {
    const angle = (y * Math.PI) / (height - 1),
      up = Math.cos(angle),
      flat = Math.sin(angle);
    const radius = (1.32 * flat) / (0.22 + Math.max(0, up));
    const sky = smooth(up * 8),
      haze = Math.exp(-Math.abs(up) * 5.2);
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 3;
      let r = 0.012 + 0.041 * haze,
        g = 0.022 + 0.067 * haze,
        b = 0.036 + 0.097 * haze;
      if (up > 0) {
        const u = dx[x] * radius + 12,
          v = dz[x] * radius - 5;
        const w = noise(u * 1.32, v * 1.32),
          p = noise(v * 3, u * 3);
        const density = bank(u * 2.7 + 0.63 * w, v * 2.7 + 0.48 * p);
        const thickness = 0.72 * smooth((density + 0.3) * 2.1) + 0.28 * smooth(density + 0.55);
        // Compare a slightly higher ray for the silver edge on the lit side.
        const j = (y % 6) * width + x;
        const rim = Math.max(0, thickness - cover[j]) * smooth(up * 5) * smooth(flat * 5);
        cover[j] = thickness;
        const light = Math.max(0, flat * (-0.56 * dx[x] - 0.69 * dz[x]) + 0.45 * up);
        const moon = light ** 8;
        const high = bank(u * 3.6 + 4, v * 3.6 + w);
        const back = Math.max(0.12, 1.03 + 0.32 * w + 0.18 * p + 0.53 * high);
        const gap = (1 - thickness) * back;
        const silver =
          (0.088 + 0.1 * moon) * rim + 0.017 * Math.max(0, 0.7 + high - 0.48 * density);
        const veil = (0.88 + 0.4 * haze) * (1 + 0.9 * moon);
        r += sky * (veil * (0.006 + 0.044 * gap) + silver - r);
        g += sky * (veil * (0.013 + 0.075 * gap) + silver * 1.12 - g);
        b += sky * (veil * (0.037 + 0.121 * gap) + silver * 1.22 - b);
      }
      // Pale skylight on wet streets. Preserve the storm front, with a
      // lighter opening above the distant mist and cooler light overhead.
      const clearing = haze ** 5 * 0.076 * (0.76 - 0.24 * flat * dz[x]);
      r = r * 1.17 + clearing;
      g = g * 1.07 + clearing;
      b = b * 0.87 + clearing * 0.93;
      data[i] = r;
      data[i + 1] = g;
      data[i + 2] = b;
    }
  }
  return { width, height, data };
}
