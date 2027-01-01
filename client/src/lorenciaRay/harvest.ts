import { Joinery, type Point } from './joinery';
import { drop, proportions } from './proportion';
import type { Draw, RayStage } from './pipeline';

const top = 2.516 - drop + 0.084;
const targets = [
  // S6 plate2 contains both the bowl and the grape mound. pot3 is its
  // crossed leaf card, also shared with an apple outside Lorencia's inn.
  ['plate2', 330, 127.309, -128.464, 2.607, 2.885],
  ['apple', 144, 127.276, -128.077, 2.598, 2.766],
  ['apple', 144, 127.154, -127.957, 2.592, 2.785],
  ['pot3', 12, 127.266, -128.237, 2.782, 2.87],
  ['pot3', 12, 127.215, -128.058, 2.727, 2.864],
] as const;

// Only recognise complete triangle lists with independent instance ranges.
function match(d: Draw) {
  const n = targets.find((t) => t[0] === d.name)?.[1],
    s = d.surface;
  const slots = new Map<number, number>();
  if (
    !n ||
    !s ||
    s.character ||
    s.blended ||
    s.emissive ||
    s.alpha !== 1 ||
    d.positions.length !== 3 * d.indices.length ||
    d.indices.length % n ||
    d.indices.some((a, i) => Math.floor(i / n) !== Math.floor(a / n))
  )
    return slots;
  const p = d.positions;
  for (let i = 0; i < p.length; i += 3 * n) {
    let l = Infinity,
      r = -Infinity,
      a = Infinity,
      b = -Infinity,
      lo = Infinity,
      hi = -Infinity;
    for (let k = i; k < i + n * 3; k += 3) {
      l = Math.min(l, p[k]);
      r = Math.max(r, p[k]);
      a = Math.min(a, p[k + 2]);
      b = Math.max(b, p[k + 2]);
      lo = Math.min(lo, p[k + 1]);
      hi = Math.max(hi, p[k + 1]);
    }
    const index = targets.findIndex(
      ([name, , x, z, y, h]) =>
        name === d.name &&
        Math.abs((l + r) / 2 - x) < 0.003 &&
        Math.abs((a + b) / 2 - z) < 0.003 &&
        Math.abs(lo - y + drop) < 0.003 &&
        Math.abs(hi - h + drop) < 0.003
    );
    if (index >= 0) slots.set(index, i);
  }
  return slots;
}

function produce(id: number) {
  const b = new Joinery();
  const colours: number[] = [];
  const [, , x, z] = targets[id];
  const base: Point = [x, top, z];
  function tint(color: Point, shade?: (h: number, angle: number) => number) {
    const batch = b.batches.get('ceramic')!;
    for (let k = (colours.length / 4) * 3; k < batch.positions.length; k += 3) {
      const v =
        shade?.(batch.positions[k + 1] - top, Math.atan2(batch.normals[k + 2], batch.normals[k])) ??
        1;
      colours.push(color[0] * v, color[1] * v, color[2] * v, 1);
    }
  }
  function stem(tip: Point, angle: number) {
    const [u, y, v] = tip;
    b.tube('ceramic', [u - 0.012, y - 0.048, v], tip, 0.0045, 0.0026, 6);
    tint([0.092, 0.041, 0.008]);
    const leaf = (d: number, w: number, h: number): Point => [
      u + Math.cos(angle) * d - Math.sin(angle) * w,
      y + h,
      v + Math.sin(angle) * d + Math.cos(angle) * w,
    ];
    for (const sign of [-1, 1]) {
      b.quad(
        'ceramic',
        tip,
        leaf(0.035, sign * 0.021, 0.006),
        leaf(0.078, 0, -0.019),
        leaf(0.041, 0, 0.013)
      );
      tint(sign === 1 ? [0.11, 0.23, 0.017] : [0.049, 0.135, 0.009]);
    }
  }
  if (!id) {
    b.lathe(
      'ceramic',
      base,
      [
        [0, 0.071],
        [0.008, 0.076],
        [0.018, 0.068],
        [0.023, 0.083],
        [0.058, 0.132],
        [0.084, 0.153],
        [0.094, 0.155],
        [0.1, 0.15],
        [0.096, 0.142],
        [0.072, 0.129],
        [0.04, 0.084],
      ],
      32
    );
    tint([0.45, 0.34, 0.203], (h) => 0.35 + (0.64 * h) / 0.1);
    for (const h of [0.071, 0.09]) {
      const r = h === 0.071 ? 0.144 : 0.155;
      b.lathe(
        'ceramic',
        base,
        [
          [h - 0.004, r - 0.004],
          [h, r + 0.002],
          [h + 0.004, r + 0.001],
        ],
        32,
        false
      );
      tint([0.056, 0.13, 0.133]);
    }
    // Staggered rings of berries around the vine, shading the contact side
    // of each fruit. One opaque vertex-coloured mesh for the entire dish.
    for (const [j, [count, radius, h]] of [
      [21, 0.109, 0.09],
      [20, 0.105, 0.118],
      [16, 0.085, 0.144],
      [12, 0.062, 0.167],
      [7, 0.035, 0.19],
      [1, 0, 0.201],
    ].entries()) {
      for (let i = 0; i < count; i++) {
        const angle = (2 * Math.PI * (i + 0.41 * j)) / count;
        const seed = 13.67 * i + 4.124 * j;
        const r = 0.0166 + 0.0018 * Math.cos(seed),
          d = radius + 0.003 * Math.sin(seed);
        const level = h + 0.004 * Math.sin(seed * 3);
        const c: Point = [x + d * Math.cos(angle), top + level, z + d * Math.sin(angle)];
        b.lathe(
          'ceramic',
          c,
          [
            [-1.09 * r, 0],
            [-0.78 * r, 0.76 * r],
            [0, r],
            [0.78 * r, 0.76 * r],
            [1.09 * r, 0],
          ],
          8,
          false
        );
        const blush = 0.5 + 0.5 * Math.cos(seed * 7);
        tint(
          [0.073 + 0.156 * blush, 0.019 + 0.018 * blush, 0.197 - 0.076 * blush],
          (y) => 0.7 + (0.34 * (y - level)) / r
        );
      }
    }
    stem([x + 0.021, top + 0.222, z], 1.8);
  } else {
    const r = id === 1 ? 0.051 : 0.055;
    b.lathe(
      'ceramic',
      base,
      [
        [0.003, 0],
        [0, 0.415 * r],
        [0.012, r * 0.75],
        [0.035, r * 0.98],
        [0.06, r],
        [0.08, 0.86 * r],
        [0.092, 0.595 * r],
        [0.095, 0.31 * r],
        [0.086, 0],
      ],
      24,
      false
    );
    tint(
      id === 1 ? [0.603, 0.044, 0.017] : [0.435, 0.015, 0.008],
      (y, a) =>
        (0.41 + 6.6 * y) * (0.92 + 0.09 * Math.sin(11 * a + y * 14) + 0.08 * Math.sin(4 * a))
    );
    stem([x + 0.012, top + 0.12, z], id === 1 ? -0.61 : 1.84);
  }
  return { ...b.batches.get('ceramic')!, colours };
}

export function harvest({ renderer, models }: RayStage, draws: Draw[]) {
  const groups = new Map<number, (d: Draw) => void>();
  const found = draws.map(match);
  const has = (i: number) => found.some((m) => m.has(i));
  for (const [i, slots] of found.entries()) {
    if (!has(0)) slots.delete(3);
    if (!has(1) || !has(2)) slots.delete(4);
    if (!slots.size) continue;
    const parts = [...slots.keys()].map((id) => {
      if (id >= 3) return { id };
      const mesh = renderer.createMesh({
        name: 'Lorencia inn / harvest ' + id,
        ...produce(id),
        material: { roughness: id ? 0.288 : 0.36, metallic: 0, doubleSided: true },
      });
      return { id, object: renderer.spawn(mesh) };
    });
    const sync = (d: Draw) => {
      const active = match(d);
      const p = d.positions.slice();
      for (const part of parts) {
        const start = active.get(part.id);
        if (part.object) part.object.visible = start !== undefined;
        if (start === undefined) continue;
        const end = start + 3 * targets[part.id][1];
        for (let k = start + 3; k < end; k += 3) p.copyWithin(k, start, start + 3);
      }
      models[i]?.reshape(p, { normals: d.normals, uvs: d.uvs });
    };
    groups.set(i, sync);
    sync(draws[i]);
  }
  return (i: number, raw: Draw) => {
    const sync = groups.get(i);
    if (sync) sync({ ...raw, positions: proportions(raw) ?? raw.positions });
  };
}
