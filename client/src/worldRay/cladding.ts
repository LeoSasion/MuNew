import { byte, clamp, ease, frac, hash, slope } from './material';

export type CladdingDetail =
  | { type: 'ashlar'; top: number; bottom: number; rows: number; columns: number }
  | { type: 'fibres'; axis: 'u' | 'v'; end: number }
  | { type: 'shingles'; laps: readonly number[] };

type Recipe = {
  kind: 'stone' | 'timber' | 'iron' | 'slate';
  lifted?: boolean;
  weathered?: boolean;
  mineral?: boolean;
  detail?: CladdingDetail;
};

const mix = (a: number, b: number, t: number) => a + (b - a) * t;

// Smooth, periodic value noise. Sampling in UV space keeps the grain attached
// to each plank across mesh instances and the atlas repeat boundary.
function grain(w: number, h: number, seed: number) {
  const values = new Float32Array(w * h);
  for (let i = 0; i < values.length; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    values[i] = seed / 2147483648 - 1;
  }
  return (u: number, v: number) => {
    const x = u * w,
      y = v * h;
    const x0 = Math.floor(x),
      y0 = Math.floor(y);
    const x1 = (x0 + 1) % w,
      y1 = (y0 + 1) % h;
    const dx = x - x0,
      dy = y - y0;
    const t = dx * dx * (3 - 2 * dx);
    return mix(
      mix(values[y0 * w + x0], values[y0 * w + x1], t),
      mix(values[y1 * w + x0], values[y1 * w + x1], t),
      dy * dy * (3 - 2 * dy)
    );
  };
}

// Bake the joints, fibres or laps into the same scalar height field used
// by the original paint. Keep colour, roughness and occlusion in register.
function finish(
  profile: CladdingDetail,
  width: number,
  height: number,
  rgba: Uint8Array,
  orm: Uint8Array,
  relief: Float32Array
) {
  const fibres = profile.type === 'fibres';
  const across = grain(fibres ? 179 : 37, fibres ? 8 : 31, 891);
  const cloud = grain(9, 7, 1117);
  const chips = grain(96, 105, 887);
  for (let y = 0; y < height; y++) {
    const v = (y + 0.5) / height;
    for (let x = 0; x < width; x++) {
      const u = (x + 0.5) / width,
        i = y * width + x,
        j = 4 * i;
      const weather = cloud(u, v),
        chip = chips(u, v);
      let shade = 1,
        heightDelta = 0,
        cavity = 0,
        rough = 0,
        warmth = 0;
      if (profile.type === 'ashlar') {
        const { top, bottom, rows, columns } = profile;
        if (v <= top || v >= bottom) continue;
        // A periodic running bond. Ease the irregularity to zero near the
        // perimeter of the panel, so the relief meets the carved border.
        const band = ((v - top) / (bottom - top)) * rows;
        const blend = ease(clamp(Math.min(band, rows - band) * 10));
        const grit = across(u, v);
        const py = band + blend * (0.056 * weather + 0.018 * grit + 0.009 * chip);
        const row = Math.floor(py);
        const px =
          u * columns +
          0.5 * (row % 2) +
          0.26 * hash(row, 17) +
          0.083 * weather +
          0.016 * grit +
          0.008 * chip;
        const col = Math.floor(px) % columns;
        const tint = hash(row, col + 21) - 0.5;
        const dx = Math.min(frac(px), 1 - frac(px)) / columns;
        const dy = (Math.min(frac(py), 1 - frac(py)) * (bottom - top)) / rows;
        const cut = Math.min(dx, dy) - 0.004 * clamp((chip + grit - 0.43) * 1.5);
        const bed = 1 - ease(clamp((cut - 0.0015) / 0.0055));
        const bevel = 1 - ease(clamp((cut - 0.002) / 0.015));
        const edge = bevel * (1 - bevel) * 4;
        const stain = clamp(weather + 0.35 * grit + 0.55 * bevel - 0.24);
        shade +=
          blend *
          (tint * 0.21 +
            0.055 * weather +
            0.045 * grit -
            0.32 * bed -
            0.1 * bevel +
            0.074 * edge -
            0.14 * stain);
        warmth = blend * (tint * 0.047 - 0.018);
        cavity = blend * (0.36 * bed + 0.18 * bevel);
        rough = blend * (0.16 * bed - 0.07 * edge + 0.07 * grit + 0.08 * tint);
        heightDelta =
          blend * (0.41 * tint + 0.14 * grit + 0.038 * chip - 1.17 * bevel - 0.52 * bed);
      } else if (profile.type === 'fibres') {
        const a = profile.axis === 'v' ? u : v,
          b = profile.axis === 'v' ? v : u;
        if (a >= profile.end) continue;
        const weight = ease(clamp((profile.end - a) * 42));
        const f = across(frac(a + 0.006 * weather), b);
        const split = clamp((-f - 0.39) * 2.6);
        shade += weight * (-0.16 + 0.065 * f - 0.19 * split + 0.058 * weather);
        warmth = weight * 0.046;
        heightDelta = weight * (0.13 * f - 0.26 * split + 0.034 * chip);
        cavity = weight * 0.19 * split;
        rough = weight * (0.08 * split - 0.059 * f - 0.093);
      } else {
        // Unequally spaced painted courses. The projecting edge is above
        // the seam, and a short occluded strip of the next course lies below.
        let distance = 1;
        for (const lap of profile.laps) {
          const d = frac(v - lap + 0.5) - 0.5;
          if (Math.abs(d) < Math.abs(distance)) distance = d;
        }
        distance += 0.0035 * chip;
        const lip = ease(clamp(1 - Math.abs(distance + 0.013) * 27));
        const overlap = ease(clamp(1 - Math.abs(distance - 0.009) * 35));
        heightDelta = 0.55 * lip - 0.51 * overlap + 0.087 * across(u, v) + 0.048 * chip;
        shade += 0.062 * lip - 0.21 * overlap + 0.064 * weather + 0.051 * chip;
        cavity = 0.29 * overlap;
        rough += 0.1 * overlap - 0.034 * lip + 0.052 * weather;
      }
      relief[i] += (heightDelta * width) / 512;
      for (let c = 0; c < 3; c++)
        rgba[j + c] = byte((rgba[j + c] / 255) * (shade + (1 - c) * warmth));
      orm[j] = byte((orm[j] / 255) * (1 - cavity));
      orm[j + 1] = byte(orm[j + 1] / 255 + rough);
    }
  }
}

/** Derive PBR maps from an opaque, repeating RGBA8 atlas without changing its UV layout. */
export function cladding(s: { pixels: Uint8Array; width: number; height: number }, recipe: Recipe) {
  const { kind, lifted = false, weathered = false } = recipe;
  const { width: w, height: h, pixels: src } = s;
  const wood = kind === 'timber',
    slate = kind === 'slate',
    iron = kind === 'iron';
  const tint = slate ? [0.91, 0.97, 1.14] : wood ? [1.07, 0.98, 0.9] : [1, 1, 1];
  const limit = lifted || slate || weathered || recipe.detail ? 512 : 256;
  const scale = Math.max(1, Math.min(4, Math.floor(limit / Math.max(w, h))));
  const width = w * scale,
    height = h * scale;
  const rgba = new Uint8Array(width * height * 4);
  const normal = new Uint8Array(rgba.length),
    orm = new Uint8Array(rgba.length);
  const relief = new Float32Array(width * height);
  const light = new Float32Array(w * h),
    detail = new Float32Array(w * h);
  for (let i = 0; i < light.length; i++) {
    const j = 4 * i;
    if (src[j + 3] !== 255) return;
    light[i] = (0.25 * src[j] + 0.64 * src[j + 1] + 0.11 * src[j + 2]) / 255;
  }

  // Local contrast separates mortar, cuts and worn edges from painted lighting.
  let acrossX = 0,
    acrossY = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const left = light[y * w + ((x + w - 1) % w)],
        right = light[y * w + ((x + 1) % w)];
      const up = light[((y + h - 1) % h) * w + x],
        down = light[((y + 1) % h) * w + x];
      acrossX += Math.abs(left - right);
      acrossY += Math.abs(up - down);
      detail[i] = light[i] - (left + right + up + down) * 0.25;
    }
  }
  const horizontal = acrossY > acrossX;
  const damp = grain(7, 9, 858);
  const flecks = grain(wood && horizontal ? 13 : width, wood && !horizontal ? 13 : height, 182);
  // Local porosity and grain should exceed the resolution of the painted
  // wall atlas. Keep the original joints but remove their broad light bias.
  const pits = lifted || weathered ? grain(wood ? 91 : 201, wood ? 377 : 177, 993) : undefined;
  // Mineral wash and lichen occur on damp masonry only. A thin streak
  // carries a specular reflection, a porous patch scatters it.
  const stone = weathered || recipe.mineral;
  const runs = stone ? grain(39, 5, 83832) : undefined;
  const crust = stone ? grain(27, 21, 93487) : undefined;
  const beds = stone ? grain(23, 114, 15917) : undefined;
  const fractures = stone ? grain(14, 21, 97123) : undefined;
  const baseRough = iron ? 0.46 : slate ? 0.43 : wood ? 0.68 : weathered ? 0.605 : 0.74;
  const depth = iron ? 0.86 : slate ? 2.6 : wood ? 1.6 : 2.1;
  for (let y = 0; y < height; y++) {
    const v = (y + 0.5) / height;
    const sy = v * h - 0.5,
      y0 = Math.floor(sy);
    const row = ((y0 + h) % h) * w,
      next = ((y0 + 1) % h) * w;
    for (let x = 0; x < width; x++) {
      const u = (x + 0.5) / width;
      const sx = u * w - 0.5,
        x0 = Math.floor(sx);
      const left = (x0 + w) % w,
        right = (x0 + 1) % w;
      const a = row + left,
        b = row + right,
        c = next + left,
        d = next + right;
      const tx = sx - x0,
        ty = sy - y0;
      const sample = (data: Float32Array | Uint8Array, channel?: number) => {
        const n = channel === undefined ? 1 : 4,
          k = channel ?? 0;
        return mix(
          mix(data[a * n + k], data[b * n + k], tx),
          mix(data[c * n + k], data[d * n + k], tx),
          ty
        );
      };
      const i = y * width + x,
        j = i * 4;
      const luma = sample(light),
        edge = sample(detail);
      const recess = clamp(-edge * 6),
        worn = clamp(edge * 5);
      const wet = clamp(0.44 + 0.55 * damp(u, v) + 0.16 * recess);
      const grainValue = flecks(u, v);
      const texture = grainValue * (wood ? 0.037 : iron ? 0.013 : 0.025);
      const pit = pits ? Math.max(0, pits(u, v) - 0.24) : 0;
      const sharpen = edge * (lifted ? 0.19 : 0.42) + texture * (lifted ? 1.74 : 1) - 0.085 * pit;
      const wash = runs ? clamp((runs(u, v) + 0.34 * grainValue - 0.19) * 1.5) * wet : 0;
      const growth = crust
        ? clamp((crust(u, v) + 0.28 * grainValue + 0.63 * recess - 0.48) * 2) * wet
        : 0;
      const bedding = beds ? beds(u, v) : 0;
      const hairline = fractures
        ? clamp((0.056 - Math.abs(fractures(u, v) + 0.053 * bedding + 0.03 * grainValue)) * 24) *
          clamp(3 * (damp(u, v) + 0.1))
        : 0;
      const cleft = stone ? clamp((-edge * 8 + pit * 0.57 - 0.21) * 1.9) : 0;
      const face = stone
        ? 0.029 * bedding + 0.031 * grainValue - 0.103 * hairline - 0.078 * cleft
        : 0;
      const gain = 1.04 - 0.11 * wet - 0.25 * wash;
      for (let k = 0; k < 3; k++) {
        const colour = sample(src, k) / 255;
        const mineral = lifted
          ? 0.105 + 0.77 * colour
          : weathered
            ? 0.054 +
              0.43 * luma +
              0.42 * colour +
              0.035 * grainValue +
              (k === 1 ? 0.042 : k === 0 ? 0.013 : -0.04) * Math.max(0, wet - 0.31)
            : colour;
        const patina = k === 1 ? 0.244 : k === 0 ? 0.193 : 0.118;
        rgba[j + k] = byte(mix((mineral + sharpen + face) * gain * tint[k], patina, growth * 0.73));
      }
      rgba[j + 3] = 255;
      relief[i] =
        depth * scale * (luma - edge * 0.32) * (lifted ? 0.68 : weathered ? 0.57 : 1) +
        texture * (lifted ? 4.9 : 2.1) -
        0.24 * pit +
        0.204 * growth +
        2.45 * face;
      orm[j] = byte(1 - 0.36 * recess - 0.26 * cleft - 0.23 * hairline);
      orm[j + 1] = byte(
        baseRough -
          wet * 0.19 -
          worn * 0.11 +
          recess * 0.13 +
          grainValue * 0.036 -
          0.118 * wash +
          0.18 * growth +
          0.15 * cleft +
          0.113 * hairline
      );
      orm[j + 2] = iron ? byte(0.83 - recess * 0.34) : 0;
      orm[j + 3] = 255;
    }
  }
  if (recipe.detail) finish(recipe.detail, width, height, rgba, orm, relief);
  for (let y = 0; y < height; y++) {
    const row = y * width;
    const up = ((y + height - 1) % height) * width,
      down = ((y + 1) % height) * width;
    for (let x = 0; x < width; x++) {
      const j = (row + x) * 4;
      const nx = relief[row + ((x + width - 1) % width)] - relief[row + ((x + 1) % width)];
      const ny = relief[down + x] - relief[up + x];
      slope(normal, j, nx, ny);
    }
  }
  return { width, height, rgba, normal, orm };
}
