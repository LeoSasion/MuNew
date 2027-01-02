// Lorencia World1 in right-handed metres. Lamps, the ironwork below them
// and the light apertures share a single local coordinate frame.
import type { Renderer } from 'raysynapse';
import { Joinery, type Point } from './joinery';
import { mount } from './finishes';

export const crossings = [
  // Centre of the first pier, tangent along the bridge.
  [134, -151, 0, -1],
  [134, -106, 0, 1],
  [112, -128, -1, 0],
  [156, -128, 1, 0],
] as const;

export function quay() {
  const g = new Joinery(),
    glass: Point[] = [];
  function lamp(x: number, y: number, z: number, dx: number, dz: number, short = false) {
    const h = short ? 1.76 : 3.04;
    const reach = short ? 0.58 : 0.79;
    const P = (s: number, b: number, t = 0): Point => [
      x + dx * s - dz * t,
      y + b,
      z + dz * s + dx * t,
    ];
    // Fluted pedestal and the stepped socket of a cast-iron standard.
    g.lathe(
      'iron',
      P(0, 0),
      [
        [0, 0.195],
        [0.056, 0.195],
        [0.09, 0.158],
        [0.22, 0.147],
        [0.276, 0.108],
        [0.4, 0.11],
        [0.46, 0.068],
        [0.66, 0.056],
        [h - 0.19, 0.044],
        [h + 0.02, 0.058],
        [h + 0.094, 0.036],
        [h + 0.19, 0.005],
      ],
      8
    );
    for (const b of [0.26, 0.44, h - 0.45, h - 0.03]) {
      g.lathe(
        'brass',
        P(0, b),
        [
          [0, b < 1 ? 0.13 : 0.064],
          [0.034, b < 1 ? 0.117 : 0.065],
        ],
        8
      );
    }
    // Swanneck, a curled brace below it and a suspended six-pane lamp.
    let prev = P(0, h - 0.04),
      curl = P(0.028, h - 0.49);
    for (let i = 1; i <= 7; i++) {
      const t = i / 7,
        q = P(t * reach, h - 0.04 + 0.106 * Math.sin(Math.PI * t));
      g.tube('iron', prev, q, 0.027, 0.027, 6, false);
      prev = q;
      const e = P(
        0.028 + 0.72 * reach * (1 - Math.cos(t * 1.57)),
        h - 0.49 + 0.54 * Math.sin(t * 1.57)
      );
      g.tube('iron', curl, e, 0.019, 0.019, 5, false);
      curl = e;
    }
    g.tube('brass', prev, P(reach, h - 0.154), 0.017, 0.022, 6, false);
    const base = P(reach, h - 0.68);
    g.lathe(
      'iron',
      base,
      [
        [0, 0.018],
        [0.069, 0.058],
        [0.117, 0.196],
        [0.154, 0.185],
        [0.168, 0.126],
      ],
      6
    );
    g.lathe(
      'flame',
      base,
      [
        [0.153, 0.123],
        [0.412, 0.163],
      ],
      6
    );
    g.lathe(
      'brass',
      base,
      [
        [0.403, 0.183],
        [0.423, 0.216],
        [0.45, 0.199],
      ],
      6
    );
    g.lathe(
      'iron',
      base,
      [
        [0.446, 0.211],
        [0.476, 0.124],
        [0.55, 0.041],
      ],
      6
    );
    for (let i = 0; i < 6; i++) {
      const a = (i * Math.PI) / 3;
      const edge = (r: number, b: number): Point => [
        base[0] + r * Math.cos(a),
        base[1] + b,
        base[2] - r * Math.sin(a),
      ];
      g.tube('iron', edge(0.125, 0.146), edge(0.17, 0.417), 0.014, 0.012, 4, false);
    }
    glass.push([base[0], base[1] + 0.233, base[2]]);
  }
  for (const [x, z, dx, dz] of crossings) {
    for (const sign of [-1, 1]) {
      const nx = -dz * sign,
        nz = dx * sign;
      const p = (s: number, y: number): Point => [
        x + nx * 2.61 + dx * s,
        y,
        z + nz * 2.61 + dz * s,
      ];
      for (let i = 0; i <= 4; i++) {
        const t = 0.3 + i * 3.85;
        const [a, , c] = p(t, 0);
        if (i === 2 || i === 4) lamp(a, 2.595, c, -nx, -nz, true);
        else
          g.lathe(
            'brass',
            p(t, 2.57),
            [
              [0, 0.087],
              [0.157, 0.074],
              [0.22, 0.097],
              [0.37, 0.008],
            ],
            6
          );
        if (!i) continue;
        for (const h of [2.14, 2.57]) g.beam('iron', p(t - 3.85, h), p(t, h), 0.055, 0.052);
        for (let j = 1; j <= 13; j++) {
          const s = t - (j * 3.85) / 14;
          g.tube('iron', p(s, 1.819), p(s, 2.61), 0.022, 0.018, 4, false);
          if (j % 2 === 1) g.tube('iron', p(s, 2.59), p(s, 2.81), 0.056, 0.003, 4);
        }
      }
    }
  }
  // On edges and corners, outside the central footpaths. Keep the sight
  // lines through the portcullises and the inn's threshold clear.
  for (const [x, z, dx, dz] of [
    [130.1, -129.86, 1, 0],
    [137.92, -134.65, -1, 0],
    [138.83, -123.64, -1, 0],
    [141.85, -116.31, 1, 0],
    [147.94, -118.54, 0, 1],
    [150.04, -132.55, -1, 0],
    [130.37, -141.94, 1, 0],
    [137.55, -144.21, -1, 0],
    [131.03, -114.18, 1, 0],
    [120.13, -119.62, 1, 0],
    [117.42, -131.1, 0, 1],
    [118.66, -140.61, 1, 0],
    [136.32, -207.84, 1, 0],
    [144.76, -214.73, -1, 0],
  ])
    lamp(x, 1.636, z, dx, dz);
  return { g, glass };
}

export async function lightQuays(r: Renderer) {
  const { g, glass } = quay();
  const { models } = await mount(r, g, new Joinery(), 'Lorencia street');
  const shade = models[[...g.batches.keys()].indexOf('flame')].material();
  shade.emissive = [6.2, 3.05, 1.05];
  for (const [i, position] of glass.entries()) {
    const n = i < 16 ? 24 : 34;
    r.addLight({ position, range: 7.65, radius: 0.32, intensity: [n, n * 0.548, n * 0.224] });
  }
  // Broad breaks in the cloud cover over the forest and the burial ground.
  // Keep the same incidence angle across the map, away from the inn.
  for (const [x, z] of [
    [63.3, -123],
    [75.5, -100.3],
    [184, -134.5],
    [211.5, -146.5],
    [140, -213],
  ])
    r.addLight({
      position: [x - 2.8, 8.6, z - 2.55],
      direction: [0.42, -1, 0.43],
      inner: 0.29,
      outer: 0.88,
      range: 14,
      radius: 1.3,
      intensity: [14, 22, 28],
    });
}
