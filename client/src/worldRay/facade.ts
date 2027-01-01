import { Joinery, type Point, type Finish } from './joinery';

// The horizontal coordinate runs along the facade. Positive depth always
// projects towards the street. Hinges and trim use the same frame as the wall.
export type Wall = (u: number, y: number, depth: number) => Point;
export function wall(x: number, z: number, nx: number, nz: number): Wall {
  const length = Math.hypot(nx, nz);
  if (!(length > 0 && Number.isFinite(length)))
    throw Error('Expected an outward horizontal normal');
  const a = nx / length,
    b = nz / length;
  return (u, y, d) => [x + b * u + a * d, y, z - a * u + b * d];
}

export function shifted(p: Wall, u: number, depth = 0): Wall {
  return (x, y, d) => p(x + u, y, d + depth);
}

// Extrude perpendicular to a facade. Joinery.beam chooses its transverse
// axes from the beam direction, so horizontal and vertical cuts differ.
function rail(
  b: Joinery,
  p: Wall,
  m: Finish,
  left: number,
  right: number,
  y: number,
  z: number,
  h: number,
  d: number
) {
  b.beam(m, p(left, y, z), p(right, y, z), d, h);
}
function post(
  b: Joinery,
  p: Wall,
  m: Finish,
  x: number,
  lo: number,
  hi: number,
  z: number,
  w: number,
  d: number
) {
  const [a, y, c] = p(x, lo, z),
    [rx, , rz] = p(x + 1, lo, z);
  b.beam(m, [a, y, c], p(x, hi, z), w, d, [rx - a, 0, rz - c]);
}
function rivet(b: Joinery, p: Wall, x: number, y: number, z: number) {
  b.tube('brass', p(x, y, z), p(x, y, z + 0.013), 0.019, 0.014, 6, false);
}

export type TimberFrame = {
  base: number;
  top: number;
  sill: number;
  posts: readonly number[];
  // Any number of open bays. Only the lintel continues over a doorway.
  passages: readonly number[];
  braces: readonly number[];
};

export function framing(b: Joinery, p: Wall, s: TimberFrame) {
  const { base, top, sill, posts, passages, braces } = s;
  const at = top - 0.11;
  rail(b, p, 'walnut', posts[0] - 0.09, posts[posts.length - 1] + 0.09, at, 0.091, 0.207, 0.24);
  rail(
    b,
    p,
    'oak',
    posts[0] - 0.12,
    posts[posts.length - 1] + 0.12,
    at - 0.124,
    0.147,
    0.057,
    0.183
  );
  for (const [i, u] of posts.entries()) {
    post(b, p, 'ebony', u, base + 0.08, at, 0.103, 0.158, 0.193);
    post(b, p, 'walnut', u, base + 0.1, at - 0.096, 0.151, 0.112, 0.127);
    post(b, p, 'iron', u, base + 0.016, base + 0.32, 0.114, 0.19, 0.222);
    for (const y of [base + 0.275, sill + 0.088, at - 0.217]) {
      post(b, p, 'iron', u, y - 0.042, y + 0.042, 0.117, 0.181, 0.21);
      rivet(b, p, u, y, 0.22);
    }
    // Projecting rafter tails sit above the clear headroom.
    b.beam('walnut', p(u, at - 0.044, 0.1), p(u, at - 0.044, 0.409), 0.167, 0.188);
    b.beam('walnut', p(u, at - 0.48, 0.13), p(u, at - 0.1, 0.356), 0.105, 0.102);
    if (!i || passages.includes(i - 1)) continue;
    const l = posts[i - 1];
    rail(b, p, 'walnut', l + 0.035, u - 0.035, sill, 0.107, 0.127, 0.162);
    rail(b, p, 'oak', l + 0.043, u - 0.043, sill + 0.059, 0.154, 0.048, 0.137);
    if (braces.includes(i - 1)) {
      const start = i % 2 ? l : u,
        end = i % 2 ? u : l;
      b.beam('walnut', p(start, sill + 0.095, 0.062), p(end, at - 0.14, 0.062), 0.094, 0.132);
    }
  }
}

// Leaded panes share the same four-room strip, inset by half a texel.
// The lintel, deep sill and shutters cast real shadows on the reveal.
export function casement(
  b: Joinery,
  p: Wall,
  bottom: number,
  w: number,
  h: number,
  room: number,
  shutters = true
) {
  const r = w * 0.5,
    top = bottom + h;
  b.quad('amber', p(-r, bottom, 0.025), p(r, bottom, 0.025), p(r, top, 0.025), p(-r, top, 0.025));
  const uv = b.batches.get('amber')!.uvs;
  const a = (room % 4) * 0.25 + 0.004,
    c = a + 0.242;
  uv.splice(uv.length - 8, 8, a, 0.994, c, 0.994, c, 0.006, a, 0.006);
  rail(b, p, 'walnut', -r - 0.107, r + 0.107, top + 0.044, 0.07, 0.108, 0.191);
  rail(b, p, 'oak', -r - 0.148, r + 0.148, bottom - 0.026, 0.118, 0.092, 0.283);
  rail(b, p, 'ebony', -r - 0.091, r + 0.091, bottom - 0.097, 0.061, 0.063, 0.179);
  post(b, p, 'ebony', 0, bottom, top, 0.054, 0.036, 0.05);
  rail(b, p, 'ebony', -r, r, bottom + 0.59 * h, 0.05, 0.035, 0.063);
  for (const side of [-1, 1]) {
    post(b, p, 'walnut', side * (r + 0.032), bottom, top, 0.054, 0.077, 0.146);
    b.beam(
      'ebony',
      p(side * r * 0.72, bottom - 0.28, 0.02),
      p(side * r * 0.72, bottom - 0.073, 0.177),
      0.072,
      0.091
    );
    if (!shutters) continue;
    const l = r + 0.096,
      u = r + 0.48;
    // An open oak shutter with iron pintles. Give the halves unequal rake.
    const wing: Wall = (x, y, z) => p(side * x, y, z + (x - l) * (side === 1 ? 0.157 : 0.285));
    for (let j = 0; j < 4; j++)
      post(
        b,
        wing,
        'walnut',
        l + 0.048 + 0.096 * j,
        bottom + 0.025,
        top - 0.019,
        0.037,
        0.092,
        0.052
      );
    for (const y of [bottom + 0.145, top - 0.145]) {
      rail(b, wing, 'iron', l - 0.03, u - 0.025, y, 0.07, 0.052, 0.024);
      for (const x of [l + 0.021, u - 0.062]) rivet(b, wing, x, y, 0.08);
    }
  }
}

// Canvas hangs between tie points. A continuous hem follows the front
// edge, with a separate scallop for each sewn panel.
export function canopy(
  b: Joinery,
  p: Wall,
  y: number,
  width: number,
  depth: number,
  cloth: Finish,
  panels: number
) {
  const r = width / 2;
  for (const u of [-r + 0.049, r - 0.049]) {
    b.beam('walnut', p(u, y, 0), p(u, y - 0.38, depth), 0.069, 0.075);
    b.beam('iron', p(u, y - 0.74, 0.042), p(u, y - 0.306, 0.7 * depth), 0.045, 0.05);
    b.tube(
      'brass',
      p(u, y - 0.395, depth - 0.014),
      p(u, y - 0.395, depth + 0.087),
      0.058,
      0.031,
      7
    );
  }
  rail(b, p, 'ebony', -r - 0.044, r + 0.044, y - 0.393, depth - 0.022, 0.057, 0.082);
  const step = width / panels;
  for (let i = 0; i < panels; i++) {
    const at = (s: number, t: number, drop = 0) => {
      const u = -r + step * (i + s);
      const v = Math.sin(t * Math.PI);
      const sag =
        0.092 * v + 0.015 * Math.sin(s * Math.PI) * v + 0.025 * (1 - (u * u) / (r * r)) * t;
      return p(u, y - 0.38 * t - sag - drop, 0.032 + t * depth);
    };
    for (let j = 0; j < 4; j++) {
      const a = j / 4,
        c = (j + 1) / 4;
      for (let k = 0; k < 5; k++) {
        const t = k / 5,
          f = (k + 1) / 5;
        b.quad(cloth, at(a, t), at(c, t), at(c, f), at(a, f));
      }
      const sag = (s: number) => 0.091 + 0.082 * Math.sin(s * Math.PI);
      b.quad(cloth, at(a, 1), at(c, 1), at(c, 1, sag(c)), at(a, 1, sag(a)));
      b.quad(
        'leather',
        at(a, 1, sag(a)),
        at(c, 1, sag(c)),
        at(c, 1, sag(c) + 0.023),
        at(a, 1, sag(a) + 0.023)
      );
    }
  }
}

// Small fixed lantern with a rain cap. Return the location of the aperture
// in world coordinates so the light cannot drift from its mount.
export function sconce(b: Joinery, p: Wall, y: number) {
  post(b, p, 'iron', 0, y - 0.073, y + 0.42, 0.051, 0.092, 0.142);
  b.beam('iron', p(0, y + 0.08, 0.083), p(0, y + 0.368, 0.368), 0.044, 0.038);
  b.beam('iron', p(0, y + 0.37, 0.038), p(0, y + 0.37, 0.48), 0.054, 0.057);
  b.tube('brass', p(0, y + 0.36, 0.396), p(0, y + 0.245, 0.396), 0.022, 0.022, 6, false);
  b.lathe(
    'brass',
    p(0, y, 0.396),
    [
      [-0.236, 0.017],
      [-0.203, 0.062],
      [-0.172, 0.131],
      [-0.14, 0.115],
    ],
    6
  );
  b.lathe(
    'flame',
    p(0, y, 0.396),
    [
      [-0.141, 0.106],
      [0.139, 0.136],
    ],
    6
  );
  b.lathe(
    'iron',
    p(0, y, 0.396),
    [
      [0.131, 0.163],
      [0.162, 0.161],
      [0.234, 0.045],
      [0.265, 0.034],
    ],
    6
  );
  for (let i = 0; i < 6; i++) {
    const t = (Math.PI * i) / 3;
    const point = (h: number, r: number): Point => {
      const [x, z0, z] = p(0, y + h, 0.396);
      return [x + r * Math.cos(t), z0, z + r * Math.sin(t)];
    };
    b.tube('iron', point(-0.148, 0.111), point(0.146, 0.142), 0.011, 0.012, 5, false);
  }
  return p(0, y, 0.396);
}

// A shield on two iron hangers. Keep the emblem separate from the blank.
export function escutcheon(b: Joinery, p: Wall, top: number) {
  rail(b, p, 'ebony', -0.57, 0.57, top, 0.139, 0.098, 0.192);
  for (const s of [-1, 1]) {
    b.tube(
      'iron',
      p(s * 0.29, top - 0.012, 0.173),
      p(s * 0.29, top - 0.25, 0.173),
      0.021,
      0.02,
      6,
      false
    );
    rivet(b, p, s * 0.29, top, 0.237);
  }
  const rim = [
    [-0.47, -0.22],
    [0, -0.14],
    [0.47, -0.22],
    [0.433, -0.776],
    [0.323, -0.956],
    [0, -1.158],
    [-0.323, -0.956],
    [-0.433, -0.776],
  ];
  const face: Wall = (u, v, d) => p(u, top + v, 0.15 + d);
  for (let i = 0; i < rim.length; i++) {
    const [x, y] = rim[i],
      [u, v] = rim[(i + 1) % rim.length];
    b.tri('wine', face(x, y, 0.086), face(u, v, 0.086), face(0, -0.55, 0.107));
    b.quad('ebony', face(x, y, 0), face(u, v, 0), face(u, v, 0.086), face(x, y, 0.086));
    b.tube('brass', face(x, y, 0.093), face(u, v, 0.093), 0.02, 0.02, 6, false);
  }
  return face;
}

// Captures can be cropped or use a different pack. Anchor a decoration
// only where the named opaque surface still meets its measured position.
export type WallMarker = { name: string; x: number; z: number; radius: number };
export type SurfaceDraw = {
  name: string;
  positions: Float32Array;
  surface?: { character: boolean; blended: boolean };
};
export function matchWalls(
  draws: readonly SurfaceDraw[],
  sources: readonly WallMarker[],
  minY: number,
  maxY: number
) {
  return sources.map(({ name, x, z, radius }) =>
    draws.some((d) => {
      if (d.name !== name || d.surface?.character || d.surface?.blended) return false;
      const p = d.positions;
      for (let j = 0; j + 2 < p.length; j += 3)
        if (p[j + 1] > minY && p[j + 1] < maxY && Math.hypot(p[j] - x, p[j + 2] - z) < radius)
          return true;
      return false;
    })
  );
}
