import { type Wall } from './facade';
import { Joinery, type Point, type Finish } from './joinery';

// Short cylinders use the side chart only. The forged end disappears
// inside a second member, so the end fan would just overlap its surface.
export function pin(b: Joinery, m: Finish, p: Point, q: Point, r: number, n = 7) {
  b.tube(m, p, q, r, r, n, false);
}

function stud(b: Joinery, p: Wall, x: number, y: number, d: number) {
  b.tube('brass', p(x, y, d), p(x, y, d + 0.014), 0.019, 0.011, 7, false);
}

// Local Y runs up the planks and D points perpendicular to the panel.
// The same frame works for an upright door and an outward-tilted hatch.
export function boardHatch(b: Joinery, p: Wall, w: number, h: number) {
  const step = w / 6;
  for (let i = 0; i < 6; i++) {
    const x = (i - 2.5) * step;
    b.beam(i === 2 || i === 5 ? 'oak' : 'walnut', p(x, 0, 0), p(x, h, 0), step - 0.005, 0.064, [
      p(1, 0, 0)[0] - p(0, 0, 0)[0],
      0,
      p(1, 0, 0)[2] - p(0, 0, 0)[2],
    ]);
  }
  for (const y of [0.063, h - 0.063])
    b.beam('ebony', p(-w / 2, y, -0.045), p(w / 2, y, -0.045), 0.047, 0.067);
  for (const s of [-1, 1]) {
    const x = s * (w / 2 - 0.138);
    b.beam('iron', p(x, 0.041, 0.039), p(x, h, 0.039), 0.049, 0.015);
    pin(b, 'iron', p(x - 0.064, h, 0.045), p(x + 0.064, h, 0.045), 0.031, 9);
    for (const y of [0.083, 0.33, h - 0.075]) stud(b, p, x, y, 0.045);
    b.beam(
      'walnut',
      p(s * (w / 2 - 0.02), 0.168, -0.035),
      p(s * (w / 2 - 0.02), 0.37, -0.806),
      0.04,
      0.036
    );
  }
}

// Segmented oak leaves cut to the surveyed five-sided crown. The outer
// arch follows the source opening, leaving the original reveal exposed.
export function archedDoor(
  b: Joinery,
  p: Wall,
  w: number,
  h: number,
  pair: boolean,
  neck: number,
  drop: number
) {
  const radius = w * 0.5,
    spring = h - 0.42;
  const lintel = (x: number) => {
    const t = Math.abs(x);
    return (
      h - (t < neck ? (drop * t) / neck : drop + ((0.42 - drop) * (t - neck)) / (radius - neck))
    );
  };
  const arch = [-radius, -neck, 0, neck, radius];

  for (let i = 0; i < 12; i++) {
    const l = (i / 6 - 1) * radius + 0.0025,
      r = l + radius / 6 - 0.005;
    const z = 0.026 + 0.002 * Math.sin(4.56 * i);
    const m = i % 5 === 2 ? 'oak' : 'walnut';
    b.quad(m, p(l, 0, z), p(r, 0, z), p(r, lintel(r), z), p(l, lintel(l), z));
    for (const x of [l, r])
      b.quad('ebony', p(x, 0, z), p(x, lintel(x), z), p(x, lintel(x), 0), p(x, 0, 0));
  }
  for (let i = 1; i < arch.length; i++) {
    const l = arch[i - 1],
      r = arch[i];
    b.beam('ebony', p(l, lintel(l) - 0.03, 0.056), p(r, lintel(r) - 0.03, 0.056), 0.111, 0.088);
  }
  for (const s of [-1, 1]) {
    const x = (radius - 0.031) * s;
    b.beam('ebony', p(x, 0, 0.056), p(x, spring, 0.056), 0.083, 0.083);
    for (const y of [0.273, spring - 0.16]) {
      const end = s * (pair ? 0.134 : 0.069);
      b.beam('iron', p(x, y, 0.05), p(end, y, 0.05), 0.038, 0.074);
      for (const v of [-1, 1]) {
        const branch = p(end + 0.08 * s, y + 0.115 * v, 0.051);
        pin(b, 'iron', p(end + 0.241 * s, y, 0.051), branch, 0.018);
        stud(b, p, end + 0.08 * s, y + 0.115 * v, 0.061);
      }
      for (let i = 1; i <= 3; i++) stud(b, p, x - 0.146 * s * i, y, 0.069);
      b.tube('iron', p(x, y - 0.103, 0.101), p(x, y + 0.103, 0.101), 0.044, 0.044, 8);
    }
  }
  if (pair) b.beam('ebony', p(0, 0.01, 0.046), p(0, h - 0.049, 0.046), 0.032, 0.059);
  // A round grille is backed by black iron so the source pattern cannot
  // shine through, even when the camera looks parallel to the jamb.
  const ring = (x: number, y: number, r: number, d: number, m: Finish, width: number) => {
    const at = (i: number) =>
      p(x + r * Math.sin((i * Math.PI) / 10), y + r * Math.cos((i * Math.PI) / 10), d);
    for (let i = 0; i < 20; i++) pin(b, m, at(i), at(i + 1), width);
  };
  const y = spring - 0.484;
  b.tube('iron', p(0, y, 0.028), p(0, y, 0.086), 0.19, 0.185, 20);
  ring(0, y, 0.18, 0.092, 'brass', 0.018);
  for (const t of [-0.09, 0, 0.09]) {
    const v = Math.sqrt(0.165 ** 2 - t * t);
    pin(b, 'brass', p(t, y - v, 0.095), p(t, y + v, 0.095), 0.009);
  }
  for (const s of pair ? [-1, 1] : [1]) {
    const x = pair ? s * 0.119 : 0.39;
    b.tube('brass', p(x, 0.969, 0.028), p(x, 0.969, 0.075), 0.069, 0.038, 9);
    pin(b, 'iron', p(x, 0.97, 0.059), p(x, 0.97, 0.117), 0.022);
    ring(x, 0.895, 0.077, 0.103, 'brass', 0.014);
  }
  b.beam('iron', p(-radius, 0.059, 0.042), p(radius, 0.059, 0.042), 0.053, 0.111);
}

// Derive a local basis from each repeated S6 panel. A mixed batch must
// remain intact if *any* member has a different cut or plane.
export function hatchFrames(pos: Float32Array, indices: Uint32Array) {
  if (
    !pos.length ||
    pos.length % 90 ||
    indices.length * 3 !== pos.length ||
    indices.some((v, i) => v !== i)
  )
    return;
  const frames: { frame: Wall; w: number; h: number }[] = [];
  for (let i = 0; i < pos.length; i += 90) {
    const edge = (a: number, c: number): Point => [
      pos[i + c] - pos[i + a],
      pos[i + c + 1] - pos[i + a + 1],
      pos[i + c + 2] - pos[i + a + 2],
    ];
    const u = edge(0, 3),
      v = edge(3, 6);
    const w = Math.hypot(...u),
      h = Math.hypot(...v);
    if (!(
      w > 0.9 &&
      w < 0.93 &&
      h > 0.85 &&
      h < 0.89 &&
      Math.abs(u[1]) < 0.002 &&
      v[1] > 0.41 &&
      v[1] < 0.45
    ))
      return;
    const dot = (a: Point, c: Point) => a[0] * c[0] + a[1] * c[1] + a[2] * c[2];
    if (Math.abs(dot(u, v)) > 0.001) return;
    const n: Point = [
      (-u[2] * v[1]) / (w * h),
      (u[2] * v[0] - u[0] * v[2]) / (w * h),
      (u[0] * v[1]) / (w * h),
    ];
    if (n[1] < 0.84) return;
    for (let k = 0; k < 90; k += 3) {
      const t = edge(0, k),
        x = dot(t, u) / w,
        y = dot(t, v) / h,
        z = dot(t, n);
      if (!(
        Math.min(Math.abs(x), Math.abs(x - w)) < 0.004 &&
        Math.min(Math.abs(y), Math.abs(y - h)) < 0.004 &&
        Math.min(Math.abs(z), Math.abs(z + 0.096)) < 0.004
      ))
        return;
    }
    const frame: Wall = (x, y, z) => {
      const at = (k: number) =>
        pos[i + k] + u[k] * (0.5 + x / w) + (v[k] * y) / h + n[k] * (z - 0.039);
      return [at(0), at(1), at(2)];
    };
    frames.push({ frame, w, h });
  }
  return frames;
}

// Read the two rails and nine separately textured steps as a single unit.
// A partial capture or a different mesh layout keeps its original geometry.
export function ladderFrames(p: Float32Array) {
  if (!p.length || p.length % (234 * 3) || !p.every(Number.isFinite)) return;
  const ladders: { rails: [Point, Point][]; rungs: [Point, Point][] }[] = [];
  for (let k = 0; k < p.length; k += 234 * 3) {
    const bounds = (at: number, count: number) => {
      const lo: Point = [Infinity, Infinity, Infinity],
        hi: Point = [-Infinity, -Infinity, -Infinity];
      for (let i = 0; i < count; i++)
        for (let j = 0; j < 3; j++) {
          const v = p[k + 3 * (at + i) + j];
          lo[j] = Math.min(lo[j], v);
          hi[j] = Math.max(hi[j], v);
        }
      return { lo, hi };
    };
    const rails: [Point, Point][] = [];
    for (const j of [0, 198]) {
      const { lo, hi } = bounds(j, 36);
      const x = 0.5 * (lo[0] + hi[0]);
      if (Math.abs(hi[0] - lo[0] - 0.09) > 0.016 || Math.abs(hi[1] - lo[1] - 3.2) > 0.12) return;
      const end = (lower: boolean): Point => {
        const y = lower ? lo[1] : hi[1];
        let a = Infinity,
          c = -Infinity;
        for (let i = j; i < j + 36; i++) {
          const t = k + 3 * i;
          if (Math.abs(p[t + 1] - y) > 0.08) continue;
          a = Math.min(a, p[t + 2]);
          c = Math.max(c, p[t + 2]);
        }
        return [x, y, 0.5 * (a + c)];
      };
      const top = end(false),
        foot = end(true);
      if (Math.abs(top[2] - foot[2]) < 0.3 || Math.abs(top[2] - foot[2]) > 1.23) return;
      rails.push([foot, top]);
    }
    const x0 = rails[0][0][0],
      x1 = rails[1][0][0];
    if (Math.abs(Math.abs(x1 - x0) - 0.75) > 0.025) return;
    const rungs: [Point, Point][] = [];
    for (let i = 0; i < 9; i++) {
      const { lo, hi } = bounds(36 + i * 18, 18);
      const y = (lo[1] + hi[1]) / 2,
        z = (lo[2] + hi[2]) / 2;
      if (
        Math.abs(hi[0] - lo[0] - 0.65) > 0.03 ||
        Math.abs(hi[1] - lo[1] - 0.058) > 0.014 ||
        Math.abs(lo[0] + hi[0] - x0 - x1) > 0.018
      )
        return;
      for (const [a, c] of rails) {
        const t = (y - a[1]) / (c[1] - a[1]);
        if (Math.abs(t - (9 - i) / 10) > 0.04 || Math.abs(z - a[2] - t * (c[2] - a[2])) > 0.054)
          return;
      }
      rungs.push([
        [x0, y, z],
        [x1, y, z],
      ]);
    }
    ladders.push({ rails, rungs });
  }
  return ladders;
}
export function ladder(b: Joinery, frame: NonNullable<ReturnType<typeof ladderFrames>>[number]) {
  for (const [a, c] of frame.rails) {
    const point = (t: number): Point => [a[0], a[1] + (c[1] - a[1]) * t, a[2] + (c[2] - a[2]) * t];
    b.beam('walnut', a, c, 0.094, 0.106);
    for (const [lo, hi] of [
      [0, 0.056],
      [0.938, 0.969],
      [0.985, 1],
    ])
      b.beam('iron', point(lo), point(hi), 0.104, 0.116);
  }
  for (const [i, [a, c]] of frame.rungs.entries()) {
    b.beam(i % 3 ? 'oak' : 'walnut', a, c, 0.082, 0.052);
    for (const [x, y, z] of [a, c]) {
      const sign = x > Math.min(a[0], c[0]) ? 1 : -1;
      pin(b, 'iron', [x, y, z], [x + sign * 0.063, y, z], 0.022);
      b.tube('brass', [x + sign * 0.053, y, z], [x + sign * 0.069, y, z], 0.024, 0.017, 7, false);
    }
  }
}
