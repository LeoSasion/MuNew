import type { Joinery, Point } from './joinery';

// Heights are the luminous centres. The first two hooks land on the truss
// in front of the counter. The others pick up posts or the masonry at the ends.
export const pendants: Point[] = [
  [123.12, 3.918, -133.207],
  [126.02, 3.786, -133.236],
];
export const brackets: Point[] = [
  [128.61, 3.357, -133.088],
  [121.381, 3.39, -125],
  [128.675, 3.37, -122.06],
  [121.38, 3.34, -129],
];
export const crown: Point = [125.14, 3.887, -125.148];

function candle(b: Joinery, [x, y, z]: Point) {
  const p: Point = [x, y, z];
  b.lathe(
    'brass',
    p,
    [
      [-0.192, 0.019],
      [-0.157, 0.086],
      [-0.141, 0.084],
      [-0.136, 0.048],
    ],
    10
  );
  b.lathe(
    'wax',
    p,
    [
      [-0.141, 0.043],
      [-0.062, 0.041],
      [-0.045, 0.039],
      [-0.051, 0.021],
    ],
    10
  );
  b.tube('ink', [x, y - 0.054, z], [x, y - 0.023, z], 0.005, 0.004, 5);
  b.lathe(
    'flame',
    p,
    [
      [-0.037, 0.007],
      [-0.023, 0.021],
      [0.002, 0.019],
      [0.056, 0.004],
      [0.071, 0],
    ],
    8
  );
}
function cage(b: Joinery, p: Point) {
  const [x, y, z] = p;
  candle(b, p);
  b.lathe(
    'iron',
    p,
    [
      [-0.306, 0.019],
      [-0.27, 0.047],
      [-0.246, 0.037],
      [-0.205, 0.151],
      [-0.174, 0.146],
    ],
    8
  );
  b.lathe(
    'brass',
    p,
    [
      [-0.19, 0.155],
      [-0.166, 0.15],
    ],
    8
  );
  b.lathe(
    'iron',
    p,
    [
      [0.147, 0.151],
      [0.178, 0.17],
      [0.197, 0.161],
      [0.25, 0.071],
      [0.29, 0.052],
      [0.31, 0.017],
    ],
    8
  );
  b.lathe(
    'brass',
    p,
    [
      [0.15, 0.161],
      [0.17, 0.177],
      [0.179, 0.171],
    ],
    8,
    false
  );
  const ring = (i: number, h: number, r = 0.141): Point => [
    x + Math.cos((i * Math.PI) / 4) * r,
    y + h,
    z + Math.sin((i * Math.PI) / 4) * r,
  ];
  for (let i = 0; i < 8; i++) {
    b.tube('iron', ring(i, -0.178), ring(i, 0.161), 0.011, 0.012, 6, false);
    b.tube('brass', ring(i, -0.172), ring(i + 0.5, -0.075, 0.131), 0.006, 0.006, 5, false);
    b.tube('brass', ring(i + 1, -0.172), ring(i + 0.5, -0.075, 0.131), 0.006, 0.006, 5, false);
  }
}
export function lamps(b: Joinery, high: Joinery) {
  for (const p of brackets) {
    const [x, y, z] = p,
      dx = x > 125 ? 1 : -1,
      wall = x > 125 ? 129.11 : 120.89;
    b.box('iron', [wall - dx * 0.119, y + 0.181, z], [0.25, 0.4, 0.1]);
    b.beam('iron', [x, y + 0.308, z], [wall, y + 0.308, z], 0.039, 0.054);
    b.tube(
      'brass',
      [x + dx * 0.033, y + 0.306, z],
      [wall - dx * 0.106, y + 0.054, z],
      0.016,
      0.024,
      8
    );
    cage(b, p);
  }
  for (const p of pendants) {
    const [x, y, z] = p;
    high.tube('iron', [x, y + 0.29, z], [x, 4.835, z], 0.015);
    high.box('iron', [x, 4.777, z], [0.148, 0.058, 0.168]);
    for (const h of [0.342, 0.405, 0.468])
      high.tube('brass', [x, y + h, z], [x, y + h + 0.025, z], 0.028);
    cage(high, p);
  }
  // Eight lights around a forged, hollow ring. Four stays run up to the pin
  // rather than across the flames. Hide the entire assembly with the cutaway.
  const [x, y, z] = crown;
  const ring = (i: number, h: number, r = 0.649): Point => [
    x + Math.cos((i * Math.PI) / 4) * r,
    y + h,
    z + Math.sin((i * Math.PI) / 4) * r,
  ];
  high.lathe(
    'iron',
    crown,
    [
      [-0.323, 0.018],
      [-0.279, 0.067],
      [-0.212, 0.044],
      [-0.141, 0.072],
      [-0.12, 0.044],
      [0.339, 0.024],
      [0.41, 0.065],
      [0.488, 0.039],
      [0.956, 0.023],
    ],
    12
  );
  high.lathe(
    'brass',
    crown,
    [
      [0.327, 0.031],
      [0.396, 0.08],
      [0.445, 0.07],
    ],
    12
  );
  for (let i = 0; i < 8; i++) {
    high.beam('iron', ring(i, -0.221), ring(i + 1, -0.221), 0.067, 0.094);
    for (const h of [-0.258, -0.182])
      high.tube('brass', ring(i, h, 0.684), ring(i + 1, h, 0.684), 0.012, 0.012, 6, false);
    high.tube('brass', ring(i, -0.217, 0.619), ring(i, -0.217, 0.703), 0.027, 0.019, 6);
    if (i % 2 === 0) {
      high.tube('iron', ring(i, -0.216, 0.606), ring(i, 0.389, 0.043), 0.015, 0.012, 7);
      high.tube('iron', ring(i, -0.211, 0.641), ring(i, -0.196, 0), 0.02, 0.027, 7);
    }
    candle(high, ring(i, i % 2 ? 0.011 : 0));
  }
}
