// A repeat covers 2.30 m. Relief, stones, sticks and leaves are measured in
// millimetres. Work on a torus so that a stem and its shadow can cross a seam.
const period = 2300;
const clamp = (x: number) => Math.max(0, Math.min(1, x));
const smooth = (t: number) => t * t * (3 - 2 * t);
const byte = (x: number) => Math.round(Math.max(0, Math.min(255, x)));
const mix = (a: number, b: number, f: number) => a + (b - a) * f;

function noise(size: number, random: () => number) {
  const stride = size + 1;
  const grid = new Float32Array(stride * stride);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) grid[y * stride + x] = random() - 0.5;
    grid[y * stride + size] = grid[y * stride];
  }
  grid.set(grid.subarray(0, stride), size * stride);
  return (u: number, v: number) => {
    // Avoid lining up the flat derivative of every octave at the UV seam.
    const px = u * size + 0.193,
      py = v * size + 0.186;
    const x = px - Math.floor(px / size) * size,
      y = py - Math.floor(py / size) * size;
    const i = Math.floor(y) * stride + Math.floor(x);
    const t = smooth(x - Math.floor(x));
    return mix(
      mix(grid[i], grid[i + 1], t),
      mix(grid[i + stride], grid[i + stride + 1], t),
      smooth(y - Math.floor(y))
    );
  };
}

// Albedo is sRGB. Tangent normals and occlusion/roughness/metalness are linear.
export function loam(n = 512, seed = 31) {
  if (!Number.isInteger(n) || n < 1) throw new RangeError('Expected a positive texture size');
  let state = seed | 0;
  const random = () => {
    state = (Math.imul(state, 1664525) + 1013904223) | 0;
    return (state >>> 0) / 4294967296;
  };
  const [patch, moisture, roots, lump, fleck, sand, dust] = [4, 7, 15, 41, 87, 156, 293].map((s) =>
    noise(s, random)
  );
  const rgba = new Uint8Array(n * n * 4),
    normal = new Uint8Array(rgba.length),
    orm = new Uint8Array(rgba.length);
  const bed = new Float32Array(n * n),
    grain = new Float32Array(n * n);
  const pitch = period / n;
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const u = (x + 0.5) / n,
        v = (y + 0.5) / n,
        i = y * n + x,
        j = 4 * i;
      const a = roots(u, v),
        b = fleck(u, v),
        grit = sand(u, v),
        fine = dust(u, v);
      const clod = lump(u + b * 0.014, v + grit * 0.011);
      const soil = patch(u + a * 0.14, v + clod * 0.11);
      const rain = moisture(u + 0.03 * clod, v - 0.03 * a);
      const tuft = smooth(clamp(0.24 + 2.4 * soil + a + clod + 0.72 * b + 0.65 * grit));
      const crown = clod + b * 0.45 + 0.29 * grit;
      const fissure = smooth(clamp((-0.11 - crown) * 4.7));
      const wet = smooth(clamp(0.24 + 1.54 * rain - 0.56 * a - 0.59 * crown - tuft * 0.42));
      const glint = smooth(clamp((grit + fine - 0.32) * 3));
      const tone =
        19 * a +
        24 * clod +
        22 * b +
        21 * grit +
        26 * fine +
        20 * glint -
        24 * wet -
        13 * fissure +
        7 * tuft;
      rgba[j] = byte(103 - 24 * tuft + tone);
      rgba[j + 1] = byte(83 + 4 * tuft + tone * 0.97);
      rgba[j + 2] = byte(65 - 19 * tuft + tone * 0.8 + wet * 4);
      rgba[j + 3] = orm[j + 3] = 255;
      orm[j] = byte(248 - 28 * fissure - 13 * tuft + 12 * fine);
      orm[j + 1] = byte(187 + 27 * tuft - 108 * wet + 21 * b + 16 * fine);
      bed[i] =
        16 * a +
        7 * tuft +
        9 * soil +
        (5 * clod + 3.3 * b - 1.6 * fissure + 2 * grit + 1.5 * fine) * (1 - 0.65 * wet);
      grain[i] = 0.28 * b + 0.39 * grit + 0.33 * fine;
    }
  }

  function stamp(
    x: number,
    y: number,
    r: number,
    angle: number,
    cover: (i: number, u: number, v: number) => void
  ) {
    const c = Math.cos(angle),
      s = Math.sin(angle);
    for (let b = Math.floor((y - r) / pitch); b <= Math.floor((y + r) / pitch); b++) {
      for (let a = Math.floor((x - r) / pitch); a <= Math.floor((x + r) / pitch); a++) {
        const dx = (a + 0.5) * pitch - x,
          dy = (b + 0.5) * pitch - y;
        const i = (((b % n) + n) % n) * n + (((a % n) + n) % n);
        cover(i, c * dx + s * dy, c * dy - s * dx);
      }
    }
  }
  function layer(
    i: number,
    f: number,
    rise: number,
    rough: number,
    red: number,
    green: number,
    blue: number
  ) {
    const j = 4 * i;
    bed[i] += f * rise;
    rgba[j] = byte(mix(rgba[j], red, f));
    rgba[j + 1] = byte(mix(rgba[j + 1], green, f));
    rgba[j + 2] = byte(mix(rgba[j + 2], blue, f));
    orm[j] = byte(mix(orm[j], 248, f));
    orm[j + 1] = byte(mix(orm[j + 1], rough, f));
  }

  // Scatter chips beside larger stones, with clipped corners and broken rims.
  for (let k = 0; k < 137; k++) {
    const x = random() * period,
      y = random() * period,
      count = 2 + random() * 12;
    const radius = 13 + random() * 27,
      flag = 0.4 + random() * 0.37;
    for (let q = 0; q < count; q++) {
      const r = q ? 3 + random() ** 2 * 9 : radius,
        w = r * flag;
      const spread = q ? radius * (1.4 + 5 * random()) : 0;
      const a = random() * Math.PI * 2,
        t = random() - 0.5;
      const hue = 94 + random() * 44,
        grey = random();
      stamp(
        x + spread * Math.cos(a),
        y + spread * Math.sin(a),
        r * 1.53,
        random() * Math.PI,
        (i, u, v) => {
          const p = u / r + 0.28 * (v / w) * t,
            h = v / w;
          const edge =
            (1 -
              Math.max(
                Math.abs(p) + h * 0.24,
                Math.abs(h) - p * t * 0.51,
                Math.abs(0.73 * p + 0.68 * h) - t * 0.17,
                Math.abs(0.61 * p - 0.78 * h) + t * 0.24
              ) +
              0.24 * grain[i]) *
            w;
          const f = clamp(0.5 + edge / pitch);
          if (!f) return;
          const lip = smooth(clamp(edge / (w * 0.51 + 1)));
          const value = hue + 36 * grain[i] + 9 * p * t - 16 * (1 - lip);
          layer(
            i,
            f,
            (0.09 + 0.23 * lip + 0.094 * t * h) * w,
            112 + 26 * lip + 26 * t,
            value,
            value - 18 + grey * 14,
            value - 33 + grey * 28
          );
        }
      );
    }
  }

  for (let k = 0; k < 21; k++) {
    let px = random() * period,
      py = random() * period,
      a = Math.PI * 2 * random();
    for (let q = 0; q < 4; q++) {
      const r = 9 + random() * 19,
        dx = Math.cos(a) * r,
        dy = Math.sin(a) * r;
      stamp(px + dx, py + dy, r + 6, a, (i, u, v) => {
        const f = clamp(
          0.5 + (3.5 - 0.69 * q - Math.hypot(Math.max(0, Math.abs(u) - r), v)) / pitch
        );
        if (!f) return;
        const t = 32 * grain[i];
        layer(i, f, 4 - q * 0.74, 148, 75 + t, 56 + t, 39 + t);
      });
      px += 2 * dx;
      py += 2 * dy;
      a += (random() - 0.5) * 0.87;
    }
  }

  // A folded blade, raised midrib and alternating fine secondary veins.
  for (let k = 0; k < 37; k++) {
    const x = random() * period,
      y = random() * period;
    const length = 24 + random() * 36,
      width = length * (0.28 + 0.19 * random());
    const curl = random() - 0.5,
      tone = 98 + random() * 51;
    stamp(x, y, length * 1.26, Math.PI * 2 * random(), (i, u, v) => {
      const s = u / length;
      if (s < -1.22) return;
      if (s < -1) {
        const stalk = clamp(0.5 + (1.38 - Math.abs(v - 0.16 * (u + length))) / pitch);
        if (stalk > 0) layer(i, stalk, 1.8, 153, tone, 0.67 * tone, 0.38 * tone);
        return;
      }
      if (s >= 1) return;
      const lobe = (1 - s * s) * (1 - s * 0.23);
      const axis = v - width * curl * lobe;
      const edge = width * lobe * (1 + 0.27 * grain[i]) - Math.abs(axis);
      const f = clamp(0.5 + edge / pitch);
      if (!f) return;
      const side = Math.abs(axis / width);
      const rib = clamp(1 - Math.abs(axis) / 2.3);
      const vein = clamp(5 * Math.cos((s - side * 0.27 + Math.sign(axis) * 0.054) * 20) - 4);
      const b = tone + 41 * grain[i] + 24 * rib + 14 * vein - 15 * side;
      layer(
        i,
        f,
        2.4 + 1.8 * rib + 4 * side * side + 3 * s * s,
        133 + 33 * side,
        b,
        0.65 * b + 11 * curl,
        0.395 * b
      );
    });
  }

  // Derive the bevel normal and local occlusion from the same relief. Read
  // wrapped neighbours on both axes and scale derivatives by physical pitch.
  for (let i = 0; i < bed.length; i++) {
    const j = 4 * i;
    const l = bed[i % n ? i - 1 : i + n - 1],
      r = bed[(i + 1) % n ? i + 1 : i - n + 1];
    const t = bed[(i + bed.length - n) % bed.length],
      b = bed[(i + n) % bed.length];
    const dx = (l - r) / (pitch * 2),
      dy = (t - b) / (pitch * 2);
    const gain = 127.5 / Math.sqrt(1 + dx * dx + dy * dy);
    normal[j] = byte(127.5 + dx * gain);
    normal[j + 1] = byte(127.5 + dy * gain);
    normal[j + 2] = byte(127.5 + gain);
    normal[j + 3] = 255;
    const cavity = l + r + t + b - 4 * bed[i];
    orm[j] = byte(orm[j] - 77 * clamp(cavity / (pitch * 2.7)));
  }
  return { width: n, height: n, rgba, normal, orm };
}
