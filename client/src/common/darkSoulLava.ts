// Coordinates are in the original top-down S6 UV charts. Each triple is a
// point and the radius of the molten ribbon there. Taper to zero at the tips.
// The front and back of the cuirass occupy separate islands. Each is mirrored
// by the model itself, as are the leg and arm pieces.
type Chart = {
  width: number;
  height: number;
  veins: number[][];
};

const charts: Record<string, Chart> = {
  upper_15m: {
    width: 128, height: 128,
    veins: [
      // Split chest crest and its descending fault.
      [65.5, 37, 0, 66, 43, 2.8, 65.5, 47, 4.7, 66, 52, 2.1, 65.5, 59, 0],
      [65.7, 47, 3.5, 71, 43, 2.65, 74, 39, 1.65, 79, 35, 0],
      [71, 44, 1.35, 74, 46, .75, 77, 44, 0],
      [74, 39, .95, 72, 37, .6, 74, 34, 0],
      // Shoulder vents sit inside the gold border, clear of the arm island.
      [114, 16, 0, 105, 23, 1.9, 102, 29, 4.3, 97, 33, 4.5, 90, 34, 0],
      [102, 28, 2.5, 100, 37, 2.1, 106, 46, 0],
      [106, 22, 1.2, 101, 24, .85, 96, 23, 0],
      [101, 28, 2, 98, 27, 1.75, 94, 29, 0],
      [13, 15, 0, 22, 22, 2.1, 26, 31, 5.5, 32, 35, 5, 40, 34, 0],
      [26, 30, 3.25, 25, 40, 2.4, 18, 49, 0],
      [27, 28, 3, 32, 26, 2.55, 38, 26, 0],
      [31, 36, 2.6, 35, 42, 1.2, 40, 43, 0],
      // Small waist and back echoes.
      [66, 70, 1.7, 72, 67, 1.1, 82, 66, 0],
      [65.6, 74, 0, 66, 70, 1.5, 69, 68, 0],
      [59, 78, 0, 56, 73, 1.35, 43, 68, 0],
      [50, 107, 0, 56, 112, .95, 59, 118, 0],
    ],
  },
  head_15m: {
    width: 64, height: 64,
    veins: [
      [1, 47, 0, 3.2, 51, 1.15, 4, 55, 1.35, 5, 59, 0],
      [15, 32, 0, 22, 25, 1.05, 29, 20, .65, 38, 11, 0],
      [22, 25, .8, 26, 26, .6, 30, 24, 0],
    ],
  },
  gloves_15m: {
    width: 64, height: 64,
    veins: [
      [47, 23, 0, 47, 36, 1.4, 48.5, 43, 1.1, 46.5, 50, 1.95, 46, 59, 0],
      [47, 51, 1.2, 52, 46, 1, 57, 43, 0],
      [28, 21, 0, 32, 24, 1, 36, 25, .75, 39, 24, 0],
      [29, 28, 0, 33, 31, .85, 36, 31, 0],
    ],
  },
  boots_15m: {
    width: 64, height: 128,
    veins: [
      [18, 16, 0, 20, 28, 1.4, 23, 34, 2.35, 22, 41, 1.25, 26, 51, 0],
      [23, 35, 1.1, 28, 32, .8, 32, 26, 0],
      [23, 56, 0, 30, 62, 1.65, 35, 66, 1.45, 41, 60, 0],
      [25, 67, 0, 32, 73, 1.4, 36, 76, 1.15, 43, 69, 0],
      [28, 78, 0, 35, 85, 1.15, 41, 79, 0],
    ],
  },
  lower_15m: {
    width: 128, height: 128,
    veins: [
      [33, 91, 0, 30, 99, 1.65, 32.8, 106, 2.7, 33, 114, 0],
      [33, 106, 1.4, 26, 102, 1.15, 23, 96, 0],
      [9, 8, 0, 12, 17, 1.25, 20, 23, 1.05, 29, 26, 0],
      [8, 28, 0, 11, 34, 1.25, 21, 38, 0],
    ],
  },
  lower2_15m: {
    width: 64, height: 64,
    veins: [
      [32, 14, 0, 32, 22, 1.15, 33, 27, .75, 32, 32, 1.5, 32, 36, 0],
      [15, 17, 0, 21, 24, 1.25, 24, 30, .85, 32, 33, 1.45, 40, 30, .85, 43, 24, 1.25, 49, 17, 0],
      [24, 29, .6, 19, 28, .5, 16, 30, 0],
      [40, 29, .6, 45, 28, .5, 48, 30, 0],
      [24, 43, 0, 28, 49, .85, 32, 51, 1.3, 36, 49, .85, 40, 43, 0],
    ],
  },
};

// Keep the closest point in units of local radius. The junction of two
// strokes is as hot as the brighter stroke. Only touch their bounding boxes.
function trace(distance: Float32Array, width: number, line: number[]) {
  const height = distance.length / width;
  for (let i = 3; i < line.length; i += 3) {
    const x0 = line[i - 3], y0 = line[i - 2], r0 = line[i - 1];
    const x1 = line[i], y1 = line[i + 1], r1 = line[i + 2];
    const dx = x1 - x0, dy = y1 - y0;
    const length2 = dx * dx + dy * dy;
    const pad = Math.max(r0, r1) * 3;
    const left = Math.max(0, Math.floor(2 * (Math.min(x0, x1) - pad)));
    const top = Math.max(0, Math.floor(2 * (Math.min(y0, y1) - pad)));
    const right = Math.min(width, Math.ceil(2 * (Math.max(x0, x1) + pad)));
    const bottom = Math.min(height, Math.ceil(2 * (Math.max(y0, y1) + pad)));
    for (let y = top; y < bottom; y++) {
      const b = (y + .5) * .5 - y0;
      for (let x = left; x < right; x++) {
        const a = (x + .5) * .5 - x0;
        const t = Math.max(0, Math.min(1, (a * dx + b * dy) / length2));
        const radius = r0 + t * (r1 - r0);
        if (radius <= 0) continue;
        const u = a - t * dx, v = b - t * dy;
        const at = y * width + x;
        distance[at] = Math.min(distance[at], (u * u + v * v) / (radius * radius));
      }
    }
  }
}

// Shade each covered texel just once at twice the chart resolution.
export function createLavaMask(name: string) {
  const chart = charts[name];
  if (!Object.hasOwn(charts, name)) return;
  const width = chart.width * 2, height = chart.height * 2;
  const distance = new Float32Array(width * height).fill(Infinity);
  for (const line of chart.veins) trace(distance, width, line);

  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < distance.length; i++) {
    const at = i * 4;
    data[at + 3] = 255;
    if (distance[i] >= 25) continue;
    // Break up the inner edge with fixed, UV-locked ripples.
    const x = i % width, y = Math.floor(i / width);
    const grain = Math.sin(.87 * x + .53 * y) * Math.sin(.64 * y - .28 * x);
    const noise = .82 + .32 * grain + .13 * Math.sin(2.4 * x - 1.6 * y);
    const d2 = distance[i] * noise;
    // Broad reflected heat, narrow fissure and incandescent centre.
    data[at] = 255 * Math.exp(-.55 * d2);
    data[at + 1] = 255 * Math.exp(-2.1 * d2);
    data[at + 2] = (210 + 44 * grain) * Math.exp(-4.6 * d2);
  }
  return { width, height, data };
}
