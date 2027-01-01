import { variation } from './oak';

const saturate = (x: number) => Math.max(0, Math.min(x, 1));
const byte = (x: number) => Math.round(saturate(x) * 255);
const unit = (x: number) => x - Math.floor(x);
const edge = (x: number) => Math.abs(x - Math.round(x));
const tau = 2 * Math.PI;

// Cup marks on the service side. Radii in metres match the tankards.
const rings = [
  [122.22, 134.26, 0.055],
  [124.07, 134.39, 0.048],
  [124.11, 134.38, 0.049],
  [125.79, 134.46, 0.055],
  [126.324, 134.29, 0.043],
  [126.365, 128.35, 0.055],
  [126.76, 127.85, 0.052],
  [124.46, 122.82, 0.05],
  [122.23, 129.78, 0.057],
];
export function patina(
  rgb: Uint8Array,
  orm: Uint8Array,
  i: number,
  x: number,
  z: number,
  distance: number,
  shade: number,
  board: boolean
) {
  const bar = z > 134;
  const span = board ? 0.148 : bar ? 0.176 : 0.205;
  const id = Math.floor(distance / span);
  const along = board ? z : x;
  const f = unit(distance / span);
  const seed = unit(Math.sin((id + Math.floor((board ? x : z) * 0.2)) * 366.703) * 583.75);
  const u = along * 0.31 + seed,
    v = f * 0.2 + seed;
  const macro = variation(u, v, 5, 13);
  const fibre = variation(u, v, 29, 29);
  const fine = variation(u, v, 826, 353);
  const scatter = variation(u, v, 286, 101);
  // Bend latewood around an elongated knot. The vessel pores remain
  // parallel to the cut even where the grain doubles back on itself.
  const dx = (unit(u) - 0.5) * 8.3,
    dy = f - 0.23 - 0.55 * seed;
  const r2 = dx * dx + dy * dy;
  const knot = r2 < 0.19 ? Math.exp(-21 * r2) : 0;
  const flow = f + 0.31 * dy * knot + 0.122 * macro + 0.033 * fibre + 0.006 * scatter;
  const line = flow * 11.1 + 0.7 * variation(u, flow, 12, 12);
  const dark = Math.pow(0.5 + 0.5 * Math.cos(tau * line), 5);
  const streak = variation(u, flow, 55, 36);
  const slit = saturate((0.32 - variation(u, flow, 74, 98)) * 5);
  const seam = Math.min(f, 1 - f) * span + 0.0019 * (fine - 0.5);
  const valley = saturate(1.28 - seam * 403);
  const edgeWear = saturate(1 - seam * 117);
  const end = bar ? edge((x + seed * 0.45 - 122.25) / 2.89) * 2.89 : 2;
  const split = saturate(1 - end * 300);
  const rubbed = bar ? saturate(1 - Math.abs(z - 134.18) * 5.5) : 0;
  const glossy = saturate(0.27 + rubbed * 0.33 + 0.78 * (macro - 0.21) + 0.15 * fibre);
  let water = 0;
  for (const [a, b, r] of rings) {
    if (Math.abs(x - a) > 0.08 || Math.abs(z - b) > 0.08) continue;
    const dist = Math.hypot(x - a, z - b);
    water = Math.max(
      water,
      (0.16 * saturate((r - dist) * 160) +
        0.81 * saturate(1 - Math.abs(dist - r + (fine - 0.5) * 0.003) * 194)) *
        saturate((scatter - 0.17) * 2)
    );
  }
  const nick =
    saturate((0.004 - edge((x * 0.388 + z * 0.59 + seed) * 8)) * 250) *
    saturate((fibre - 0.57) * 6);
  const gap = Math.max(valley, split);
  const value =
    (0.395 +
      0.076 * seed +
      0.091 * glossy +
      0.06 * macro +
      0.13 * (streak - 0.5) +
      0.064 * (fine - 0.5) +
      0.058 * (scatter - 0.5) -
      0.064 * dark -
      0.033 * slit -
      0.189 * knot +
      0.085 * edgeWear +
      0.133 * nick -
      0.085 * water) *
    (1 - 0.67 * gap) *
    shade;
  rgb[i] = byte(value);
  rgb[i + 1] = byte(
    value * (0.536 + 0.115 * glossy + 0.074 * seed + 0.16 * edgeWear + 0.13 * nick)
  );
  rgb[i + 2] = byte(
    value * (0.326 + 0.083 * glossy + 0.073 * seed + 0.16 * edgeWear + 0.22 * nick)
  );
  rgb[i + 3] = 255;
  orm[i] = byte(shade * (1 - 0.61 * gap - 0.17 * slit));
  orm[i + 1] = byte(
    (board ? 0.61 : 0.542) -
      0.28 * glossy +
      0.067 * slit +
      0.27 * gap +
      0.088 * dark +
      0.04 * (fine - 0.5) +
      0.155 * nick -
      0.15 * water +
      0.23 * (1 - shade)
  );
  orm[i + 2] = 0;
  orm[i + 3] = 255;
  return (
    0.0012 * macro +
    0.0005 * streak +
    0.00018 * fine -
    0.00047 * dark -
    0.00058 * slit -
    0.0013 * knot -
    0.0016 * edgeWear -
    0.0022 * gap -
    0.0009 * nick
  );
}

// The serving cloth uses an unbroken weft across the narrow strips that
// bend over the front rail. The embroidery repeats at hand-width intervals.
export function brocade(
  rgb: Uint8Array,
  orm: Uint8Array,
  i: number,
  x: number,
  z: number,
  shade: number
) {
  const d = Math.abs(x - 0.295),
    edge = 0.29 - d;
  const line = Math.abs(unit(z / 0.097) - 0.5);
  const thread = Math.sin(tau * x * 93) * Math.cos(tau * z * 102);
  const jacquard = Math.abs(Math.abs(unit((x - 0.295) / 0.097) - 0.5) + line - 0.46);
  const gold =
    (edge > 0.026 && edge < 0.067 && Math.abs(Math.abs(edge - 0.046) * 23 + line - 0.48) < 0.074) ||
    Math.abs(edge - 0.02) < 0.002 ||
    Math.abs(edge - 0.077) < 0.002;
  const fibre = variation(x, z, 93, 112);
  const tint = shade * (0.88 + 0.06 * thread + 0.18 * fibre + (jacquard < 0.049 ? 0.085 : 0));
  rgb[i] = byte((gold ? 0.84 : 0.56) * tint);
  rgb[i + 1] = byte((gold ? 0.599 : 0.112) * tint);
  rgb[i + 2] = byte((gold ? 0.27 : 0.143) * tint);
  rgb[i + 3] = 255;
  orm[i] = byte(shade);
  orm[i + 1] = gold ? 125 : 216;
  orm[i + 2] = gold ? 92 : 0;
  orm[i + 3] = 255;
  return (gold ? 0.00095 : 0) + 0.00046 * thread + 0.00032 * fibre;
}
