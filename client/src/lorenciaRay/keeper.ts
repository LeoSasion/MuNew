import type { Surface } from './material';

function costume(s: Surface) {
  return (
    s.name === 'magic_shop01a' &&
    s.character &&
    !s.cutout &&
    !s.emissive &&
    !s.blended &&
    s.alpha === 1
  );
}

// Every GLB part embeds the same image with a different Babylon texture ID.
// Coalesce only byte-identical lit surfaces in one capture. Keep separate
// motion ranges per source part so a changing pose still updates all four.
export function keeperBatch() {
  let first: Surface | undefined;
  return (s: Surface) => {
    if (!costume(s)) return s.key;
    if (!first) first = s;
    const other = first;
    if (
      s.doubleSided !== other.doubleSided ||
      s.cutoff !== other.cutoff ||
      s.width !== other.width ||
      s.height !== other.height ||
      s.pixels.length !== other.pixels.length
    )
      return s.key;
    return s === other || s.pixels.every((v, i) => v === other.pixels[i]) ? other.key : s.key;
  };
}

// S6 atlas coordinates. Keep the original face, hair and folds. Dye the
// sleeves to match the banners and fit a laced work apron to the torso UVs.
export function workwear(s: Surface) {
  if (!costume(s) || s.width !== 128 || s.height !== 128) return;
  const data = s.pixels,
    out = data.slice();
  for (let y = 0; y < 128; y++)
    for (let x = 0; x < 128; x++) {
      const k = (x + 128 * y) * 4;
      const red = data[k],
        green = data[k + 1],
        blue = data[k + 2];
      const dye = (r: number, g: number, b: number) => {
        out[k] = Math.min(255, r);
        out[k + 1] = Math.min(255, g);
        out[k + 2] = Math.min(255, b);
      };
      if (y < 32 && x > 7 && x < 45) {
        for (let c = k; c < k + 3; c++) {
          const mid = (data[c - 4] + data[c + 4] + data[c - 512] + data[c + 512]) * 0.25;
          out[c] = Math.min(255, Math.max(0, data[c] + 0.36 * (data[c] - mid)));
        }
      } else if (y >= 32 && y < 82 && x < 46) {
        const u = Math.abs(x - 23);
        const collar = 44 - Math.min(10, u) * 0.67;
        if (y < collar) continue;
        const shade = 0.34 + 0.0022 * red + 0.0012 * green + 0.035 * Math.cos(u * 1.9 + y * 0.08);
        if (y < collar + 2) dye(198 * shade, 160 * shade, 96 * shade);
        else if (y < 49 && u < 14) dye(208 * shade, 191 * shade, 154 * shade);
        else if (u >= 14) dye(118 * shade, 29 * shade, 32 * shade);
        else {
          const stitch = Math.abs((y % 6) - 3);
          if ((u === 3 && stitch === 3) || (u === stitch && y < 73))
            dye(211 * shade, 162 * shade, 89 * shade);
          else if (u === 4 || u === 12 || y === 49 || y === 73)
            dye(155 * shade, 93 * shade, 45 * shade);
          else dye(91 * shade, 47 * shade, 29 * shade);
        }
      } else if (red > green * 1.77 && red > blue * 1.6 && y >= 32)
        dye(0.611 * red, 0.72 * green, 0.89 * blue);
    }
  return out;
}
