import { floor, lift } from './proportion';
import type { Joinery, Point, Finish } from './joinery';

// The six original sloping battens are still inside these pilasters.
// The new stepped mouldings stop behind the old 70 cm worktop lip.
export function counter(b: Joinery) {
  const rail = (m: Finish, y: number, z: number, h: number, d: number) =>
    b.box(m, [124.5, y, z], [6.066, h, d]);
  // Worn bullnose on the serving side. The napkin drapes in front of
  // this return, with its hem kept clear of the upper rail.
  const edge = [
    [2.697, -134.156],
    [2.699, -134.14],
    [2.695, -134.132],
    [2.685, -134.127],
    [2.671, -134.131],
    [2.66, -134.14],
    [2.654, -134.155],
  ];
  for (let i = 1; i < edge.length; i++) {
    const [y, z] = edge[i - 1],
      [a, c] = edge[i];
    b.quad(
      i === 5 ? 'brass' : i === 6 ? 'ebony' : 'oak',
      [121.482, y, z],
      [121.482, a, c],
      [127.517, a, c],
      [127.517, y, z]
    );
  }
  rail('walnut', 2.532, -134.313, 0.137, 0.224);
  rail('oak', 2.579, -134.228, 0.041, 0.129);
  rail('brass', 2.623, -134.153, 0.016, 0.026);
  rail('walnut', 2.67, -134.158, 0.056, 0.034);
  rail('oak', 2.692, -134.15, 0.013, 0.035);
  rail('walnut', 1.723, -134.32, 0.14, 0.221);
  rail('oak', 1.8, -134.328, 0.047, 0.19);
  for (const x of [123.5, 125.5]) {
    b.box('ebony', [x, 2.14, -134.29], [0.049, 0.65, 0.034]);
    b.box('oak', [x, 2.14, -134.272], [0.024, 0.65, 0.024]);
  }
  const stud = (x: number, y: number, z: number, r: number) =>
    b.tube('brass', [x, y, z], [x, y, z + 0.014], r, r * 0.63, 8);
  for (const x of [122.5, 124.5, 126.5]) {
    // Frame a recessed panel with a stepped octagonal bevel.
    function panel(m: Finish, w: number, h: number, z: number, inset: number, step: number) {
      const corner = 0.086;
      const loop = (a: number, t: number, d: number): Point[] => [
        [x - a + corner, 2.14 - t, d],
        [x + a - corner, 2.14 - t, d],
        [x + a, 2.14 - t + corner, d],
        [x + a, 2.14 + t - corner, d],
        [x + a - corner, 2.14 + t, d],
        [x - a + corner, 2.14 + t, d],
        [x - a, 2.14 + t - corner, d],
        [x - a, 2.14 - t + corner, d],
      ];
      const a = loop(w, h, z),
        c = loop(w - inset, h - inset, z + step);
      for (let j = 0; j < 8; j++) {
        const k = (j + 1) % 8;
        b.quad(m, a[j], a[k], c[k], c[j]);
      }
    }
    b.box('walnut', [x, 2.14, -134.356], [2, 0.66, 0.13]);
    panel('oak', 0.554, 0.306, -134.298, 0.051, 0.046);
    panel('brass', 0.503, 0.255, -134.252, 0.011, 0.002);
    panel('ebony', 0.492, 0.244, -134.25, 0.024, -0.039);
    // A central beaten-metal rosette, with a dark socket and domed boss.
    for (let j = 0; j < 8; j++) {
      const petal = (i: number, s: number, z: number): Point => [
        x + s * Math.cos((i * Math.PI) / 4),
        2.14 + s * Math.sin((i * Math.PI) / 4),
        z,
      ];
      const tip = petal(j, j % 2 ? 0.123 : 0.171, -134.285),
        ridge = petal(j, 0.071, -134.251),
        o: Point = [x, 2.14, -134.239];
      for (const s of [1, -1]) {
        const edge = petal(j + s * 0.5, 0.057, -134.286);
        b.tri('brass', tip, edge, ridge);
        b.tri('brass', o, ridge, edge);
      }
    }
    b.tube('iron', [x, 2.14, -134.29], [x, 2.14, -134.236], 0.042, 0.036, 12);
    stud(x, 2.14, -134.236, 0.026);
    for (const s of [-1, 1]) {
      const u = x + s * 0.659;
      b.box('oak', [u, 2.15, -134.302], [0.153, 0.787, 0.157]);
      b.box('walnut', [u, 2.132, -134.218], [0.081, 0.606, 0.025]);
      for (const y of [1.843, 2.431]) {
        b.box('ebony', [u, y, -134.284], [0.206, 0.064, 0.207]);
        b.box('brass', [u, y, -134.28], [0.214, 0.019, 0.219]);
      }
      for (const y of [1.918, 2.358]) stud(u, y, -134.203, 0.019);
      b.tube('iron', [u, 1.845, -134.238], [u, 1.898, -134.041], 0.037, 0.026, 8);
      b.tube('brass', [u - 0.037, 1.895, -134.041], [u + 0.037, 1.895, -134.041], 0.038, 0.038, 12);
    }
  }
  b.tube('brass', [121.715, 1.895, -134.041], [127.285, 1.895, -134.041], 0.025, 0.025, 14);
  for (const x of [121.73, 127.27])
    b.tube('iron', [x - 0.018, 1.895, -134.041], [x + 0.018, 1.895, -134.041], 0.046);
  for (const [x, y, z] of [
    [122.49, 2.164, -133.51],
    [124.5, 2.185, -133.414],
    [126.548, 2.185, -133.434],
  ]) {
    const p: Point = [x, y + lift, z];
    b.lathe(
      'walnut',
      p,
      [
        [-0.07, 0.184],
        [-0.061, 0.214],
        [-0.021, 0.218],
        [0.005, 0.202],
      ],
      32
    );
    b.lathe(
      'brass',
      p,
      [
        [-0.051, 0.218],
        [-0.039, 0.22],
      ],
      32,
      false
    );
    b.lathe(
      'leather',
      p,
      [
        [0, 0.202],
        [0.008, 0.209],
        [0.018, 0.211],
        [0.031, 0.211],
        [0.037, 0.208],
        [0.043, 0.209],
        [0.054, 0.193],
        [0.061, 0.163],
        [0.062, 0.145],
        [0.058, 0.078],
        [0.055, 0.038],
        [0.046, 0.018],
        [0.045, 0],
      ],
      36
    );
    // A welt follows the join between the seat and the side panel. Dish
    // the centre into a single recessed button rather than a flat cap.
    b.lathe(
      'ebony',
      p,
      [
        [0.034, 0.208],
        [0.038, 0.212],
        [0.043, 0.207],
      ],
      36,
      false
    );
    b.lathe(
      'walnut',
      p,
      [
        [0.045, 0.02],
        [0.051, 0.019],
        [0.053, 0],
      ],
      12,
      false
    );
    tripod(b, p);
    for (let j = 0; j < 12; j++) {
      const v = (r: number): Point => [
        x + r * Math.cos((j * Math.PI) / 6),
        y + lift + 0.027,
        z + r * Math.sin((j * Math.PI) / 6),
      ];
      b.tube('brass', v(0.202), v(0.217), 0.01, 0.006, 6);
    }
  }
  // Reuse the measured head centres of the original octagonal kegs.
  for (const [x, y, z, r] of [
    [126.949, 2.646, -135.892, 0.33],
    [126.451, 2.045, -135.85, 0.376],
    [127.3, 2.045, -135.684, 0.396],
  ]) {
    const head = (m: Finish, a: number, h: number, r1: number, r2: number) =>
      b.tube(m, [x, y, z + a], [x, y, z + a + h], r1 * r, r2 * r, 16);
    head('iron', -0.086, 0.11, 1.069, 1.006);
    head('brass', 0.023, 0.014, 1.01, 0.966);
    head('ebony', 0.036, 0.014, 0.922, 0.89);
    head('oak', 0.049, 0.009, 0.845, 0.836);
    for (let i = -2; i <= 2; i++) {
      const dx = r * (0.098 + i * 0.296),
        len = 2 * Math.sqrt((r * 0.829) ** 2 - dx ** 2);
      b.box('ebony', [x + dx, y, z + 0.059], [0.006, len, 0.004]);
    }
    const h = y - 0.13;
    b.tube('brass', [x, h, z + 0.053], [x, h, z + 0.099], 0.071, 0.043);
    b.tube('brass', [x, h, z + 0.095], [x, h, z + 0.203], 0.024);
    b.tube('brass', [x, h - 0.055, z + 0.195], [x, h + 0.049, z + 0.195], 0.028, 0.018);
    b.tube('walnut', [x - 0.057, h + 0.049, z + 0.195], [x + 0.057, h + 0.049, z + 0.195], 0.019);
  }
}

// Three splayed legs already exist in the map. Follow the axis of each
// original square timber for its ferrules and the triangular foot rest.
function tripod(b: Joinery, [x, y, z]: Point) {
  const short = x < 123;
  const feet = short
    ? [
        [-0.166, -0.096],
        [0, 0.197],
        [0.167, -0.096],
      ]
    : [
        [-0.001, 0.198],
        [0.177, -0.123],
        [-0.178, -0.101],
      ];
  const joints = short
    ? [
        [-0.061, -0.035],
        [-0.001, 0.077],
        [0.062, -0.035],
      ]
    : [
        [-0.001, 0.073],
        [0.074, -0.038],
        [-0.065, -0.048],
      ];
  const brace = feet.map(([u, v], i) => {
    const at = (h: number): Point => {
      const t = h / (y - floor - 0.099);
      return [x + u + (joints[i][0] - u) * t, floor + h, z + v + (joints[i][1] - v) * t];
    };
    b.tube('iron', at(0.017), at(0.061), 0.058, 0.054, 10);
    b.tube('walnut', at(0.154), at(0.218), 0.058, 0.058, 10);
    b.tube('brass', at(0.159), at(0.17), 0.06, 0.06, 10, false);
    b.tube('walnut', at(0.414), at(0.52), 0.052, 0.071, 10);
    b.tube('oak', at(0.395), at(0.424), 0.057, 0.062, 10);
    return at(0.193);
  });
  for (let i = 0; i < 3; i++) b.tube('oak', brace[i], brace[(i + 1) % 3], 0.022, 0.022, 10, false);
}
