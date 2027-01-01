import { clamp, hash, slope, variation } from './material';

// Centres, azimuth from the shoot, and size in a 128-unit chart. Draw the
// outer whorl first. The younger leaves sit above the branch junctions.
const leaves = [
  [24, 81, -1.94, 18],
  [103, 90, 1.83, 18],
  [24, 45, -1.25, 18],
  [96, 38, 0.93, 20],
  [53, 24, -0.38, 17],
  [77, 26, 0.54, 17],
  [44, 100, -2.51, 19],
  [76, 101, 2.39, 20],
  [98, 64, 1.62, 20],
  [41, 66, -1.47, 19],
  [46, 44, -0.9, 19],
  [71, 78, 1.05, 20],
  [55, 83, -1.78, 16],
  [70, 50, 0.51, 19],
  [59, 61, -0.24, 14],
];

// Five lobes, a narrow terminal point and a notch at the petiole.
function outline(t: number) {
  if (t < 0.55) return 0.62 + 0.56 * (1 - t / 0.55) ** 1.64;
  if (t < 1.76) return 0.62 + 0.38 * (1 - Math.abs(t - 1.155) / 0.605) ** 1.47;
  if (t < 2.31) return 0.62 + 0.23 * ((t - 1.76) / 0.55) ** 1.5;
  return 0.85 - 0.46 * ((t - 2.31) / (Math.PI - 2.31)) ** 2;
}

export function ivyAtlas(n = 256) {
  if (!Number.isInteger(n) || n % 2 || n < 32) throw Error('Expected four equal ivy charts');
  const size = n / 2,
    step = 128 / size,
    length = n * n;
  const rgba = new Uint8Array(4 * length),
    orm = new Uint8Array(4 * length);
  const normal = new Uint8Array(4 * length),
    height = new Float32Array(length);
  const owners = new Uint8Array(length);
  const queue = new Int32Array(size * size);
  function sameLeaf(i: number, q: number) {
    return owners[q] === owners[i] ? height[q] : height[i];
  }
  for (let chart = 0; chart < 4; chart++) {
    const first = (chart % 2) * size + (chart >> 1) * size * n;
    const mirror = chart % 2 ? -1 : 1;
    const at = (x: number, y: number) => first + y * n + x;
    const runner = (y: number) => 64 + 7 * Math.sin(y * 0.061 + chart * 2);
    function patch(
      cx: number,
      cy: number,
      r: number,
      paint: (i: number, dx: number, dy: number) => void
    ) {
      const lo = (v: number) => Math.max(1, Math.floor(Math.max(3, v - r) / step));
      const hi = (v: number) => Math.min(size - 1, Math.ceil(Math.min(125, v + r) / step));
      const left = lo(cx),
        right = hi(cx),
        bottom = hi(cy);
      for (let y = lo(cy); y < bottom; y++)
        for (let x = left; x < right; x++)
          paint(at(x, y), (x + 0.5) * step - cx, (y + 0.5) * step - cy);
    }
    function twig(x: number, y: number, u: number, v: number, width: number) {
      const a = u - x,
        b = v - y,
        l = a * a + b * b;
      patch((x + u) / 2, (y + v) / 2, Math.sqrt(l) / 2 + width + step, (i, dx, dy) => {
        const t = clamp(0.5 + (dx * a + dy * b) / l) - 0.5;
        const rim = width - Math.hypot(dx - a * t, dy - b * t);
        const alpha = clamp(0.5 + rim / step);
        const j = 4 * i;
        if (alpha * 255 <= rgba[j + 3]) return;
        const tone = 89 + 32 * alpha + 21 * hash(i, chart);
        rgba[j] = tone;
        rgba[j + 1] = tone * 0.82;
        rgba[j + 2] = tone * 0.45;
        rgba[j + 3] = 255 * alpha;
        orm[j] = 208;
        orm[j + 1] = 172;
        owners[i] = 1;
        height[i] = alpha * 0.6;
      });
    }
    // Upper row for hanging sprays, lower row for whole blades. The
    // petiole reaches the centre of the base edge at v = 0.97.
    const single = chart >= 2;
    if (single) twig(64, 124, 64, 72, 2.1);
    else
      for (let y = 124; y > 30; y -= 8) twig(runner(y), y, runner(y - 8), y - 8, 0.46 + 0.005 * y);
    const blades = single
      ? [{ cx: 64, cy: 62, c: 1, s: 0, r: chart === 2 ? 48 : 45, seed: chart * 53 + 8 }]
      : leaves.map(([x, y, angle, size], k) => {
          const seed = chart * 53 + k;
          const safe = (v: number) => Math.max(24, Math.min(104, v));
          const cx = safe(64 + mirror * (x - 64) + 11 * (hash(seed, 1) - 0.5)),
            cy = safe(y + 11 * (hash(seed, 2) - 0.5));
          const a = angle * mirror + 1.16 * (hash(seed, 3) - 0.5),
            c = Math.cos(a),
            s = Math.sin(a);
          const r = size * (0.94 + 0.12 * hash(seed, 4));
          const px = cx - 0.4 * s * r,
            py = cy + 0.4 * c * r;
          const joint = Math.min(117, cy + 16 + 12 * hash(seed, 5));
          const elbow = runner(joint) * 0.37 + px * 0.63,
            turn = joint * 0.38 + py * 0.62 - 5 * hash(seed, 6);
          twig(runner(joint), joint, elbow, turn, 0.73);
          twig(elbow, turn, px, py, 0.51);
          return { cx, cy, c, s, r, seed };
        });
    blades.forEach(({ cx, cy, c, s, r, seed }, k) => {
      const curl = 0.38 * (hash(seed, 7) - 0.5),
        dry = (single ? 0.06 : 0.34) * hash(seed, 8) ** 4;
      const width = 0.83 + 0.23 * hash(seed, 10),
        round = 0.65 * hash(seed, 11);
      const light = single ? 1.09 : 0.79 + 0.35 * hash(seed, 9) + k * 0.01;
      patch(cx, cy, 1.23 * r, (i, dx, dy) => {
        const v = (s * dx - c * dy) / r,
          u = (c * dx + s * dy) / (r * width) + curl * v * v,
          x = Math.abs(u);
        const grain = hash(i, seed) - 0.5;
        const t = Math.abs(Math.atan2(u, v)),
          distance = Math.sqrt(x * x + v * v);
        const profile = outline(t);
        const edge =
          (profile + 0.72 * round * (0.88 - profile) * Math.sin(t) - distance) * r +
          0.32 * Math.sin(33 * t) +
          0.79 * grain;
        const j = 4 * i,
          alpha = clamp(0.5 + edge / step);
        if (alpha < 0.3) {
          if (edge > -1.6 && owners[i]) orm[j] *= 0.84;
          return;
        }
        // Palmate veins radiate from the notch. Smaller ribs fork towards
        // the margin. Contact at overlapping edges darkens only the lower leaf.
        const d = Math.min(x, Math.abs(v + 0.39 - 0.86 * x) * 0.76, Math.abs(v + 0.39 + 0.27 * x));
        const rib = clamp(1 - d * r * 1.21);
        const branch = (v - 0.73 * x) * 3.37;
        const vein = rib + 0.28 * clamp(1 - 6 * Math.abs(branch - Math.round(branch)));
        const mottle = variation(u * 0.5 + 0.5 + seed * 0.21, v * 0.5 + 0.5, 6, 8) - 0.5;
        const wear = clamp(dry + 0.3 * mottle + 0.24 * clamp(1 - edge * 0.65) + 0.12 * grain);
        const shade =
          light * (0.9 + 0.25 * mottle + 0.13 * grain + 0.11 * v + 0.06 * distance + 0.075 * u);
        rgba[j] = Math.min(255, (76 + 52 * wear) * shade + 39 * vein);
        rgba[j + 1] = (132 + 3 * wear) * shade + 32 * vein;
        rgba[j + 2] = (79 - 17 * wear) * shade + 23 * vein;
        rgba[j + 3] = Math.max(rgba[j + 3], 255 * alpha);
        orm[j] = 216 + 29 * clamp(0.48 + distance * 0.54);
        orm[j + 1] = 128 + 41 * wear + 23 * mottle + 14 * grain + 25 * vein;
        height[i] =
          r * (0.096 * (1 - distance * distance) + 0.16 * x + curl * u) +
          0.49 * vein +
          0.46 * mottle +
          0.16 * grain;
        owners[i] = k + 2;
      });
    });
    // Preserve individual folds without treating empty texels or another
    // blade as the next sample of the same height field.
    let count = 0;
    for (let y = 0; y < size; y++)
      for (let x = 0; x < size; x++) {
        const i = at(x, y),
          j = i * 4;
        orm[j + 3] = 255;
        if (!owners[i]) continue;
        slope(
          normal,
          j,
          (sameLeaf(i, i - 1) - sameLeaf(i, i + 1)) / (2 * step),
          (sameLeaf(i, i + n) - sameLeaf(i, i - n)) / (2 * step)
        );
        queue[count++] = i;
      }
    // Dilate all colour and material channels inside each island independently.
    const extend = (i: number, q: number) => {
      if (owners[q]) return;
      owners[q] = owners[i];
      queue[count++] = q;
      for (let b = 0; b < 3; b++) {
        rgba[4 * q + b] = rgba[4 * i + b];
        orm[4 * q + b] = orm[4 * i + b];
        normal[4 * q + b] = normal[4 * i + b];
      }
      normal[4 * q + 3] = 255;
    };
    for (let k = 0; k < count; k++) {
      const i = queue[k],
        x = (i - first) % n;
      if (x) extend(i, i - 1);
      if (x < size - 1) extend(i, i + 1);
      if (i - first >= n) extend(i, i - n);
      if (i - first < (size - 1) * n) extend(i, i + n);
    }
  }
  return { width: n, height: n, rgba, normal, orm };
}
