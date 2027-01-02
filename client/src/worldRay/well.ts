import { Joinery } from './joinery';
import { pitch, ridge, type SlateRoof, type RoofFrame } from './roof';
import { shifted, type Wall } from './facade';
import { pin } from './fittings';
import { hash } from './material';
import { trailingVine } from './creeper';

const tau = 2 * Math.PI;
// A wedge has a small chamfer on the lip. Shorter faces on the inner
// radius maintain a clear shaft, even when viewed from directly above.
function course(
  b: Joinery,
  p: Wall,
  n: number,
  phase: number,
  lo: number,
  h: number,
  r: number,
  cap = false
) {
  const inner = cap ? 0.486 : 0.516;
  for (let i = 0; i < n; i++) {
    const start = ((i + phase) * tau) / n + 0.009,
      end = ((i + 1 + phase) * tau) / n - 0.009;
    const z = r + 0.019 * hash(i, n),
      high = lo + h - 0.009 * hash(n, i);
    const m = cap || hash(n + 3, i) < 0.47 ? 'limestone' : 'basalt';
    const v = (a: number, y: number, d: number) => p(d * Math.sin(a), y, d * Math.cos(a));
    const ring = [
      [inner, lo],
      [z - 0.016, lo],
      [z, lo + 0.014],
      [z, high - 0.021],
      [z - 0.025, high],
      [inner + 0.018, high],
      [inner, high - 0.017],
    ];
    const face = (a: number) => ring.map(([d, y]) => v(a, y, d));
    const left = face(start),
      right = face(end);
    for (let j = 0; j < ring.length; j++) {
      const k = (j + 1) % ring.length;
      b.quad(m, left[j], right[j], right[k], left[k]);
    }
    for (let j = 1; j < ring.length - 1; j++) {
      b.tri(m, left[0], left[j], left[j + 1]);
      b.tri(m, right[0], right[j + 1], right[j]);
    }
  }
}

function pail(b: Joinery, p: Wall, y: number) {
  for (let i = 0; i < 14; i++) {
    const stave = (j: number, t: number) => {
      const a = (j * tau) / 14,
        r = 0.125 + 0.043 * t;
      return p(r * Math.sin(a), y + 0.29 * t, r * Math.cos(a));
    };
    b.quad(
      i % 3 ? 'walnut' : 'oak',
      stave(i + 0.02, 0),
      stave(i + 0.98, 0),
      stave(i + 0.98, 1),
      stave(i + 0.02, 1)
    );
  }
  b.lathe(
    'shadow',
    p(0, y, 0),
    [
      [0, 0.121],
      [0.027, 0.123],
    ],
    14
  );
  for (const t of [0.136, 0.825]) {
    const r = 0.132 + 0.043 * t;
    b.lathe(
      'iron',
      p(0, y, 0),
      [
        [0.29 * t - 0.016, r],
        [0.29 * t + 0.016, r + 0.005],
      ],
      14,
      false
    );
  }
  // The wire bail passes through both lugs and the end of the rope.
  const at = (i: number) =>
    p(0.172 * Math.cos((i * Math.PI) / 14), y + 0.25 + 0.182 * Math.sin((i * Math.PI) / 14), 0);
  for (let i = 0; i < 14; i++) pin(b, 'iron', at(i), at(i + 1), 0.009);
}

// Metre-scale draw well. Origin is at ground level, directly below the
// windlass. Positive depth faces the operator, with the axle running along U.
export function drawWell(b: Joinery, p: Wall) {
  const pole = 0.65,
    axle = 1.552;
  const shaft = (u: number) => p(u, axle, 0);
  // Dark recessed mortar in each joint, with a plane of water below.
  b.lathe(
    'basalt',
    p(0, 0, 0),
    [
      [0, 0.721],
      [0.747, 0.721],
      [0.781, 0.755],
    ],
    32,
    false
  );
  b.lathe(
    'pool',
    p(0, 0, 0),
    [
      [0.089, 0.544],
      [0.093, 0.544],
    ],
    24
  );
  for (let i = 0; i < 4; i++) course(b, p, 13, 0.51 * (i % 2), 0.008 + i * 0.191, 0.185, 0.759);
  course(b, p, 12, 0.22, 0.767, 0.172, 0.82, true);
  for (const s of [-1, 1]) {
    const x = s * pole;
    b.beam('walnut', p(x, 0.91, 0), p(x, 2.476, 0), 0.156, 0.178);
    for (const y of [1.023, 1.43, 1.656, 2.176])
      b.beam('iron', p(x, y - 0.035, 0), p(x, y + 0.035, 0), 0.205, 0.225);
    for (const v of [-1, 1]) {
      b.beam('walnut', p(x, 1.722, 0.05 * v), p(x, 2.008, 0.523 * v), 0.087, 0.092);
      b.beam('oak', p(x, 2.564, 0), p(x, 2.002, 0.754 * v), 0.124, 0.123);
      pin(b, 'brass', p(x - 0.105, 1.755, 0.065 * v), p(x + 0.105, 1.755, 0.065 * v), 0.021);
    }
    b.beam('ebony', p(x, 2.01, -0.706), p(x, 2.01, 0.706), 0.119, 0.107);
    b.tube('iron', shaft(x - 0.114), shaft(x + 0.114), 0.115, 0.115, 12);
  }
  b.tube('oak', shaft(-0.93), shaft(0.813), 0.083, 0.083, 16);
  for (const s of [-1, 1]) b.tube('iron', shaft(0.283 * s), shaft(0.319 * s), 0.117, 0.117, 12);
  const cord = (t: number) =>
    p(-0.21 + (0.022 * t) / tau, axle + 0.096 * Math.sin(t), 0.096 * Math.cos(t));
  for (let i = 0; i < 18 * 12; i++)
    pin(b, 'flax', cord((i * tau) / 12), cord(((i + 1) * tau) / 12), 0.011, 6);
  pin(b, 'flax', cord(18 * tau), p(0.186, 1.182, 0.096), 0.012);
  pail(b, shifted(p, 0.186, 0.096), 0.753);
  const crank = p(-0.865, 1.297, 0.153);
  b.beam('iron', shaft(-0.865), crank, 0.053, 0.059);
  b.tube('brass', crank, p(-1.081, 1.297, 0.153), 0.041, 0.046, 8);
  // Reuse the same lapped courses as the houses at a smaller gauge.
  const roof: RoofFrame = (across, y, along) => p(-along, y, across);
  const slate: SlateRoof = {
    run: 0.736,
    rise: 0.585,
    base: 2.066,
    length: 1.913,
    width: 0.2,
    exposure: 0.161,
    columns: 2,
    rows: 2,
    slate: 'slate',
    timber: 'ebony',
    seam: 'brass',
  };
  for (const s of [-1, 1] as const) {
    b.beam('walnut', p(-0.951, 2.043, s * 0.712), p(0.951, 2.043, s * 0.712), 0.096, 0.124);
    pitch(b, roof, slate, s);
    for (const u of [-0.949, 0.949])
      b.beam('walnut', p(u, 2.661, 0), p(u, 2.02, 0.816 * s), 0.059, 0.101);
  }
  ridge(b, roof, slate, 0.62);
  for (let i = 0; i < 4; i++)
    trailingVine(b, shifted(p, 0.59 + 0.052 * i, 0.79), 2.06, 0.23 + 0.51 * hash(7, i), 17 * i + 3);
}
