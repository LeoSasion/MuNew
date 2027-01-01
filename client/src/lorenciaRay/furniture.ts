import type { Joinery, Point } from './joinery';
import { drop } from './proportion';

// S6 chair placements in the dining hall only. Local +Z points out of the
// seat, so a chair keeps its original yaw, including the ones pulled askew.
const seats = [
  [125.5, -127.5, 90],
  [127.5, -126.5, 210],
  [126.5, -126.5, 150],
  [121.5, -126.5, 0],
  [122.5, -126.5, 0],
  [122.5, -124.5, -180],
  [121.5, -124.5, 120],
  [125.5, -123.5, -30],
  [121.5, -130.5, 0],
  [122.5, -130.5, 300],
  [122.5, -128.5, 150],
  [121.5, -128.5, 150],
  [127.5, -129.5, 0],
  [125.5, -128.5, 60],
  [126.5, -129.5, 360],
];

function chair(b: Joinery, x: number, z: number, degrees: number) {
  const t = (degrees * Math.PI) / 180,
    c = Math.cos(t),
    s = Math.sin(t);
  const p = (u: number, y: number, v: number): Point => [x + c * u + s * v, y, z + c * v - s * u];
  const back = -0.247;
  for (const side of [-1, 1]) {
    const u = 0.0025 + side * 0.1617;
    // Low stretchers meet the centres of the original stiles.
    b.beam('walnut', p(u, 1.798, back), p(u, 1.798, 0.203), 0.034, 0.043);
    b.beam('oak', p(u, 2.04, back), p(u, 2.04, 0.203), 0.041, 0.052);
    const post = p(u, 2.758, back);
    b.lathe(
      'oak',
      post,
      [
        [-0.014, 0.054],
        [0.007, 0.061],
        [0.023, 0.037],
        [0.036, 0.036],
        [0.066, 0.019],
        [0.077, 0],
      ],
      8
    );
    b.lathe(
      'brass',
      post,
      [
        [0.017, 0.048],
        [0.025, 0.04],
      ],
      8,
      false
    );
    // A tenoned lower rail and shallow arch replace the plane of the
    // original fretwork with a padded insert finished on both sides.
    b.beam('oak', p(0, 2.72, back), p(u, 2.644, back), 0.073, 0.065);
    b.beam('walnut', p(0, 2.685, back), p(u, 2.613, back), 0.065, 0.048);
  }
  b.beam('walnut', p(-0.16, 1.823, 0), p(0.16, 1.823, 0), 0.035, 0.042);
  b.beam('oak', p(-0.148, 2.244, back), p(0.148, 2.244, back), 0.064, 0.046);
  // Dark tongue moulding along the edges of the original rectangular seat.
  for (const v of [-0.276, 0.253])
    b.beam('ebony', p(-0.216, 2.081, v), p(0.22, 2.081, v), 0.023, 0.022);
  for (const u of [-0.204, 0.211])
    b.beam('ebony', p(u, 2.081, -0.285), p(u, 2.081, 0.263), 0.022, 0.021);
  b.beam('leather', p(-0.137, 2.427, back), p(0.137, 2.427, back), 0.038, 0.374);
  for (const side of [-1, 1]) {
    const panel = (w: number, h: number, d: number) => [
      p(-w, 2.43 - h, back + side * d),
      p(w, 2.43 - h, back + side * d),
      p(w, 2.43 + h, back + side * d),
      p(-w, 2.43 + h, back + side * d),
    ];
    const frame = panel(0.13, 0.18, 0.018);
    const cushion = panel(0.107, 0.158, 0.036);
    for (let j = 0; j < 4; j++) {
      const k = (j + 1) % 4;
      if (side === 1) b.quad('leather', frame[j], frame[k], cushion[k], cushion[j]);
      else b.quad('leather', frame[k], frame[j], cushion[j], cushion[k]);
    }
    b.quad(
      'leather',
      cushion[0],
      cushion[side === 1 ? 1 : 3],
      cushion[2],
      cushion[side === 1 ? 3 : 1]
    );
    // Pressed lozenge and copper tacks. Leave a broad area of worn hide
    // between the ornament and the carved top rail.
    const lozenge = (a: number, d: number): Point =>
      p(Math.cos(a) * 0.066, 2.43 + Math.sin(a) * 0.094, back + side * d);
    for (let j = 0; j < 4; j++) {
      const a = (j * Math.PI) / 2;
      b.tube('walnut', lozenge(a, 0.036), lozenge(a + Math.PI / 2, 0.036), 0.005, 0.005, 5, false);
      const u = j % 2 === 0 ? -0.098 : 0.098,
        y = j < 2 ? 2.287 : 2.573;
      b.tube('brass', p(u, y, back + 0.034 * side), p(u, y, back + 0.042 * side), 0.009, 0.005, 6);
    }
    b.tube(
      'brass',
      p(0, 2.43, back + 0.034 * side),
      p(0, 2.43, back + 0.045 * side),
      0.022,
      0.009,
      8
    );
  }
}

function trestle(b: Joinery, x: number, z: number) {
  const underside = 2.4277 - drop;
  for (const side of [-1, 1]) {
    const at = x + side * 0.653;
    b.box('walnut', [at, underside - 0.032, z], [0.144, 0.079, 0.83]);
    b.box('oak', [at, 1.847, z], [0.109, 0.076, 0.57]);
    b.box('walnut', [x, underside - 0.044, z + side * 0.34], [1.43, 0.096, 0.054]);
    for (const end of [-1, 1]) {
      b.box('iron', [at, 1.695, z + end * 0.281], [0.113, 0.049, 0.155]);
      b.tube(
        'brass',
        [at + side * 0.044, 1.847, z + end * 0.215],
        [at + side * 0.064, 1.847, z + end * 0.215],
        0.019,
        0.012,
        8
      );
    }
  }
  b.box('walnut', [x, 1.875, z], [1.6, 0.1, 0.098]);
  for (const side of [-1, 1]) b.box('oak', [x + side * 0.746, 1.875, z], [0.029, 0.157, 0.042]);
}

// A continuous mitred apron follows the original perimeter, including the
// seven facets on each semi-circular end. Top 18 mm stay clear for the lip.
function edge(b: Joinery, x: number, z: number, dx: number, dz: number, round: boolean) {
  const rim = (u: number, v: number): Point => [
    x + dx * u - dz * v,
    2.513 - drop,
    z + dz * u + dx * v,
  ];
  const points = round
    ? Array.from({ length: 8 }, (_, i) =>
        rim(Math.cos((i * Math.PI) / 7) * 1.0184, Math.sin((i * Math.PI) / 7) * 1.0184)
      )
    : [
        rim(1.018, 0.515),
        rim(-1.018, 0.515),
        rim(-1.018, -0.515),
        rim(1.018, -0.515),
        rim(1.018, 0.515),
      ];
  const ring = ([a, h, c]: Point, offset: number, height: number): Point => [
    a + (a - x) * offset,
    h + height,
    c + (c - z) * offset,
  ];
  // The round table already has a studded iron rim in tabletop.ts.
  // Seat the curved apron behind it, with a stepped return underneath.
  const profile = round
    ? [
        [-0.026, -0.073],
        [-0.026, -0.105],
        [-0.029, -0.111],
        [-0.036, -0.117],
        [-0.036, -0.123],
        [-0.041, -0.137],
        [-0.068, -0.137],
        [-0.068, -0.076],
      ]
    : [
        [-0.006, -0.018],
        [0.009, -0.029],
        [0.009, -0.047],
        [0.005, -0.052],
        [0.008, -0.063],
        [0.008, -0.083],
        [-0.014, -0.098],
      ];
  for (let i = 1; i < points.length; i++) {
    const path = (p: Point) => profile.map(([d, h]) => ring(p, d, h));
    const a = path(points[i - 1]),
      c = path(points[i]);
    for (let j = 1; j < a.length; j++)
      b.quad(
        j === 3 ? 'brass' : j === 4 ? 'ebony' : j === 6 ? 'walnut' : 'oak',
        a[j - 1],
        c[j - 1],
        c[j],
        a[j]
      );
  }
}

export function furniture(b: Joinery) {
  for (const [x, z, a] of seats) chair(b, x, z, a);
  for (const z of [-125.5, -129.5]) {
    trestle(b, 122, z);
    edge(b, 122, z, 1, 0, false);
  }
  // The eastern table is two trestles pushed together. Finish the outside
  // only, with no trim through the seam or protruding into the wall.
  for (const z of [-127.5, -128.5]) trestle(b, 128, z);
  for (const z of [-129.015, -126.985]) {
    b.box('oak', [128, 2.353, z], [2.016, 0.041, 0.021]);
    b.box('ebony', [128, 2.329, z], [2.012, 0.013, 0.019]);
  }
  edge(b, 126.996, -128.0476, 0, 1, true);
  edge(b, 124.899, -122.35, 1, 0, true);
  edge(b, 124.88, -122.361, -1, 0, true);
  for (const [x, z] of [
    [124.948, -122.095],
    [124.85, -122.61],
    [126.741, -127.999],
  ]) {
    b.box('oak', [x, 1.802, z], [0.363, 0.049, 0.363]);
    b.box('walnut', [x, 2.277, z], [0.285, 0.105, 0.285]);
    b.box('iron', [x, 2.242, z], [0.292, 0.023, 0.292]);
  }
}
