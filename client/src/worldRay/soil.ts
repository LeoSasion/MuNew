import { clamp, ease, frac, hash, variation } from './material';

const fade = (v: number) => ease(clamp(v));

// Rain on beaten earth. Separate the low catchment, the porous clods,
// and shallow chips of slate. World units are metres throughout.
export function dampEarth(
  x: number,
  z: number,
  broad: number,
  clod: number,
  grit: number,
  sand: number,
  chip: number,
  hold: number,
  contact: number
) {
  const u = x / 12,
    v = z / 12;
  const run = variation(u + 0.008 * clod, v - 0.009 * broad, 19, 15);
  const rut = variation(u + 0.016 * run, v, 37, 9);
  const grain = variation(u + 0.001 * chip, v, 734, 889) - 0.5;
  const hollow = 0.42 * run + 0.23 * broad + 0.19 * rut + 0.16 * (1 - chip);
  const wet = fade((hollow - 0.28) * 3.8);
  const pore = fade((0.4 - grit - 0.1 * sand) * 5);
  const moss = fade((0.43 * clod + 0.32 * chip + 0.25 * run - 0.56) * 6) * (1 - wet * 0.45);
  // A partly buried stone casts a small contact shadow outside its lip.
  const a = x * 6.4,
    b = z * 6.4,
    i = Math.floor(a),
    j = Math.floor(b),
    seed = hash(i + 81, j - 53);
  const angle = hash(i, j + 74) * 6.2831853,
    cs = Math.cos(angle),
    sn = Math.sin(angle);
  const dx = frac(a) - 0.37 - 0.26 * hash(j, i + 68),
    dz = frac(b) - 0.37 - 0.26 * hash(i + 3, j + 88);
  const radius = 0.074 + 0.2 * seed;
  const left = Math.abs(dx * cs + dz * sn) / radius,
    along = Math.abs(dz * cs - dx * sn) / (radius * (0.48 + 0.33 * hash(j + 56, i)));
  // Broken faces and clipped corners, with a shallow lip. Rounded, high
  // caps would give each piece the same circular highlight in grazing light.
  const dist = Math.max(left, along, 0.72 * (left + along)) + 0.31 * (chip - 0.5) + 0.25 * grain;
  const rock = seed > 0.56 ? fade((1.09 - dist) * 3.5) : 0;
  const rim = seed > 0.56 ? fade((1.45 - dist) * 2.3) * (1 - rock) : 0;
  const h =
    (0.48 - hollow) * 0.029 +
    0.006 * (chip - 0.5) +
    0.003 * (grit - 0.5) +
    0.0027 * grain +
    0.0019 * sand -
    0.0022 * pore +
    0.002 * moss +
    rock * (0.004 + 0.002 * (chip - 0.5) + 0.0014 * grain) -
    0.0015 * rim;
  const pool = hold * fade((-0.005 - h) * 235) * wet;
  const occlusion = clamp(contact) * (0.97 - 0.13 * pore - 0.23 * rim);
  const base =
    76 +
    25 * (clod - 0.5) +
    21 * (grit - 0.5) +
    17 * grain +
    21 * sand +
    18 * (chip - 0.5) -
    14 * pore -
    17 * wet;
  const slate = 81 + 29 * hash(i, j) + 18 * grain + 13 * clamp(1 - dist) - 10 * wet;
  const shade = (0.65 + 0.35 * contact) * (1 - 0.23 * rim);
  const tone = base * (1 - rock) + slate * rock;
  const tint = (1 - rock) * (1 - 0.32 * wet);
  const rgb = [
    (tone + tint * (8 - 20 * moss)) * shade,
    (tone + tint * (1 + 12 * moss)) * shade,
    (tone + 2 * rock - tint * (6 + 13 * moss)) * shade,
  ];
  const rough = 186 + 25 * grain + 22 * moss - 52 * wet + 7 * rock;
  return { rgb, ao: 255 * occlusion, rough: rough * (1 - pool) + pool * 63, height: h, pool };
}
