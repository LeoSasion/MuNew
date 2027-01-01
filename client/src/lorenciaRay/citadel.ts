import { rooflines } from './roofline';
import { leadedGlass } from '../worldRay/glass';
import type { MeshInput, Renderer } from 'raysynapse';
import type { Shot } from './capture';
import { Joinery, type Point, type Finish } from './joinery';
import { variation, slope } from './oak';
import { image } from './pipeline';

// Local +Z points out of the gate. The portcullis is the origin on each
// approach, not the outer wall (the north and south heads are offset).
export const approaches = [
  [134, -150, 0, -1],
  [155, -128, 1, 0],
  [134, -107, 0, 1],
  [113, -128, -1, 0],
] as const;

type Facing = readonly [number, number, number, number];
type Envelope = {
  x: number;
  z: number;
  width: number;
  depth: number;
  sill: number;
  height: number;
};
type Structure = { name: string; mesh: Joinery; cover: Envelope };
const stone = 'ceramic',
  tile = 'ink',
  oak = 'ebony',
  bronze = 'brass',
  pane = 'flame',
  dim = 'amber';
const frame =
  ([x, z, s, c]: Facing) =>
  (u: number, y: number, v: number): Point => [x + c * u + s * v, y, z + c * v - s * u];
const tau = Math.PI * 2;
const rad = (a: number): [number, number] => [Math.sin(a), Math.cos(a)];
type Origin = ReturnType<typeof frame>;

// Stone and slate courses follow the bed, including sloped surfaces.
// A different UV scale on the batten faces would turn the courses sideways.
function face(b: Joinery, m: Finish, a: Point, p: Point, q: Point, d: Point) {
  b.quad(m, a, p, q, d);
  const uv = b.batches.get(m)!.uvs;
  const dist = (a: Point, p: Point) => Math.hypot(p[0] - a[0], p[1] - a[1], p[2] - a[2]);
  const w = dist(a, p) / 2.6,
    h = dist(a, d) / 2.6;
  const t = Math.max(0.035, dist(q, d) / 2.6);
  uv.splice(uv.length - 8, 8, 0, h, w, h, (w + t) * 0.5, 0, (w - t) * 0.5, 0);
}

// Faceted drums preserve the hard edge of every buttress. No singular pole
// at the end of the spire: the crown fits into the solid brass finial.
function drum(b: Joinery, m: Finish, x: number, z: number, steps: [number, number][], n: number) {
  const ring = (a: number, [y, r]: [number, number]): Point => [
    x + Math.sin(a) * r,
    y,
    z + Math.cos(a) * r,
  ];
  for (let j = 1; j < steps.length; j++)
    for (let i = 0; i < n; i++) {
      const a = ((i - 0.5) * tau) / n,
        c = a + tau / n;
      // Solid soffits below projecting towers and the eaves of a spire.
      if (j === 1 && m !== tile)
        b.tri(m, [x, steps[0][0], z], ring(c, steps[0]), ring(a, steps[0]));
      face(
        b,
        m,
        ring(a, steps[j - 1]),
        ring(c, steps[j - 1]),
        ring(c, steps[j]),
        ring(a, steps[j])
      );
    }
}

function lancet(b: Joinery, p: Origin, y: number, w: number, h: number, lit: boolean) {
  const a = p(-w, y, 0),
    d = p(w, y, 0),
    l = p(-w, y + h * 0.69, 0),
    r = p(w, y + h * 0.69, 0),
    t = p(0, y + h, 0);
  const [x, , z] = t;
  const room = variation(x / 91, z / 91, 71, 61);
  const glass = !lit ? oak : room > 0.35 ? pane : dim;
  b.quad(glass, a, d, r, l);
  b.tri(glass, l, r, t);
  if (lit) {
    // Each room gets a quarter of a shared strip of leaded, uneven glass.
    const uv = b.batches.get(glass)!.uvs;
    const u = Math.floor(room * 4) * 0.25;
    uv.splice(
      uv.length - 14,
      14,
      u + 0.004,
      0.995,
      u + 0.246,
      0.995,
      u + 0.246,
      0.31,
      u + 0.004,
      0.31,
      u + 0.004,
      0.31,
      u + 0.246,
      0.31,
      u + 0.125,
      0.005
    );
  }
  for (const s of [-1, 1]) {
    if (w >= 0.18) {
      b.beam(
        oak,
        p(s * (w - 0.009), y, 0.047),
        p(s * (w - 0.009), y + h * 0.69, 0.047),
        0.036,
        0.091
      );
      // Crown stones and a short return at the sill give the aperture depth.
      b.beam(
        stone,
        p(s * (w + 0.04), y + h * 0.655, 0),
        p(s * (w + 0.04), y + h * 0.724, 0),
        0.128,
        0.185
      );
    }
    b.beam(stone, p(s * (w + 0.041), y, 0), p(s * (w + 0.041), y + h * 0.69, 0), 0.087, 0.135);
    b.beam(stone, p(s * (w + 0.041), y + h * 0.69, 0), p(0, y + h + 0.07, 0), 0.095, 0.14);
  }
  b.beam(stone, p(-w - 0.13, y, 0), p(w + 0.13, y, 0), 0.15, 0.12);
  if (w >= 0.18) {
    b.beam(stone, p(-w - 0.098, y - 0.075, 0.017), p(w + 0.098, y - 0.075, 0.017), 0.221, 0.066);
    b.beam(oak, p(-w, y + 0.31 * h, 0.02), p(w, y + 0.31 * h, 0.02), 0.025, 0.027);
  }
  b.beam(oak, p(0, y, 0.02), p(0, y + h, 0.02), 0.038, 0.045);
  b.beam(oak, p(-w, y + h * 0.63, 0.02), p(w, y + h * 0.63, 0.02), 0.038, 0.046);
}

function pennant(b: Joinery, x: number, y: number, z: number, span: number) {
  const at = (t: number, h: number): Point => [
    x + t * span,
    y + h * (1 - 0.24 * t) - 0.16 * t + 0.086 * Math.sin(6 * t),
    z + 0.17 * Math.sin(8 * t) * t,
  ];
  for (let i = 0; i < 8; i++) {
    const t = i / 8,
      u = (i + 1) / 8;
    b.quad('wine', at(t, -0.66), at(u, -0.66), at(u, 0), at(t, 0));
    b.quad(bronze, at(t, -0.71), at(u, -0.71), at(u, -0.66), at(t, -0.66));
  }
  b.tri('wine', at(1, 0), at(1.32, -0.04), at(1, -0.37));
  b.tri('wine', at(1, -0.37), at(1.19, -0.81), at(1, -0.66));
}

function spire(b: Joinery, x: number, z: number, r: number, y: number, len: number, flag: boolean) {
  const top = y + len,
    n = 10;
  const roof: [number, number][] = [
    [y - 0.08, r],
    [y + 0.25, r * 0.81],
    [y + 0.38, r * 0.82],
    [y + len * 0.62, r * 0.28],
    [y + len * 0.63, r * 0.32],
    [top, 0.044],
  ];
  drum(b, tile, x, z, roof, n);
  drum(
    b,
    bronze,
    x,
    z,
    [
      [y - 0.17, r * 0.973],
      [y - 0.105, r * 1.02],
      [y - 0.045, r * 1.015],
    ],
    n
  );
  for (let j = 0; j < n; j++) {
    const [s, c] = rad(((j - 0.5) * tau) / n);
    b.beam(
      oak,
      [x + s * r * 0.815, y + 0.34, z + c * r * 0.815],
      [x + s * r * 0.28, y + len * 0.62, z + c * r * 0.28],
      0.049,
      0.053
    );
  }
  b.lathe(
    bronze,
    [x, top - 0.13, z],
    [
      [0, 0.08],
      [0.18, 0.1],
      [0.27, 0.05],
      [flag ? 1.45 : 0.47, 0.037],
      [flag ? 1.78 : 0.85, 0],
    ],
    6
  );
  if (flag) pennant(b, x, top + 1.29, z, 1.74);
}

function tower(b: Joinery, x: number, z: number, r: number, h: number, tip: number, seed: number) {
  const corners = 10;
  drum(
    b,
    stone,
    x,
    z,
    [
      [3.55, 0.74 * r],
      [4.4, 0.92 * r],
      [4.5, 1.02 * r],
      [4.74, 1.02 * r],
      [4.88, 0.94 * r],
      [h - 2.61, 0.94 * r],
      [h - 2.45, r],
      [h - 2.33, r],
      [h - 2.26, 0.96 * r],
      [h - 0.49, 0.96 * r],
      [h - 0.32, 1.096 * r],
      [h, 1.096 * r],
    ],
    corners
  );
  for (let i = 0; i < corners; i++) {
    const a = (tau * i) / corners;
    const [s, c] = rad(a);
    const d = r * Math.cos(Math.PI / corners) * 0.96 + 0.016;
    if (i % 2 === 0) {
      lancet(
        b,
        frame([x + s * d, z + c * d, s, c]),
        h - 2.13,
        0.128 * r,
        1.42,
        (i + seed) % 3 !== 0
      );
    }
    // Individual projecting corbels under the cornice, with gaps. On
    // each facet, two inset shoes carry a longer coping stone.
    const q = frame([x + s * d, z + c * d, s, c]);
    const half = r * Math.sin(Math.PI / corners);
    for (const side of [-1, 1]) {
      const foot = half * 0.46 * side;
      b.beam(stone, q(foot, h - 0.745, 0.007), q(foot, h - 0.378, 0.148), 0.131, 0.158);
    }
    b.beam(
      stone,
      q(-half * 1.03, h - 0.204, 0.194),
      q(half * 1.03, h - 0.204, 0.194),
      0.165,
      0.167
    );
    const [v, u] = rad(a + Math.PI / corners);
    b.beam(
      stone,
      [x + v * r * 0.928, h - 2.42, z + u * r * 0.928],
      [x + v * r * 1.025, h - 0.35, z + u * r * 1.025],
      0.148,
      0.183
    );
  }
  if (tip > 0) spire(b, x, z, r * 1.18, h + 0.075, tip, seed % 3 === 0);
  else {
    b.lathe(
      stone,
      [x, h - 0.03, z],
      [
        [0, r * 1.06],
        [0.12, r * 1.06],
      ],
      10
    );
    for (let i = 0; i < corners; i++) {
      const [s, c] = rad((tau * i) / corners);
      const p = frame([x + s * r * 0.917, z + c * r * 0.917, s, c]);
      b.beam(stone, p(-0.18 * r, h + 0.43, 0), p(0.18 * r, h + 0.43, 0), 0.35, 0.77);
      b.beam(stone, p(-0.2 * r, h + 0.79, 0), p(0.2 * r, h + 0.79, 0), 0.43, 0.1);
    }
  }
}

// An ogival arch built of wedge-shaped stones. The existing steel teeth
// remain in the centre of the tunnel and the entire floor stays untouched.
function arch(
  b: Joinery,
  p: Origin,
  half: number,
  root: number,
  rise: number,
  depth: number,
  cap: number
) {
  const at = (u: number, edge: number, z: number) => {
    const a = Math.abs(u),
      x = u * half + edge * u;
    return p(
      x,
      root + rise * Math.sqrt(Math.max(0, (1 - a) * (1 + 0.38 * a))) + edge * (1 - a * 0.5),
      z
    );
  };
  for (let i = 0; i < 18; i++) {
    const x = (i - 9) / 9,
      z = (i - 8) / 9;
    face(b, stone, at(x, 0, -depth), at(z, 0, -depth), at(z, 0, depth), at(x, 0, depth));
    for (const s of [-1, 1]) {
      const j = s * depth,
        near = s * (depth + 0.091 + (i % 2) * 0.013);
      const a = at(x, 0, j),
        c = at(z, 0, j);
      face(b, stone, a, c, [c[0], cap, c[2]], [a[0], cap, a[2]]);
      const a0 = at(x + 0.002, 0, near),
        a1 = at(z - 0.002, 0, near);
      const k = i === 8 || i === 9 ? 0.455 : 0.32;
      const head0 = at(x + 0.002, k, near),
        head1 = at(z - 0.002, k, near);
      b.quad(stone, a0, a1, head1, head0);
      // Close all extruded edges. Low raking light reveals the thickness
      // and the joint separating adjacent voussoirs.
      b.quad(stone, head0, head1, at(z - 0.002, k, j), at(x + 0.002, k, j));
      b.quad(stone, a0, head0, at(x + 0.002, k, j), at(x + 0.002, 0, j));
      b.quad(stone, head1, a1, at(z - 0.002, 0, j), at(z - 0.002, k, j));
      b.quad(oak, a, c, a1, a0);
      b.beam(bronze, at(x, 0.33, near), at(z, 0.33, near), 0.038, 0.038);
    }
  }
}

// A damp lower course directly under the tower drum. These faces stay on
// the water side of the original foundation, clear of the 4.7 m bridge.
export function foundations() {
  const b = new Joinery();
  for (const site of approaches) {
    const p = frame(site);
    for (const side of [-1, 1]) {
      const [x, , z] = p(3.84 * side, 0, 0.09);
      drum(
        b,
        stone,
        x,
        z,
        [
          [0.08, 1.43],
          [1.2, 1.385],
          [1.33, 1.25],
          [3.37, 1.205],
          [3.57, 1.25],
          [3.68, 1.31],
          [3.78, 1.26],
        ],
        10
      );
      // Splay the masonry across the original sloping bank. The landward
      // edge is buried under the curtain and the toe goes below the water.
      const point = (u: number, y: number, d: number) => p(side * u, y, d);
      for (let i = 0; i < 8; i++) {
        const u = 3.71 + i * 2.23;
        face(
          b,
          stone,
          point(u, 0.04, 1.105),
          point(u + 2.23, 0.04, 1.105),
          point(u + 2.23, 3.59, 0.984),
          point(u, 3.59, 0.984)
        );
      }
      b.beam(stone, point(3.77, 1.25, 1.03), point(21.54, 1.25, 1.03), 0.157, 0.189);
      b.beam(stone, point(3.77, 3.46, 1.031), point(21.54, 3.46, 1.031), 0.203, 0.23);
      // A battered buttress at each join, its toe extending over the moat.
      for (const u of [6.9, 11.1, 15.3, 19.5]) {
        const q = (y: number, v: number) => p(side * u, y, v);
        b.beam(stone, q(0.06, 1.21), q(3.42, 0.99), 0.63, 0.8);
        b.beam(stone, q(3.4, 0.99), q(3.86, 0.91), 0.794, 0.96);
        b.beam(stone, q(3.81, 1), q(5.06, 0.93), 0.38, 0.65);
      }
    }
  }
  return b;
}

// Raised brass trim on a hanging cloth. Its ribs follow the folds rather
// than projecting through the cylinder of the tower.
function standard(b: Joinery, p: Origin) {
  const cloth = (s: number, h: number, f = 0) =>
    p(s, h, 1.567 + 0.048 * Math.cos(s * 15 + h * 0.67) + 0.025 * Math.sin(12 * s) + f);
  b.beam(oak, p(-0.54, 7.45, 1.62), p(0.54, 7.45, 1.62), 0.064, 0.071);
  for (const s of [-1, 1]) {
    b.beam(bronze, p(s * 0.38, 7.45, 1.365), p(s * 0.38, 7.45, 1.684), 0.064, 0.068);
    b.beam(bronze, cloth(0.342 * s, 7.4, 0.035), cloth(0.342 * s, 5.18, 0.035), 0.024, 0.038);
  }
  for (let i = 0; i < 12; i++) {
    const u = (i - 6) * 0.064,
      v = u + 0.064;
    for (let j = 0; j < 7; j++) {
      const q = (s: number, k: number) =>
        cloth(s, 7.43 - 0.33 * k - (k === 7 ? 0.41 - 1.06 * Math.abs(s) : 0));
      b.quad('wine', q(u, j + 1), q(v, j + 1), q(v, j), q(u, j));
      if (j === 6) b.beam(bronze, q(u, 7), q(v, 7), 0.033, 0.036);
    }
  }
  const mark = (a: number, h: number) => cloth(a, h, 0.066);
  b.beam(bronze, mark(0, 5.29), mark(0, 7.12), 0.028, 0.04);
  for (const s of [-1, 1]) {
    for (let j = 0; j < 3; j++) {
      const y = 5.76 + j * 0.2;
      b.beam(bronze, mark(0, y), mark(s * 0.22, y + 0.18), 0.044, 0.037);
    }
    b.beam(bronze, mark(0, 6.37), mark(s * 0.19, 6.68), 0.045, 0.04);
    b.beam(bronze, mark(s * 0.19, 6.68), mark(0, 6.98), 0.045, 0.04);
  }
}

function gate(site: Facing, index: number): Structure {
  const b = new Joinery(),
    p = frame(site);
  const [x, z, s] = site;
  const keep = index % 2 === 0,
    h = keep ? 10.18 : 9.18;
  for (const k of [-1, 1]) {
    const [u, , v] = p(3.62 * k, 0, 0);
    standard(b, (a, y, d) => p(3.62 * k + a, y, d));
    tower(
      b,
      u,
      v,
      1.56,
      h + (index === 3 ? k * 0.21 : 0),
      keep ? 4.55 : 3.48,
      index * 3 + (k === 1 ? 1 : 0)
    );
  }
  arch(b, p, 2.4, 4.29, 2.22, 1.025, 7.02);
  b.box(stone, p(0, 7.48, 0), s ? [2.05, 0.94, 4.8] : [4.8, 0.94, 2.05]);
  for (const side of [-1, 1]) {
    const q = (u: number, y: number, d: number) => p(u * side, y, side * d);
    b.beam(stone, q(-2.69, 7.96, 1.035), q(2.69, 7.96, 1.035), 0.37, 0.235);
    for (let i = -2; i <= 2; i++) {
      const u = i * 0.894;
      b.beam(stone, q(u, 8.02, 1.02), q(u, 8.7, 1.02), 0.53, 0.39);
      b.beam(stone, q(u - 0.325, 8.7, 1.02), q(u + 0.325, 8.7, 1.02), 0.48, 0.135);
      b.beam(stone, q(u, 7.66, 1.018), q(u, 7.97, 1.23), 0.22, 0.19);
      lancet(b, (a, y, w) => q(u + a, y, w + 1.04), 6.91, 0.106, 0.767, (i + index) % 3 !== 0);
    }
  }
  return {
    name: 'portcullis ' + index,
    mesh: b,
    cover: { x, z, width: s ? 1.99 : 5.65, depth: s ? 5.65 : 1.99, sill: 3.54, height: h + 6.55 },
  };
}

// The battlement is centered on the original one-metre curtain. Gate
// throats remain open and the two ends pass through the turret drums.
function curtain(b: Joinery, site: Facing) {
  const p = frame(site);
  const d = 0.5;
  for (const side of [-1, 1]) {
    const q = (x: number, y: number, z: number) => p(side * x, y, z + d);
    b.beam(stone, q(3.29, 4.29, 0), q(21.54, 4.29, 0), 1.13, 1.87);
    b.beam(stone, q(3.29, 5.18, 0), q(21.54, 5.18, 0), 1.34, 0.18);
    for (let k = 0; k < 11; k++) {
      const location = q(4 + k * 1.57, 6, 0);
      const age = variation(location[0] * 0.16, location[2] * 0.16, 17, 13);
      const u = 4 + k * 1.57 + 0.102 * (age - 0.5);
      const level = age < 0.21 ? 5.61 + 0.75 * age : 6.015 + 0.11 * age;
      b.beam(stone, q(u, 5.22, 0.13), q(u, level, 0.13), 0.846 + age * 0.12, 0.67);
      if (age >= 0.21)
        b.beam(
          stone,
          q(u - 0.506, level + 0.045, 0.13),
          q(u + 0.506, level + 0.002 + age * 0.093, 0.13),
          0.78,
          0.14
        );
      for (const f of [-1, 1]) {
        b.beam(stone, q(u, 4.48, 0.52 * f), q(u, 5.12, 0.73 * f), 0.27, 0.25);
      }
    }
    for (const x of [7, 14]) {
      b.beam(stone, q(x, 4.11, 0.04), q(x, 6.46, 0.04), 0.915, 1.38);
      b.beam(stone, q(x - 0.55, 6.46, 0.04), q(x + 0.55, 6.46, 0.04), 1.52, 0.16);
      const [u, , v] = q(x, 0, 0.04);
      b.lathe(
        stone,
        [u, 6.51, v],
        [
          [0, 0.39],
          [0.38, 0.18],
          [0.435, 0.227],
          [1.31, 0],
        ],
        6
      );
    }
  }
}

function dormer(b: Joinery, p: Origin, base: number, w: number) {
  const eave = base + 1.36,
    top = eave + w * 1.11;
  const center = p(0, top, 0);
  face(b, stone, p(-w, base, 0), p(w, base, 0), p(w, eave, 0), p(-w, eave, 0));
  b.tri(oak, p(-w, eave, 0), p(w, eave, 0), center);
  for (const sign of [-1, 1]) {
    const u = sign * w;
    b.quad(oak, p(u, base, 0), p(u, eave, 0), p(u, eave, -1.78), p(u, base, -1.78));
    b.beam(oak, p(u, base - 0.04, 0.063), p(u, eave, 0.063), 0.129, 0.147);
    b.beam(oak, p(u * 1.12, eave - 0.06, 0.148), p(0, top + 0.045, 0.148), 0.132, 0.15);
    b.beam(
      oak,
      p(u * 0.85, eave + 0.01, 0.082),
      p(u * 0.095, eave + w * 0.58, 0.082),
      0.074,
      0.078
    );
    b.beam(bronze, p(u * 1.14, eave - 0.052, 0.232), p(0, top + 0.055, 0.232), 0.039, 0.044);
  }
  b.beam(oak, p(0, eave - 0.09, 0.065), p(0, top, 0.065), 0.095, 0.08);
  b.beam(oak, p(-w, eave - 0.12, 0.057), p(w, eave - 0.12, 0.057), 0.078, 0.091);
  rooflines(b, (x, y, z) => p(x, y, z - 1.1225), w * 1.12, 1.2875, eave, top - eave, true);
  b.beam(oak, p(-w - 0.071, base, 0.09), p(w + 0.071, base, 0.09), 0.19, 0.136);
  b.beam(bronze, p(0, top + 0.03, 0.14), p(0, top + 0.39, 0.14), 0.042, 0.05);
  lancet(b, (x, y, z) => p(x, y, z + 0.04), base + 0.16, w * 0.57, 1.098, true);
}

// The S6 pub has a flat ceiling with a short slanted skirt. Fit a recessed
// timber truss on the unbroken top course, leaving its original eaves.
function gable(
  b: Joinery,
  p: Origin,
  half: number,
  long: number,
  base: number,
  rise: number,
  windows: number
) {
  const top = base + rise;
  for (const sign of [-1, 1]) {
    const u = sign * half;
    b.beam(oak, p(u, base - 0.07, -long), p(u, base - 0.07, long), 0.19, 0.217);
    b.beam(
      bronze,
      p(u * 1.018, base - 0.011, -long),
      p(u * 1.018, base - 0.011, long),
      0.081,
      0.062
    );
    const e = sign * (long - 0.18);
    b.tri(stone, p(-u, base - 0.19, e), p(u, base - 0.19, e), p(0, top, e));
    const front = (x: number, y: number, z: number) => p(x, y, e + sign * z);
    for (const v of [-1, 1]) {
      b.beam(oak, front(v * half, base, 0.148), front(0, top, 0.148), 0.207, 0.194);
      b.beam(
        oak,
        front(v * half * 0.6, base + 0.14, 0.076),
        front(0.15 * v, base + rise * 0.61, 0.076),
        0.145,
        0.136
      );
    }
    b.beam(oak, front(0, base, 0.052), front(0, top + 0.49, 0.052), 0.156, 0.161);
    b.beam(oak, front(-half, base, 0.102), front(half, base, 0.102), 0.181, 0.17);
    if (rise > 2.2) {
      b.beam(
        oak,
        front(-half * 0.57, base + 0.4 * rise, 0.088),
        front(half * 0.57, base + 0.4 * rise, 0.088),
        0.152,
        0.14
      );
      for (const s of [-1, 1])
        lancet(
          b,
          (x, y, z) => front(x + s * 0.425, y, z + 0.113),
          base + 0.125,
          0.22,
          rise * 0.347,
          s === 1
        );
    }
    for (let n = 0; n < windows; n++) {
      const center = (n - (windows - 1) / 2) * ((2 * long) / windows);
      dormer(
        b,
        (x, y, z) => p(sign * (half - 0.18 + z), y, center - sign * x),
        base - 0.08,
        windows > 1 ? 0.79 : 0.573
      );
    }
  }
  b.beam(oak, p(0, top, -long - 0.06), p(0, top, long + 0.06), 0.204, 0.217);
  rooflines(b, p, half, long, base, rise);
  const [x, , z] = p(-half * 0.321, 0, -long * 0.52);
  b.box(stone, [x, top - 0.21, z], [0.57, rise + 0.84, 0.76]);
  const lip = top + 0.5 * rise + 0.21;
  b.box(stone, [x, lip, z], [0.76, 0.163, 0.912]);
  for (const s of [-1, 1]) {
    b.lathe(
      stone,
      [x, lip + 0.08, z + s * 0.213],
      [
        [0, 0.172],
        [0.293, 0.14],
        [0.39, 0.199],
      ],
      8,
      false
    );
  }
}

function roofs(): Structure[] {
  const roofs: Structure[] = [];
  // The ridge follows the long axis in the inns and the
  // perimeter shops. Roof dimensions are taken from their actual eave spans.
  for (const [i, [x, z, w, d, h, rise, windows]] of [
    [125.16, -129.18, 3.75, 8.56, 5.16, 4.88, 3],
    [78.178, -152.92, 3.78, 4.53, 5.325, 4.16, 2],
    [143.02, -147.02, 2.95, 2.12, 4.213, 2.42, 0],
    [152.34, -147, 2.88, 2.09, 4.236, 2.17, 0],
    [118.84, -145.91, 2.62, 1.79, 3.884, 2.21, 0],
    [141.53, -110.01, 1.989, 2.519, 4.742, 3.12, 1],
  ].entries()) {
    const mesh = new Joinery();
    const wide = w > d;
    gable(
      mesh,
      frame([x, z, wide ? 1 : 0, wide ? 0 : 1]),
      Math.min(w, d),
      Math.max(w, d),
      h,
      rise,
      windows
    );
    roofs.push({
      name: 'gable ' + i,
      mesh,
      cover: {
        x,
        z,
        width: w + 0.44,
        depth: d + 0.44,
        sill: h - 0.23,
        height: h + rise * 1.5 + 0.67,
      },
    });
  }
  return roofs;
}

// A broken chapel screen over the paired stone piers of the graveyard.
// The headstones below remain the footprint, with a clear central aisle.
function churchyard(): Structure {
  const p = frame([140.5, -208, 0, 1]),
    b = new Joinery();
  for (const s of [-1, 1]) {
    const u = s * 3.5;
    b.box(stone, p(u, 4.74, 0), [1.012, 2.29, 1.03]);
    b.box(stone, p(u, 5.84, 0), [1.24, 0.216, 1.29]);
    spire(b, u + 140.5, -208, 0.72, 6, 2.26, false);
    for (const d of [-1, 1])
      lancet(b, (x, y, z) => p(x + u, y, d * (z + 0.524)), 4.14, 0.144, 1.315, false);
  }
  arch(b, p, 3.22, 4.25, 2.61, 0.355, 7.32);
  for (const s of [-1, 1]) {
    b.tri(stone, p(-3.31, 7.32, s * 0.341), p(3.31, 7.32, s * 0.341), p(0, 8.92, s * 0.341));
    b.beam(stone, p(0, 8.91, 0), p(3.63 * s, 7.21, 0), 0.915, 0.219);
    const center = p(0, 7.95, s * 0.39);
    b.tube(oak, center, p(0, 7.95, s * 0.439), 0.561, 0.55, 12);
    for (let k = 0; k < 8; k++) {
      const [x, y] = rad((k * tau) / 8);
      b.beam(stone, p(0, 7.95, s * 0.444), p(x * 0.519, 7.95 + y * 0.519, s * 0.444), 0.067, 0.097);
    }
  }
  b.lathe(
    stone,
    p(0, 8.89, 0),
    [
      [0, 0.314],
      [0.4, 0.153],
      [1.879, 0],
    ],
    6
  );
  return {
    name: 'grave chapel',
    mesh: b,
    cover: { x: 140.5, z: -208, width: 4.42, depth: 1.1, sill: 3.5, height: 10.85 },
  };
}

export function fortifications(): Structure[] {
  const walls: Structure[] = [];
  for (const [i, site] of approaches.entries()) {
    const mesh = new Joinery();
    curtain(mesh, site);
    const [x, z, s] = site;
    walls.push({
      name: 'rampart ' + i,
      mesh,
      cover: { x, z, width: s ? 1.65 : 21.8, depth: s ? 21.8 : 1.65, sill: 3.35, height: 7.9 },
    });
  }
  for (const [i, [x, z]] of [
    [112.5, -106.5],
    [155.5, -106.5],
    [155.5, -149.5],
    [112.5, -149.5],
  ].entries()) {
    const mesh = new Joinery();
    tower(mesh, x, z, 1.86, [9.47, 11.79, 10.48, 10.98][i], [0, 7.6, 5.43, 0][i], i + 2);
    walls.push({
      name: 'watchtower ' + i,
      mesh,
      cover: { x, z, width: 2.36, depth: 2.36, sill: 3.55, height: 21.4 },
    });
  }
  return [...walls, ...approaches.map(gate), ...roofs(), churchyard()];
}

// Slate spans 2.6 metres and ashlar 4.55 metres. Both courses share the same microrelief for
// colour, the tangent normal and the water-retaining mortar or shingle lip.
export function castleTile(slate: boolean) {
  const n = slate ? 256 : 512;
  const height = new Float32Array(n * n),
    rgba = new Uint8Array(n * n * 4),
    normal = new Uint8Array(rgba.length),
    orm = new Uint8Array(rgba.length);
  const limit = (x: number) => Math.min(1, Math.max(0, x));
  const fract = (x: number) => x - Math.floor(x);
  const cols = slate ? 8 : 7,
    rows = slate ? 10 : 13;
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const u = i / n,
        v = j / n,
        k = j * n + i;
      const fine = variation(u, v, 147, 185);
      const stoneGrit = variation(u, v, 53, 57);
      const grain = 0.32 * fine + 0.36 * stoneGrit + 0.32 * variation(u, v, 17, 12);
      const drift = variation(u, v, 9, 7) - 0.5;
      const wet = limit(1.65 * (variation(u, v, 19, 3) * 0.7 + 0.3 * grain - 0.35));
      const moss = limit(5 * (variation(u, v, 6, 8) + 0.32 * stoneGrit + 0.12 * fine - 0.89));
      // Vary bed height over the course and compress the joints around
      // neighbouring blocks of different widths. All lookups repeat.
      const a =
        v * rows +
        (grain - 0.5) * (slate ? 0.054 : 0.23) +
        (slate ? 0 : 0.19 * drift + 0.46 * (variation(0, v, 2, rows) - 0.5));
      const row = ((Math.floor(a) % rows) + rows) % rows;
      const c =
        u * cols +
        0.5 * (row & 1) +
        (slate ? 0.05 : 0.12) * (grain - 0.5) +
        (slate
          ? 0
          : 0.42 * (variation(0, row / rows, 2, rows) - 0.5) +
            0.6 * (variation(u, row / rows, cols, rows) - 0.5));
      const tile = variation(Math.floor(c) / cols, row / rows, cols, rows);
      const seam = 0.5 - Math.abs(fract(c) - 0.5);
      const t = fract(a);
      const gap = slate
        ? Math.min(seam, 1 - t - 0.092 * (1 - seam * 2) ** 3)
        : Math.min(seam * 2, t, 1 - t);
      const chip = limit((0.12 - gap) * 9) * limit((stoneGrit - 0.56) * 4.7);
      const riven = variation(
        u + 0.004 * drift,
        v + 0.009 * grain,
        slate ? 69 : 13,
        slate ? 8 : 41
      );
      const plate = limit((gap - 0.011 - chip * 0.09) * (slate ? 18 : 12));
      const rim = limit(1 - Math.abs(gap - 0.08) * 13);
      // Coarse mineral bedding, flaked patches of softer rock, pinholes
      // and mica at the scale of a single grain. Keep the shingle profile.
      const strata = slate ? 0.5 : variation(u + drift * 0.035, v + 0.012 * stoneGrit, 23, 131);
      const granules = slate ? 0.5 : variation(u, v, 433, 451);
      const pit = limit((0.32 - granules + 0.18 * (0.5 - strata)) * 6);
      const flake = slate
        ? 0
        : limit((0.29 - riven + 0.15 * (strata - 0.5) + 0.09 * (granules - 0.5)) * 9);
      const salt = limit((granules + 0.2 * strata - 0.94) * 9);
      const depth = (strata - 0.5) * 0.124 + (granules - 0.5) * 0.14 - 0.22 * pit - 0.18 * flake;
      const speck = 0.146 * limit(9 * (fine - 0.76));
      height[k] =
        grain * 0.48 +
        tile * 0.2 +
        plate * (slate ? 0.27 + 0.38 * t : 0.56) +
        riven * 0.16 -
        speck -
        chip * 0.093 +
        depth * plate;
      const mix = (0.49 + 0.51 * plate) * (0.42 + 0.34 * grain + 0.29 * tile + 0.06 * rim - speck);
      const rust = variation(u, v, 4, 3) - 0.5;
      const base =
        (mix + (0.27 * depth + 0.13 * salt - 0.045 * flake) * plate) *
        (slate ? 175 : 161) *
        (1 -
          0.32 * wet -
          0.21 * moss +
          0.41 * drift +
          0.34 * (stoneGrit - 0.5) +
          0.316 * (tile - 0.5) +
          0.27 * (riven - 0.5));
      rgba.set(
        [
          base + (slate ? -9 : 7) + rust * 12,
          base + 15 * moss,
          Math.max(2, base + (slate ? 8 : -7) - rust * 14 - 12 * moss),
          255,
        ].map((c) => Math.max(0, Math.min(255, c))),
        4 * k
      );
      orm.set(
        [
          154 + plate * 101 - 45 * pit - 14 * flake,
          Math.min(
            255,
            231 -
              plate * (slate ? 113 : 48) +
              16 * (grain - 0.5) -
              (slate ? 78 : 69) * wet +
              17 * moss +
              26 * pit +
              18 * flake -
              21 * salt
          ),
          0,
          255,
        ],
        4 * k
      );
    }
  const read = (u: number, v: number) => height[(u & (n - 1)) + n * (v & (n - 1))];
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      const gain = slate ? 0.81 : 1.36;
      slope(
        normal,
        (y * n + x) * 4,
        gain * (read(x - 1, y) - read(x + 1, y)),
        gain * (read(x, y - 1) - read(x, y + 1))
      );
    }
  return { n, rgba, normal, orm };
}

// Use metres on plane faces only. The lathes retain their cylindrical
// chart; a planar projection would collapse the UVs on one side.
function ashlarUVs(g: {
  positions: number[];
  normals: number[];
  uvs: number[];
  indices: number[];
}) {
  const { positions: p, indices: t, normals: n, uvs } = g;
  for (let i = 0; i < t.length; i += 3) {
    const a = t[i] * 3,
      b = t[i + 1] * 3,
      c = t[i + 2] * 3;
    if (
      n[a] !== n[b] ||
      n[a + 1] !== n[b + 1] ||
      n[a + 2] !== n[b + 2] ||
      n[a] !== n[c] ||
      n[a + 1] !== n[c + 1] ||
      n[a + 2] !== n[c + 2]
    )
      continue;
    const top = Math.abs(n[a + 1]) > 0.74;
    const axis = top || Math.abs(n[a + 2]) >= Math.abs(n[a]) ? 0 : 2;
    for (let j = i; j < i + 3; j++) {
      const k = t[j];
      uvs[2 * k] = p[3 * k + axis] / 4.55;
      uvs[2 * k + 1] = -p[3 * k + (top ? 2 : 1)] / 4.55;
    }
  }
}

const finishes: Partial<Record<Finish, MeshInput['material']>> = {
  [stone]: { base: [1, 1, 1, 1], roughness: 1 },
  [tile]: { base: [0.85, 0.93, 1, 1], roughness: 1 },
  [oak]: { base: [0.077, 0.039, 0.021, 1], roughness: 0.64 },
  [bronze]: { base: [0.445, 0.233, 0.084, 1], roughness: 0.38, metallic: 0.71 },
  [pane]: { base: [1, 1, 1, 1], emissive: [0.37, 0.096, 0.021], unlit: true },
  [dim]: { base: [0.68, 0.49, 0.32, 1], emissive: [0.062, 0.022, 0.009], unlit: true },
  wine: { base: [0.372, 0.035, 0.021, 1], roughness: 0.92 },
};

// Occlusion is evaluated against the segment from the camera to the
// actor's plane at chest height. An ordinary ground-level view, including
// one from inside a tavern, sees the roof. A downward orbit cuts it away.
// Horizontal angles have a short guard zone to avoid clipping a spire
// when the camera is inside it; distant scenery remains standing.
export function obscures(bounds: Envelope, eye: Point, ray: readonly number[]) {
  const { x, z, width, depth, sill, height } = bounds;
  const y = eye[1];
  if (y < sill - 0.12) return false;
  // A shallow architectural view can intersect a roof while its centre
  // ray is still several metres above the player at maximum orbit radius.
  // Only cut towards a reachable player. Keep the eye guard in all views.
  const target = ray[1] < -0.16 ? (y - 2.82) / -ray[1] : Infinity;
  let near = 0,
    far = target <= 14 ? Math.max(0.81, target) : 0.81;
  const intersects = (origin: number, d: number, r: number) => {
    if (Math.abs(d) < 1e-6) return Math.abs(origin) <= r;
    const a = (-r - origin) / d,
      b = (r - origin) / d;
    near = Math.max(near, Math.min(a, b));
    far = Math.min(far, Math.max(a, b));
    return far >= near;
  };
  return (
    intersects(y - (sill + height) * 0.5, ray[1], 0.5 * (height - sill) + 0.12) &&
    intersects(eye[0] - x, ray[0], width + 0.17) &&
    intersects(eye[2] - z, ray[2], depth + 0.17)
  );
}

export { leadedGlass } from '../worldRay/glass';

// Weathering on the scale of several blocks breaks up texture repeats.
// Compute in world space, so the stain crosses corners and hard edges.
export function stains(p: number[], roof: boolean) {
  const colours = new Float32Array((p.length / 3) * 4);
  for (let i = 0, k = 0; i < p.length; i += 3, k += 4) {
    const x = p[i],
      y = p[i + 1],
      z = p[i + 2];
    const u = (x + z) / 37,
      v = (x - z + y * 2.3) / 43;
    const runoff = variation(u, v, 49, 5);
    const lichen = Math.max(0, variation(u, v, 15, 14) - 0.44);
    const footing = roof ? 0 : Math.min(1, Math.max(0, (3.53 - y) / 2.4));
    const gain = Math.min(1, 0.66 + 0.48 * runoff - 0.31 * footing);
    colours[k] = gain * (1 - 0.44 * lichen);
    colours[k + 1] = gain;
    colours[k + 2] = gain * (1 - 0.56 * lichen);
    colours[k + 3] = 1;
  }
  return colours;
}

export async function citadel(r: Renderer, shot: Shot) {
  if (
    !shot.draws.some(
      (d) => d.name === 'Lorencia' || d.name === 'c_wall04' || d.name === 'tile_wood03'
    )
  )
    return () => {};
  const ashlar = castleTile(false),
    slate = castleTile(true),
    glass = leadedGlass();
  const sections: { pieces: ReturnType<Renderer['spawn']>[]; cover: Envelope; shown: boolean }[] =
    [];
  // The lower masonry never crosses the player's view. Keep it in place
  // when overhead sections are removed for a close orbit.
  const lower = { name: 'footings', mesh: foundations(), cover: undefined };
  for (const { name, mesh, cover } of [...fortifications(), lower]) {
    const pieces: ReturnType<Renderer['spawn']>[] = [];
    for (const [kind, g] of mesh.batches) {
      if (kind === stone) ashlarUVs(g);
      const m = r.createMesh({
        ...g,
        colours: kind === stone || kind === tile ? stains(g.positions, kind === tile) : undefined,
        name: 'Lorencia ' + name + ' / ' + kind,
        material: { ...finishes[kind], doubleSided: true },
      });
      if (kind === stone || kind === tile) {
        const { n, normal, rgba, orm } = kind === tile ? slate : ashlar;
        await m.setTexture('surface', image(rgba, n, n));
        await m.setTexture('surface', image(normal, n, n), 'normal');
        await m.setTexture('surface', image(orm, n, n), 'surface');
      }
      if (kind === pane || kind === dim)
        await m.setTexture('surface', image(glass.rgba, glass.n, glass.n));
      pieces.push(r.spawn(m));
    }
    if (cover) sections.push({ pieces, cover, shown: true });
  }
  const update = () => {
    const eye = r.camera.position.toArray(),
      ray = r.camera.direction;
    for (const section of sections) {
      const show = !obscures(section.cover, eye, ray);
      if (section.shown === show) continue;
      for (const piece of section.pieces) piece.visible = show;
      section.shown = show;
    }
  };
  update();
  return update;
}
