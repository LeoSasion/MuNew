// Metres, Y up. All three habits use one opaque atlas and vertex tints in
// linear space. The last chart is reserved for opaque woody stems.
export const BARK_U = 0.728;
type V = [number, number, number];
type Habit = 'bush' | 'rosette' | 'tuft';
const tau = Math.PI * 2;
const move = (p: V, d: V, s = 1): V => [p[0] + d[0] * s, p[1] + d[1] * s, p[2] + d[2] * s];
const cross = (a: V, b: V): V => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const unit = (a: V): V => {
  const k = 1 / Math.hypot(...a);
  return [a[0] * k, a[1] * k, a[2] * k];
};
const radial = (a: number, d: number, y: number): V => [d * Math.cos(a), y, d * Math.sin(a)];
const clamp = (x: number) => Math.max(0, Math.min(1, x));

function stream(seed: number) {
  let state = seed | 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let h = Math.imul(state ^ (state >>> 15), 1 | state);
    h ^= h + Math.imul(h ^ (h >>> 7), 61 | h);
    return ((h ^ (h >>> 14)) >>> 0) / 4294967296;
  };
}

export function bramble(seed: number, habit: Habit) {
  const rnd = stream(seed);
  const positions: number[] = [],
    normals: number[] = [],
    uvs: number[] = [],
    colours: number[] = [],
    indices: number[] = [];
  const vertex = (p: V, n: V, u: number, v: number, c: V, t: number) => {
    positions.push(...p);
    normals.push(...n);
    uvs.push(u, v);
    colours.push(clamp(c[0] * t), clamp(c[1] * t), clamp(c[2] * t), 1);
    return positions.length / 3 - 1;
  };
  const skew = rnd() * tau,
    lean = radial(skew, 0.013 + rnd() * 0.042, 0);
  const drought = 0.06 + 0.21 * rnd(),
    blade = habit === 'tuft';

  function stem(p: V, q: V, r: number, end: number, count: number) {
    const axis = unit(move(q, p, -1));
    const a = unit(cross(axis, Math.abs(axis[0]) > 0.85 ? [0, 0, 1] : [1, 0, 0])),
      b = cross(axis, a);
    const shade = 0.66 + 0.34 * rnd(),
      wood: V = [1, 0.97, 0.84];
    for (let j = 0; j <= count; j++) {
      const t = j / count,
        u = 0.763 + 0.216 * t;
      const n = move(move([0, 0, 0], a, Math.cos(t * tau)), b, Math.sin(t * tau));
      const i = vertex(move(p, n, r), n, u, 0.05, wood, shade * 0.84);
      vertex(move(q, n, end), n, u, 0.95, wood, shade);
      if (j) indices.push(i - 2, i, i - 1, i - 1, i, i + 1);
    }
  }

  // A twisted, cupped lamina on a bowed midrib. The normal at the edge
  // follows the fold while the centre vein keeps the mean normal.
  function leaf(
    p: V,
    angle: number,
    reach: number,
    rise: number,
    arch: number,
    half: number,
    age: number
  ) {
    const along = radial(angle, 1, 0),
      across = radial(angle + Math.PI / 2, 1, 0);
    const cant = (rnd() - 0.5) * 1.42,
      twist = (rnd() - 0.5) * 1.13;
    const warp = half * (rnd() - 0.5) * 1.16;
    const dry = rnd() < drought * age,
      young = 1 - age;
    // Emerging leaves can have bronze tips, but the deep rust belongs
    // to old outer leaves. Keep the seed sequence and silhouette intact.
    const c: V = dry
      ? habit === 'rosette'
        ? [0.91 + 0.09 * age, 0.54 + 0.61 * young, 0.37 + 0.49 * young]
        : [1, 0.54, 0.37]
      : [0.66 + young * 0.41, 0.82 + 0.22 * rnd(), 0.68 + age * 0.25];
    const value = (0.69 + 0.31 * rnd()) * (1 - 0.18 * age);
    const midU = blade ? 0.632 : 0.262,
      du = blade ? 0.06 : 0.224;
    const steps = habit === 'rosette' ? 7 : 4;
    let prev = 0;
    for (let j = 0; j <= steps; j++) {
      const t = j / steps,
        lift = 4 * t * (1 - t);
      const center = move(
        move(move(p, along, reach * t), across, warp * lift),
        [0, 1, 0],
        t * rise + arch * lift
      );
      const tangent = unit(
        move(radial(angle, reach, rise + arch * (4 - 8 * t)), across, warp * (4 - 8 * t))
      );
      const turn = cant + twist * t;
      const edge = unit(
        move(move([0, 0, 0], across, Math.cos(turn)), cross(across, tangent), Math.sin(turn))
      );
      const face = unit(cross(edge, tangent));
      const tone =
        value *
        (habit === 'rosette' ? 0.37 + 0.6 * t + 0.18 * lift : 0.63 + 0.34 * t + 0.15 * lift);
      const v = 0.049 + 0.902 * t;
      if (j === 0 || j === steps) {
        const tip = vertex(center, face, midU, v, c, tone);
        if (j) indices.push(prev, prev + 1, tip, prev + 1, prev + 2, tip);
        prev = tip;
        continue;
      }
      const width = half * (blade ? (1 - t) * 1.17 : Math.pow(lift, 0.78) * (1.08 - 0.19 * t));
      const cup = (0.16 + 0.1 * lift) * (blade ? 1.33 : 1);
      const start = positions.length / 3;
      for (const sign of [-1, 0, 1]) {
        const point = move(move(center, edge, width * sign), face, width * Math.abs(sign) * cup);
        const normal = unit(move(face, edge, -sign * cup * 1.29));
        vertex(point, normal, midU + du * sign, v, c, tone * (sign === 0 ? 1 : 0.96));
      }
      if (j === 1) indices.push(prev, start + 1, start, prev, start + 2, start + 1);
      else
        for (let k = 0; k < 2; k++) {
          const i = prev + k;
          indices.push(i, i + 1, i + 3, i + 1, i + 4, i + 3);
        }
      prev = start;
    }
  }

  if (habit === 'bush') {
    // Vary the heights of the main shoots and let some old laterals
    // end in bare twigs. Leaves attach directly to each live axis.
    function spray(p: V, q: V, heading: number, n: number) {
      const d = move(q, p, -1);
      const phase = rnd() * tau;
      for (let i = 0; i < n; i++) {
        const t = 0.08 + (0.91 * (i + 0.4 * rnd())) / n;
        const root = move(p, d, t),
          a = heading + phase + i * 2.4 + 0.5 * rnd();
        const age = 1 - t;
        const length = (0.073 + 0.068 * rnd()) * (1 - 0.32 * t * t);
        const reach = length * (0.74 + 0.25 * rnd());
        const rise = length * (0.12 + 0.62 * rnd() + 0.48 * t - 0.48 * age);
        leaf(root, a, reach, rise, 0.013 + 0.016 * rnd(), length * (0.17 + 0.098 * rnd()), age);
      }
    }
    // Upright canes, an open arch, and a low spreading stool. Keep the
    // windward side short and turn the older outer shoots back to the soil.
    const form = Math.abs(seed | 0) % 3;
    const crown = 6 + form;
    const height = [0.593, 0.51, 0.422][form];
    const span = [0.292, 0.365, 0.394][form];
    for (let i = 0; i < crown; i++) {
      const a = skew + 2.4 * i + 0.68 * rnd(),
        spread = Math.sqrt(i / (crown - 1)),
        outward = span * spread * (0.8 + 0.2 * rnd()),
        rise = height * (1 - spread * (0.33 + 0.26 * rnd() - 0.15 * Math.cos(a - skew)));
      const p = radial(a, 0.012 + 0.044 * rnd(), -0.027);
      const turn = (rnd() - 0.5) * 1.31;
      const elbow = radial(a - turn, outward * 0.34 + 0.032, rise * (0.19 + rnd() * 0.17));
      const bow = (form === 0 ? 0.026 : 0.113) * spread;
      const shoulder = radial(a + turn * 0.36, 0.72 * outward + 0.013, 0.69 * rise + bow);
      const top = move(radial(a, outward + 0.022, rise), lean);
      const base = 0.006 + 0.005 * rnd();
      stem(p, elbow, base, base * 0.78, 6);
      stem(elbow, shoulder, base * 0.81, 0.004, 5);
      stem(shoulder, top, 0.0043, 0.0013, 4);
      spray(shoulder, top, a, 9 + Math.floor(4 * rnd()));
      const branches = 2 + Math.floor(2.65 * rnd());
      const hand = rnd() < 0.5 ? -1 : 1;
      for (let k = 0; k < branches; k++) {
        const side = a + hand * (k % 2 ? -1 : 1) * (0.58 + 1.19 * rnd());
        const from = move(elbow, move(shoulder, elbow, -1), (k + 0.17 + 0.64 * rnd()) / branches);
        const lift = 0.048 + 0.108 * rnd() - form * spread * 0.036;
        const tip = move(from, radial(side, 0.096 + 0.087 * rnd(), lift));
        stem(from, tip, 0.0042, 0.0013, 4);
        if (k > 0 || rnd() > 0.1) spray(from, tip, side, 7 + Math.floor(3 * rnd()));
        const fork = move(from, move(tip, from, -1), 0.52);
        const spur = move(
          fork,
          radial(side + hand * 1.33, 0.044 + 0.05 * rnd(), 0.03 + 0.051 * rnd())
        );
        stem(fork, spur, 0.0025, 0.001, 4);
        if (rnd() > 0.48) spray(fork, spur, side, 4);
      }
    }
  } else {
    const count = blade ? 21 + Math.floor(8 * rnd()) : 13 + Math.floor(5 * rnd());
    for (let i = 0; i < count; i++) {
      const a = skew + i * 2.4 + 0.61 * rnd(),
        age = Math.sqrt((i + 0.3) / count);
      const p = radial(a, (blade ? 0.034 : 0.018) * rnd(), -0.018 - 0.018 * rnd());
      const d = move(
        radial(a, (blade ? 0.018 : 0.024) + age * (blade ? 0.103 : 0.22), 0),
        lean,
        blade ? 1 : 0.41
      );
      const rise =
        (blade ? 0.37 : 0.324) * (0.75 + 0.29 * rnd()) * (1 - (blade ? 0.58 : 0.82) * age * age);
      leaf(
        p,
        Math.atan2(d[2], d[0]),
        Math.max(0.026, Math.hypot(...d)),
        rise,
        (0.034 + 0.073 * rnd()) * age,
        blade ? 0.004 + 0.006 * rnd() : 0.028 + 0.033 * rnd(),
        age
      );
    }
  }

  // A bound on the *whole* plant lets the scatterer test door clearance
  // once. Scale uniformly so the normals and leaf angles stay unchanged.
  const [radius, height] = habit === 'bush' ? [0.5, 0.7] : blade ? [0.18, 0.38] : [0.27, 0.32];
  let extent = 1;
  for (let i = 0; i < positions.length; i += 3) {
    extent = Math.max(
      extent,
      positions[i + 1] / height,
      Math.hypot(positions[i], positions[i + 2]) / radius
    );
  }
  if (extent > 1) for (let i = 0; i < positions.length; i++) positions[i] /= extent;
  return { positions, normals, uvs, colours, indices };
}

// Separate charts leave room for filtering. The centre vein and lateral
// ribs affect both pigment and tangent-space relief. No baked highlights.
export function brambleMaps(n = 256, thin = false) {
  if (!Number.isInteger(n) || n < 16 || n > 2048) throw RangeError('Invalid bramble atlas size');
  const rgba = new Uint8Array(4 * n * n),
    normal = new Uint8Array(rgba.length),
    orm = new Uint8Array(rgba.length);
  const relief = new Float32Array(n * n);
  const scatter = thin ? new Uint8Array(rgba.length) : undefined;
  const random = stream(48521);
  const channel = (v: number) => Math.round(255 * clamp(v / 255));
  const line = (x: number, k: number) => Math.exp(-k * x * x);
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      const u = (x + 0.5) / n,
        v = (y + 0.5) / n,
        i = x + n * y,
        j = i * 4;
      const fleck = random() - 0.5;
      const vein = Math.sin(67 * u + 3 * Math.sin(23 * v) + Math.cos(13 * v));
      const grain =
        0.25 * Math.sin(171 * u + 52 * v) + 0.4 * vein + 0.35 * Math.sin(51 * v - 24 * u);
      let r: number, g: number, b: number, ao: number, rough: number;
      if (u >= BARK_U) {
        const knot = Math.sin(164 * u + 1.2 * vein + 0.4 * Math.sin(57 * v));
        const bark = 0.76 + 0.18 * knot + 0.21 * grain + 0.27 * fleck;
        r = 111 * bark;
        g = 82 * bark;
        b = 57 * bark;
        ao = 218 + 28 * bark;
        rough = 201 + 25 * grain;
        relief[i] = 0.55 * knot + 0.76 * grain + 0.31 * fleck;
      } else {
        const blade = u > 0.535;
        const distance = Math.abs(blade ? (u - 0.632) / 0.06 : (u - 0.262) / 0.224);
        const mid = line(distance, blade ? 63 : 470);
        const wave = blade
          ? u * 103 + 0.14 * grain
          : v * 7.5 - 1.35 * distance + 0.34 * distance ** 2 + 0.045 * grain;
        const rib = line(wave - Math.round(wave), blade ? 29 : 117);
        // Preserve the fine rib pattern under a warm key without making
        // the whole lamina yellow or polishing it like the wet ground.
        const tissue =
          0.82 + 0.13 * grain + 0.13 * fleck + 0.11 * v + (blade ? 0.066 : 0.092) * rib;
        const rust = clamp((grain + 0.58 * fleck + 0.38 * distance - 0.87) * 2.4);
        r = (blade ? 148 : 111) * tissue + 33 * mid + 33 * rust;
        g = (blade ? 158 : 144) * tissue + 20 * mid - 23 * rust;
        b = (blade ? 77 : 78) * tissue + 12 * mid - 8 * rust;
        ao = 201 + 49 * clamp(v * 2.2) - 11 * mid;
        rough = (blade ? 164 : 153) + 27 * grain + 42 * rust + 24 * mid;
        // The midrib and basal tissue are thicker than the leaf margin.
        // Bark has zero scattering, even though the charts share a model.
        if (scatter) {
          const tissue = clamp(
            0.55 * mid + 0.19 * rib + 0.16 * (1 - v) + 0.1 * (1 - clamp(distance))
          );
          scatter[j] = channel(241 - 163 * tissue - 34 * rust);
          scatter[j + 1] = channel(62 + 193 * tissue);
        }
        relief[i] = 0.72 * mid + 0.28 * rib + 0.17 * grain + 0.098 * fleck;
      }
      if (scatter) scatter[j + 3] = 255;
      rgba[j] = channel(r);
      rgba[j + 1] = channel(g);
      rgba[j + 2] = channel(b);
      rgba[j + 3] = 255;
      orm[j] = channel(ao);
      orm[j + 1] = channel(rough);
      orm[j + 3] = 255;
    }
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      const i = x + y * n,
        j = i * 4,
        gain = n / 512;
      const dx = (relief[x ? i - 1 : i] - relief[x + 1 < n ? i + 1 : i]) * gain;
      const dy = (relief[y ? i - n : i] - relief[y + 1 < n ? i + n : i]) * gain;
      const scale = 127.5 / Math.hypot(dx, dy, 1);
      normal[j] = channel(127.5 + dx * scale);
      normal[j + 1] = channel(127.5 + dy * scale);
      normal[j + 2] = channel(127.5 + scale);
      normal[j + 3] = 255;
    }
  return { width: n, height: n, rgba, normal, orm, scatter };
}
