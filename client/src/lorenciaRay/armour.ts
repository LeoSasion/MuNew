import type { Surface } from './material';

// Actual diffuse keys in the Lorencia shot. In particular, level_man01 and
// FShoots_R share the character bounds but must keep their own materials.
const equipment =
  /^(FGlove|FBoots|FHelm|FPants0[12]|FArmor|upper_03_m|lower_03b?_m|head_03|gloves_03|boots_03|af)$/;
const clamp = (v: number) => Math.max(0, Math.min(1, v));
const byte = (v: number) => Math.round(255 * clamp(v));

// Stable in atlas space across camera moves and recaptures.
function grain(x: number, y: number) {
  const n = Math.imul(x, 374761393) ^ Math.imul(y, 668265263);
  const m = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((m ^ (m >>> 16)) >>> 0) / 4294967296 - 0.5;
}

/** Procedurally estimated colour and surface relief. Preserve the original atlas layout and sampler row order. */
export function armour(s: Surface) {
  if (!s.character || s.blended || s.emissive || !equipment.test(s.name)) return;
  const { width: w, height: h, pixels: src } = s;
  const scale = Math.max(1, Math.min(4, Math.floor(512 / Math.max(w, h))));
  const width = w * scale,
    height = h * scale;
  const rgba = new Uint8Array(width * height * 4);
  const normal = new Uint8Array(rgba.length);
  const orm = new Uint8Array(rgba.length);
  const emissive = new Uint8Array(rgba.length);
  const relief = new Float32Array(width * height);
  const blade = s.name === 'af';
  const cloth = /^FPants|^lower_03_m/.test(s.name);

  // Interpolate with coverage weights to stop unused atlas colours bleeding
  // onto the blade and the cut-out skirt. Restore straight alpha for the GPU.
  for (let y = 0; y < height; y++) {
    const v = Math.max(0, (y + 0.5) / scale - 0.5),
      iy = Math.floor(v),
      fy = v - iy;
    for (let x = 0; x < width; x++) {
      const u = Math.max(0, (x + 0.5) / scale - 0.5),
        ix = Math.floor(u),
        fx = u - ix;
      const p = 4 * (iy * w + ix),
        q = ix + 1 < w ? p + 4 : p,
        row = iy + 1 < h ? 4 * w : 0;
      const a = (1 - fy) * (1 - fx) * src[p + 3],
        b = (1 - fy) * fx * src[q + 3];
      const c = fy * (1 - fx) * src[p + row + 3],
        d = fy * fx * src[q + row + 3];
      const i = y * width + x,
        j = i * 4;
      const alpha = a + b + c + d;
      rgba[j + 3] = Math.round(alpha);
      if (!alpha) continue;
      for (let k = 0; k < 3; k++) {
        rgba[j + k] = Math.round(
          (a * src[p + k] + b * src[q + k] + c * src[p + row + k] + d * src[q + row + k]) / alpha
        );
      }
      relief[i] = (0.38 * rgba[j] + 0.52 * rgba[j + 1] + 0.1 * rgba[j + 2]) / 255;
    }
  }

  const at = (center: number, k: number) => (rgba[4 * k + 3] ? relief[k] : relief[center]);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x,
        j = i * 4;
      normal[j + 3] = orm[j + 3] = 255;
      if (!rgba[j + 3]) {
        normal.set([128, 128, 255], j);
        orm.set([255, 180, 0], j);
        continue;
      }
      const r = rgba[j] / 255,
        g = rgba[j + 1] / 255,
        b = rgba[j + 2] / 255;
      const l = relief[i];
      const left = x >= scale ? at(i, i - scale) : l;
      const right = x + scale < width ? at(i, i + scale) : l;
      const up = y >= scale ? at(i, i - width * scale) : l;
      const down = y + scale < height ? at(i, i + width * scale) : l;
      const ridge = l - (left + right + up + down) * 0.25;
      const lip = clamp(6 * ridge),
        recess = clamp(-6 * ridge);
      const red = clamp(3.8 * (r - 1.5 * Math.max(g, b) - 0.03));
      const trim = clamp((g - 0.21) * 3.6 + lip * 0.6) * (1 - red);
      const brass = trim * clamp((r - b - 0.035) * 4);
      const metal = blade ? 0.9 - red * 0.32 : 0.04 + 0.91 * trim + red * (cloth ? 0.08 : 0.47);
      const fleck = grain(x, y);
      const brush = grain(x + (y >> 2), y >> 4);
      const wear = metal * lip * (0.15 + 0.85 * clamp(8 * (brush - 0.31)));
      const polish = 0.96 + 0.45 * ridge + 0.035 * fleck;
      rgba[j] = byte(r * polish + red * 0.08 + brass * 0.095 + wear * 0.14);
      rgba[j + 1] = byte(g * polish * (1 - 0.23 * red) + brass * 0.025 + wear * 0.12);
      rgba[j + 2] = byte(b * polish * (1 - 0.35 * brass) + red * 0.025 + wear * 0.11);
      orm[j] = byte(1 - 0.37 * recess);
      orm[j + 1] = byte(
        0.65 - 0.38 * metal - 0.1 * lip + 0.13 * recess + 0.1 * fleck + 0.09 * metal * brush
      );
      orm[j + 2] = byte(metal);

      const nx = 0.92 * (left - right) + 0.065 * brush * metal + 0.03 * fleck;
      const ny = 0.92 * (down - up) + 0.03 * grain(y, -x);
      const z = 0.5 / Math.hypot(nx, ny, 1);
      normal[j] = byte(0.5 + nx * z);
      normal[j + 1] = byte(0.5 + ny * z);
      normal[j + 2] = byte(0.5 + z);

      // Only the hottest existing scarlet ridges glow. Let the gilt reflect light.
      const heat = red * clamp((r - 0.77) * 5) * clamp((ridge - 0.055) * 10);
      if (!cloth && heat > 0.01)
        emissive.set([255, 65, 12, Math.round(rgba[j + 3] * heat * 0.64)], j);
    }
  }
  return { width, height, rgba, normal, orm, emissive };
}
