import type { Draw, RayStage } from './pipeline';
import { image } from './pipeline';
import type { Point } from './joinery';
import { proportions, drop } from './proportion';

const stride = 108 * 3;
const turn = 2 * Math.PI;

// The 36-triangle S6 bottle is used outside as well. Select only complete,
// independent instances already seated by proportions() on a known surface.
export function vessel(draw: Draw, start: number) {
  const p = draw.positions,
    s = draw.surface;
  if (
    draw.name !== 'bottle' ||
    !s ||
    s.character ||
    s.emissive ||
    s.blended ||
    s.alpha !== 1 ||
    p.length % stride ||
    draw.indices.length * 3 !== p.length ||
    start % stride ||
    start < 0 ||
    start + stride > p.length
  )
    return;
  let x0 = Infinity,
    x1 = -Infinity,
    z0 = Infinity,
    z1 = -Infinity,
    y = Infinity,
    top = -Infinity;
  for (let j = start; j < start + stride; j += 3) {
    const i = draw.indices[j / 3] * 3;
    if (i < start || i >= start + stride) return;
    x0 = Math.min(x0, p[j]);
    x1 = Math.max(x1, p[j]);
    z0 = Math.min(z0, p[j + 2]);
    z1 = Math.max(z1, p[j + 2]);
    y = Math.min(y, p[j + 1]);
    top = Math.max(top, p[j + 1]);
  }
  const x = (x0 + x1) / 2,
    z = (z0 + z1) / 2,
    h = top - y,
    r = (x1 - x0 + z1 - z0) * 0.25;
  if (!(
    x > 120.93 &&
    x < 129.08 &&
    z > -137.04 &&
    z < -120.93 &&
    h > 0.254 &&
    h < 0.35 &&
    r > 0.03 &&
    r < 0.085
  ))
    return;
  const base =
    z < -136
      ? y > 3
        ? 3.358
        : 2.298
      : z < -134
        ? 2.704
        : x < 122.5 && z < -129
          ? 2.556 - drop
          : x > 126.8 && z > -129 && z < -127
            ? 2.6 - drop
            : 0;
  if (base && Math.abs(y - base) < 0.0001) return { x, y, z, h, r };
}

// Two letterpress labels sharing one tile. The top of the texture is a
// neutral swatch strip for the glass, beeswax, foil and stopper vertices.
export function seals() {
  const n = 256,
    color = new Uint8ClampedArray(n * n * 4),
    orm = new Uint8Array(n * n * 4);
  let seed = 987;
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const k = (j * n + i) * 4;
      if (j < 48) {
        color.set([255, 255, 255, 255], k);
        const kind = j >> 4;
        orm.set([255, [52, 163, 86][kind], [36, 0, 197][kind], 255], k);
        continue;
      }
      const x = ((i % 128) + 0.5) / 64 - 1,
        y = (j - 152 + 0.5) / 104,
        u = Math.abs(x),
        v = Math.abs(y),
        burgundy = i >= 128,
        a = Math.atan2(y, x),
        d = Math.hypot(x, 1.43 * y),
        frame = Math.max(u, v, 0.625 * (u + v)),
        sun = 0.278 + 0.156 * Math.pow(Math.cos(4 * a), 6);
      const rim = (frame > 0.82 && frame < 0.89) || (frame > 0.714 && frame < 0.738);
      const vine = Math.abs(v - 0.631 - 0.026 * Math.cos(8 * Math.PI * x)) < 0.011 && u < 0.57;
      const mint =
        Math.abs(d - 0.523) < 0.029 ||
        Math.abs(d - 0.586) < 0.012 ||
        vine ||
        rim ||
        (d < sun && d > 0.119) ||
        (Math.abs(v - 0.507) < 0.028 && u < 0.317);
      const ink = d < 0.604 || v > 0.76 || u > 0.919;
      const c = mint ? [231, 175, 76] : ink !== burgundy ? [84, 21, 21] : [218, 180, 116];
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      const fibre = (seed / 4294967296 - 0.5) * 24 + Math.sin(y * 91 + Math.cos(14 * x)) * 3;
      for (let ch = 0; ch < 3; ch++) color[k + ch] = c[ch] + fibre;
      color[k + 3] = 255;
      orm.set([255, mint ? 86 : 197, mint ? 199 : 0, 255], k);
    }
  return { n, color: new Uint8Array(color.buffer), orm };
}

type Bottle = NonNullable<ReturnType<typeof vessel>>;
type Slot = {
  start: number;
  body: number;
  neck: number;
  end: { body: number; neck: number };
  at: Bottle;
};
const geometry = () => ({
  positions: [] as number[],
  normals: [] as number[],
  uvs: [] as number[],
  indices: [] as number[],
  colours: [] as number[],
});
type Batch = ReturnType<typeof geometry>;
type Profile = [number, number, number?][];

// Each ring has a height fraction, a radius fraction and an optional
// transmission tint. The last wedge connects to the first to avoid split highlights.
function blow(body: Batch, neck: Batch, { x, y, z, h, r }: Bottle) {
  const tall = h > 0.318,
    stock = z < -136,
    sides = stock ? 14 : 24,
    variant = Math.sin(x * 30 + z * 19),
    wine = tall || variant < -0.68,
    heading = (stock ? 0.14 : 0.45) + 0.45 * variant,
    glass: Point = wine ? [0.013, 0.082, 0.047] : [0.174, 0.044, 0.009],
    gold: Point = [0.63, 0.367, 0.091],
    red: Point = [0.362, 0.009, 0.013],
    cork: Point = [0.384, 0.194, 0.074];
  const lip = 0.015 / r;
  function lathe(g: Batch, profile: Profile, c: Point, swatch = 0) {
    let prev = g.positions.length / 3;
    for (let j = 0; j < profile.length; j++) {
      const [a, b, f = 1] = profile[j],
        [p, q] = profile[Math.max(j - 1, 0)],
        [s, t] = profile[Math.min(j + 1, profile.length - 1)];
      const nr = (s - p) * h,
        ny = (q - t) * r,
        len = Math.hypot(nr, ny);
      for (let k = 0; k < sides; k++) {
        const angle = (turn * k) / sides,
          sine = Math.sin(angle),
          cos = Math.cos(angle);
        g.positions.push(x + b * r * sine, y + a * h, z + b * r * cos);
        g.normals.push((nr * sine) / len, ny / len, (nr * cos) / len);
        g.colours.push(c[0] * f, c[1] * f, c[2] * f, 1);
        // Even solid swatches need a full-rank UV basis. A single UV
        // collapses the tangent frame and can turn specular into white fire.
        // Keep four texels of padding to the next coating at each end.
        g.uvs.push(
          (116 + (24 * k) / sides) / 256,
          (swatch * 16 + 4 + (8 * j) / (profile.length - 1)) / 256
        );
        if (!j) continue;
        const end = prev + k,
          next = prev + ((k + 1) % sides);
        if (q > 0) g.indices.push(end - sides, next - sides, next);
        if (b > 0) g.indices.push(end - sides, next, end);
      }
      prev += sides;
    }
  }
  const shoulder = tall ? 0.58 : 0.505;
  // Thick base, gathering ring, straight sides, rounded shoulder and meniscus.
  lathe(
    body,
    [
      [0, 0, 0.1],
      [0, 0.83, 0.15],
      [0.006, 0.92, 0.3],
      [0.019, 0.98, 1.26],
      [0.038, 1, 1.64],
      [0.053, 1, 0.66],
      [0.081, 1, 0.36],
      [shoulder - 0.015, 1, 0.43],
      [shoulder, 0.99, 0.66],
      [shoulder + 0.041, 0.934, 0.81],
      [0.691, lip + 0.14, 1.29],
      [0.712, lip + 0.047, 1.71],
      [0.73, lip, 0.39],
      [0.734, 0.83 * lip, 1.58],
      [0.731, 0, 0.31],
    ],
    glass
  );
  // Vary the absorption at the shoulder, empty collar and thick lip.
  // Keep depth testing and specular response through the entire neck.
  // Use tinted highlights on dense glass rather than a second alpha pass.
  lathe(
    neck,
    [
      [0.729, lip, 0.55],
      [0.784, 0.997 * lip, 1.15],
      [0.919, 0.913 * lip, 0.76],
      [0.936, lip, 0.55],
    ],
    glass.map((v) => v * 1.37) as Point
  );
  lathe(
    body,
    [
      [0.907, lip * 0.954],
      [0.91, lip * 1.02],
      [0.918, lip * 1.02],
      [0.921, lip * 0.965],
    ],
    gold,
    2
  );
  lathe(
    body,
    [
      [0.931, 0.98 * lip],
      [0.934, 1.19 * lip],
      [0.945, 1.24 * lip],
      [0.958, 1.225 * lip],
      [0.966, 1.063 * lip],
      [0.966, 0.674 * lip],
    ],
    glass
  );
  lathe(
    body,
    [
      [0.934, 0],
      [0.934, lip * 0.711],
      [0.976, 0.77 * lip],
      [0.99, 0.76 * lip],
      [0.995, 0.64 * lip],
      [0.995, 0],
    ],
    cork,
    1
  );
  if (wine)
    lathe(
      body,
      [
        [0.943, 1.222 * lip],
        [0.95, 1.27 * lip],
        [0.988, 1.235 * lip],
        [1, 1.02 * lip],
        [1, 0],
      ],
      red,
      1
    );

  // Conforming label with foil die line, raised 1.1 mm above the glass.
  const arc = stock ? 8 : 14,
    width = wine ? 1.08 : 1.17,
    mid = shoulder * 0.53;
  const start = body.positions.length / 3;
  for (let j = 0; j <= arc; j++) {
    const u = j / arc,
      angle = heading + (u - 0.5) * width * 2,
      dx = Math.sin(angle),
      dz = Math.cos(angle);
    for (const sign of [-1, 1]) {
      const cut = Math.max(0, Math.abs(2 * u - 1) - 0.7) * 0.72;
      const offset = 0.141 * (1 - cut) * sign;
      body.positions.push(x + (r + 0.0011) * dx, y + (mid + offset) * h, z + (r + 0.0011) * dz);
      body.normals.push(dx, 0, dz);
      body.colours.push(1, 1, 1, 1);
      body.uvs.push((3 + u * 122 + (wine ? 0 : 128)) / 256, (152 + sign * (1 - cut) * 100) / 256);
    }
    const i = start + 2 * j;
    if (j) body.indices.push(i - 2, i, i + 1, i - 2, i + 1, i - 1);
  }
}

export async function vintage({ renderer: r, models }: RayStage, draws: Draw[]) {
  const body = geometry(),
    neck = geometry(),
    batches = new Map<number, Slot[]>();
  const hide = (i: number, d: Draw, slots: Slot[]) => {
    const p = d.positions.slice();
    for (const { start } of slots)
      for (let j = start + 3; j < start + stride; j += 3) p.copyWithin(j, start, start + 3);
    models[i]?.reshape(p, { normals: d.normals, uvs: d.uvs });
  };
  for (const [i, d] of draws.entries()) {
    if (d.name !== 'bottle') continue;
    // A foreign triangle referencing an interior vertex would collapse too.
    // Reject such a batch as a whole, including cross-links in the other direction.
    if (d.indices.some((v, k) => Math.floor(v / 108) !== Math.floor(k / 108))) continue;
    const slots: Slot[] = [];
    for (let j = 0; j < d.positions.length; j += stride) {
      const at = vessel(d, j);
      if (!at) continue;
      const begin = { body: body.positions.length, neck: neck.positions.length };
      blow(body, neck, at);
      slots.push({
        start: j,
        ...begin,
        end: { body: body.positions.length, neck: neck.positions.length },
        at,
      });
    }
    if (slots.length) {
      batches.set(i, slots);
      hide(i, d, slots);
    }
  }
  if (!batches.size) return () => {};
  const { n, color, orm } = seals();
  const glass = r.createMesh({
    name: 'Lorencia inn / reserve',
    ...body,
    material: { roughness: 1, metallic: 1 },
  });
  await glass.setTexture('surface', image(color, n, n));
  await glass.setTexture('surface', image(orm, n, n), 'surface');
  const empty = r.createMesh({
    name: 'Lorencia inn / necks',
    ...neck,
    material: { roughness: 0.215, metallic: 0.14 },
  });
  r.spawn(glass);
  r.spawn(empty);
  const points = Float32Array.from(body.positions),
    tops = Float32Array.from(neck.positions);
  return (i: number, raw: Draw) => {
    const slots = batches.get(i);
    if (!slots) return;
    // Motion synchronization can hide a single source part by collapsing
    // it. Never keep its replacement floating, or reuse a stale outdoor pose.
    const d = { ...raw, positions: proportions(raw) ?? raw.positions },
      active: Slot[] = [];
    for (const slot of slots) {
      const b = slot.at,
        next = vessel(d, slot.start);
      const visible =
        next !== undefined && Math.abs(next.h - b.h) < 1e-4 && Math.abs(next.r - b.r) < 1e-4;
      if (visible) active.push(slot);
      for (const key of ['body', 'neck'] as const) {
        const dest = key === 'body' ? points : tops,
          src = key === 'body' ? body.positions : neck.positions;
        const to = slot.end[key];
        for (let j = slot[key]; j < to; j += 3) {
          dest[j] = visible ? src[j] + next.x - b.x : b.x;
          dest[j + 1] = visible ? src[j + 1] + next.y - b.y : b.y;
          dest[j + 2] = visible ? src[j + 2] + next.z - b.z : b.z;
        }
      }
    }
    if (active.length) hide(i, d, active);
    glass.reshape(points);
    empty.reshape(tops);
  };
}
