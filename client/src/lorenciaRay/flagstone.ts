import { moor, hash, stoneNoise } from './moor';
import type { TerrainAtlas } from './terrain';

const sat = (v: number) => Math.min(1, Math.max(0, v));
const byte = (v: number) => Math.round(255 * sat(v));
const ease = (t: number) => t * t * (3 - 2 * t);

/**
 * Dress the plaza before blending the adjoining terrain. All coordinates are
 * world units, including across changes of sampling density.
 * The same height profile drives the mortar colour, bevels and collected rain.
 */
export function flagstone(source: TerrainAtlas) {
  const { width: w, height: h, worldX: xs, worldZ: zs, pavingMask: mask } = source;
  if (!xs || !zs || !mask || !source.normal || !source.orm)
    throw Error('Missing paving coordinates');
  const rgba = source.rgba.slice(),
    normal = source.normal.slice(),
    orm = source.orm.slice();
  const height = new Float32Array(w * h);
  const replacement = new Uint8Array(w * h);
  for (let j = 0; j < h; j++) {
    const z = zs[j];
    const dz = zs[Math.min(j + 1, h - 1)] - zs[Math.max(0, j - 1)];
    for (let i = 0; i < w; i++) {
      const x = xs[i],
        n = j * w + i,
        k = n * 4;
      if (!mask[n]) continue;
      const dx = xs[Math.min(w - 1, i + 1)] - xs[Math.max(0, i - 1)];
      const detail = ease(sat((0.12 - Math.max(dx, dz)) * 13));
      const blend = mask[n] / 255;
      const mottled = stoneNoise(x * 4, z * 4);
      const grit = 0.5 + detail * (stoneNoise(x * 27, z * 27) - 0.5);
      const sand = 0.5 + detail * (hash(Math.floor(x * 119), Math.floor(z * 119)) - 0.5);
      // Stagger hand-cut stones and sink a few fractured corners. The
      // contours, joints and rain film all use the same world-space field.
      const jitter = 0.036 * (mottled - 0.5) + 0.014 * (grit - 0.5);
      const ty = z * 2.5 + jitter;
      const row = Math.floor(ty);
      const course = 1.7 + 0.57 * hash(47, row);
      const tx = x * course + 0.47 * (row & 1) + jitter;
      const stone = hash(Math.floor(tx), row);
      const edgeX = (0.5 - Math.abs(tx - Math.floor(tx) - 0.5)) / course;
      const edgeZ = (0.5 - Math.abs(ty - Math.floor(ty) - 0.5)) / 2.5;
      const r = 0.027 + 0.012 * mottled;
      const u = Math.max(0, r - edgeX),
        v = Math.max(0, r - edgeZ);
      const chip = sat((0.31 - grit) * 4) * sat((0.28 - stone) * 6);
      const edge = r - Math.sqrt(u * u + v * v) - 0.007 * (1 - grit) - chip * 0.012;
      const bevel = Math.min(edge, Math.min(edgeX, edgeZ) - 0.004);
      const lip = ease(sat((bevel + 0.002) * 34));
      const joint = 1 - ease(sat((bevel + 0.003) * 68));
      const fault = Math.abs(tx - Math.floor(tx) + (ty - row) * 0.68 + 2 * jitter - 0.91);
      const crack = detail * sat((stone - 0.79) * 20) * sat((0.035 - fault) * 48);
      const lichen =
        joint * ease(sat((stoneNoise(x * 0.45, z * 0.45) + 0.24 * mottled - 0.63) * 5));
      const depression =
        0.54 * stoneNoise(x * 0.77, z * 0.77) +
        0.3 * stoneNoise(x * 1.97, z * 1.97) +
        0.16 * mottled;
      const wet = ease(sat((depression - 0.46) * 5.6));
      const pool = ease(sat((depression - 0.6) * 9.5));
      const pit = sat((0.32 - grit) * 3.5);
      const relief =
        0.00195 * (grit - 0.43) + 0.0029 * (mottled - 0.5) + 0.00076 * (sand - 0.5) - 0.0015 * pit;
      height[n] =
        blend *
        ((lip - 1) * (0.009 + stone * 0.007) + relief + stone * 0.006 - crack * 0.0045) *
        (1 - 0.87 * pool);
      replacement[n] = byte(blend * (0.69 + 0.29 * pool));
      const gain =
        (1.06 + 0.36 * (stone - 0.5) + 0.14 * (mottled - 0.5) + 0.095 * (grit - 0.5) - wet * 0.2) *
        (1 - 0.53 * joint + 0.14 * (1 - lip) * (1 - joint)) *
        (1 - crack * 0.38);
      const grey = rgba[k] * 0.26 + rgba[k + 1] * 0.64 + rgba[k + 2] * 0.1;
      for (let c = 0; c < 3; c++) {
        const old = rgba[k + c];
        const tint = c === 2 ? 1.07 : c === 1 ? 1.01 : 0.976;
        const value =
          (old * 0.47 + grey * 0.28 + 28) * gain * tint +
          (sand - 0.5) * 8 +
          4.5 +
          lichen * (c === 1 ? 13 : c === 0 ? 5 : -7);
        rgba[k + c] = Math.min(255, Math.max(0, Math.round(old + (value - old) * blend)));
      }
      orm[k] = Math.round(orm[k] * (1 - blend * (0.44 * joint + 0.14 * pit + 0.2 * crack)));
      const rough =
        0.5 +
        0.14 * (stone - 0.5) +
        0.13 * (grit - 0.5) +
        0.19 * joint -
        0.204 * wet -
        0.105 * pool;
      orm[k + 1] = byte(
        ((1 - blend) * orm[k + 1]) / 255 +
          blend * Math.max(0.125, (0.16 * orm[k + 1]) / 255 + 0.84 * rough)
      );
    }
  }
  moor(source, { rgba, orm }, height, replacement);
  for (let j = 1; j < h - 1; j++) {
    for (let i = 1; i < w - 1; i++) {
      const n = j * w + i,
        k = 4 * n;
      if (!replacement[n]) continue;
      const weight = 1 - replacement[n] / 255;
      const nx =
        (weight * (normal[k] - 127.5)) / 127.5 +
        (height[n - 1] - height[n + 1]) / (xs[i + 1] - xs[i - 1]);
      const ny =
        (weight * (normal[k + 1] - 127.5)) / 127.5 +
        (height[n + w] - height[n - w]) / (zs[j + 1] - zs[j - 1]);
      const scalar = 0.5 / Math.hypot(nx, ny, 1);
      normal[k] = byte(0.5 + nx * scalar);
      normal[k + 1] = byte(0.5 + ny * scalar);
      normal[k + 2] = byte(0.5 + scalar);
    }
  }
  return { width: w, height: h, rgba, normal, orm };
}
