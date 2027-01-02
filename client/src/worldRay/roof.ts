import type { Finish, Joinery, Point } from './joinery';
import { rand } from './material';

export type RoofFrame = (across: number, y: number, along: number) => Point;
export type SlateRoof = {
  // Vertical rise and horizontal run of one pitch in metres, then ridge length.
  run: number;
  rise: number;
  length: number;
  base: number;
  width: number;
  exposure: number;
  slate: Finish;
  timber: Finish;
  seam: Finish;
  // Number of staggered stone samples across and down the PBR atlas.
  columns: number;
  rows: number;
};

// One cut slate samples the interior of a single stone in the atlas. Its
// thickness and angle determine the shadow on the course below it.
export function pitch(b: Joinery, p: RoofFrame, r: SlateRoof, side: -1 | 1) {
  const { run, rise, length, base, slate, timber, columns, rows } = r;
  const span = Math.hypot(run, rise),
    cos = run / span,
    sin = rise / span;
  const count = Math.max(2, Math.round(length / r.width)),
    width = length / count;
  const courses = Math.ceil(span / r.exposure),
    step = span / courses;
  const at = (x: number, t: number, h: number) =>
    p(side * (run - t * cos + h * sin), base + t * sin + h * cos, side * (length * 0.5 - x));
  const [a, , c] = at(0, 0, 0);
  const seed = (Math.round(a * 83) ^ Math.round(c * 971)) | 0;
  // The deck seals the thin reveals, as well as the underside of the overhang.
  b.quad(timber, at(0, 0, 0), at(length, 0, 0), at(length, span, 0), at(0, span, 0));
  for (let k = 0; k < courses; k++) {
    const offset = k % 2 === 1 ? 0.5 : 0;
    const row = seed + k * 15331;
    const joint = (i: number) => width * (i - offset + 0.24 * (rand(row, i) - 0.5));
    for (let j = 0; j < count + (offset ? 1 : 0); j++) {
      const x0 = (j === 0 ? 0 : joint(j)) + 0.0026;
      const x1 = (j === count - 1 + 2 * offset ? length : joint(j + 1)) - 0.0026;
      const gap = x1 - x0;
      const pick = (s: number) => rand(row + s, j + 2 * s);
      const fall = k * step - (k === 0 ? 0.071 : 0.023) - 0.024 * pick(1);
      const cant = 0.032 * (pick(2) - 0.5);
      const tip = 0.035 + 0.018 * pick(3);
      const chip = 0.015 + 0.16 * pick(4) ** 3;
      const bite = pick(5) > 0.52 ? 0.017 + 0.041 * pick(6) : 0.005;
      const left = at(x0, fall + bite, tip);
      const corner = at(x0 + gap * chip, fall, tip);
      const right = at(x1, fall + cant, tip);
      const end = (k + 1) * step;
      const backLeft = at(x0, end, 0.001);
      const backRight = at(x1, end, 0.001);
      b.tri(slate, left, corner, backLeft);
      b.quad(slate, corner, right, backRight, backLeft);
      const v = Math.floor(pick(7) * rows);
      const u = Math.floor(pick(8) * columns) - 0.5 * (v & 1);
      const u0 = (u + 0.043) / columns,
        u1 = (u + 0.958) / columns,
        uc = u0 + (u1 - u0) * chip;
      const v0 = (v + 0.954) / rows,
        v1 = (v + 0.014) / rows;
      const uv = b.batches.get(slate)!.uvs;
      uv.splice(
        uv.length - 14,
        14,
        u0,
        v0 - ((v0 - v1) * bite) / step,
        uc,
        v0,
        u0,
        v1,
        uc,
        v0,
        u1,
        v0,
        u1,
        v1,
        u0,
        v1
      );
      const lowL = at(x0, fall + bite, 0.001),
        lowR = at(x1, fall + cant, 0.001),
        lowC = at(x0 + gap * chip, fall, 0.001);
      b.quad(slate, lowL, lowC, corner, left);
      b.quad(slate, lowC, lowR, right, corner);
      b.tri(slate, lowL, left, backLeft);
      b.tri(slate, lowR, backRight, right);
    }
  }
}

// Rounded capping with overlapping pieces and rolled joints. The outer
// edges land on the roof planes rather than floating at the ridge height.
export function ridge(b: Joinery, p: RoofFrame, r: SlateRoof, scale = 1) {
  const { run, rise, length, base, slate, seam } = r;
  const half = length * 0.5 + 0.071 * scale;
  const n = Math.ceil((2 * half) / (scale * 0.625)),
    step = (2 * half) / n;
  const outer = 0.215 * scale;
  const cross = [
    [outer, (-outer * rise) / run + 0.052 * scale],
    [0.12 * scale, 0.085 * scale],
    [0.065 * scale, 0.17 * scale],
    [-0.065 * scale, 0.17 * scale],
    [-0.12 * scale, 0.085 * scale],
    [-outer, (-outer * rise) / run + 0.052 * scale],
  ];
  for (let i = 0; i < n; i++) {
    const left = i * step - half,
      right = left + step;
    const pt = (j: number, d: number, extra: number) => {
      const [x, y] = cross[j];
      return p(x, base + rise + y + extra * scale, d);
    };
    for (let j = 1; j < cross.length; j++) {
      b.quad(
        slate,
        pt(j - 1, left, 0),
        pt(j, left, 0),
        pt(j, right, 0.028),
        pt(j - 1, right, 0.028)
      );
      b.quad(
        i % 3 === 1 ? seam : slate,
        pt(j - 1, right, 0.028),
        pt(j, right, 0.028),
        pt(j, right, -0.013),
        pt(j - 1, right, -0.013)
      );
    }
  }
}
