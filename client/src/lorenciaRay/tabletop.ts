import { drop, taperScale } from './proportion';
import type { Joinery, Point, Finish } from './joinery';
import { stands } from './lantern';

const counter = 2.704;
const longTable = 2.516 - drop;
const roundTable = 2.514 - drop;
const shelf = 3.358;

// A separate thin rim lets the glints move with the viewpoint. Unless noted
// all vessel dimensions are measured from their feet.
function ring(
  b: Joinery,
  m: Finish,
  [x, y, z]: Point,
  h: number,
  r: number,
  t: number,
  sides = 14
) {
  b.tube(m, [x, y + h, z], [x, y + h + t, z], r, r, sides);
}

function handle(
  b: Joinery,
  m: Finish,
  [x, y, z]: Point,
  angle: number,
  grip: number,
  profile: [number, number][]
) {
  const dx = Math.cos(angle),
    dz = Math.sin(angle);
  const path: Point[] = profile.map(([r, h]) => [x + dx * r, y + h, z + dz * r]);
  for (let i = 1; i < path.length; i++) b.tube(m, path[i - 1], path[i], grip, grip, 7);
}

// Vessel profiles in metres. The tankard is 152 mm high and 115 mm
// across the belly, with clearance for a hand under the rim.
function tankard(b: Joinery, base: Point, angle: number, material: Finish = 'walnut') {
  ring(b, 'shadow', base, 0, 0.0568, 0.0017);
  b.lathe(
    material,
    base,
    [
      [0.0012, 0.0516],
      [0.0168, 0.0545],
      [0.0702, 0.0574],
      [0.1375, 0.0481],
      [0.1514, 0.0505],
    ],
    14,
    false
  );
  const binding = material === 'walnut' ? 'pewter' : 'brass';
  ring(b, binding, base, 0.007, 0.0574, 0.0128);
  ring(b, binding, base, 0.1154, 0.0545, 0.0099);
  // Raised lip with the interior of the cup visible from above.
  b.lathe(
    binding,
    base,
    [
      [0.1386, 0.0487],
      [0.1462, 0.0528],
      [0.1525, 0.0516],
      [0.1525, 0.0458],
      [0.1409, 0.0447],
    ],
    14,
    false
  );
  ring(b, 'ink', base, 0.138, 0.0458, 0.0035);
  handle(b, binding, base, angle, 0.0087, [
    [0.0499, 0.0412],
    [0.0771, 0.0342],
    [0.0957, 0.0487],
    [0.0974, 0.105],
    [0.0858, 0.1201],
    [0.0464, 0.1148],
  ]);
}

function pitcher(b: Joinery, base: Point, angle: number) {
  ring(b, 'shadow', base, 0, 0.0767, 0.002);
  b.lathe(
    'ceramic',
    base,
    [
      [0.0013, 0.0605],
      [0.0169, 0.0715],
      [0.0631, 0.0936],
      [0.1079, 0.0988],
      [0.1502, 0.0949],
      [0.184, 0.0735],
      [0.2093, 0.0494],
      [0.2379, 0.0494],
      [0.2529, 0.0624],
      [0.2613, 0.0618],
      [0.2626, 0.0533],
      [0.249, 0.0488],
    ],
    18,
    false
  );
  ring(b, 'ink', base, 0.2444, 0.0481, 0.0046);
  ring(b, 'brass', base, 0.0137, 0.0722, 0.0078, 18);
  ring(b, 'wine', base, 0.0884, 0.1001, 0.0292, 18);
  for (const h of [0.0852, 0.1202, 0.2223])
    ring(b, 'brass', base, h, h > 0.195 ? 0.0513 : 0.1008, 0.0046, 18);
  handle(b, 'brass', base, angle, 0.0098, [
    [0.091, 0.0975],
    [0.1261, 0.1001],
    [0.1443, 0.1358],
    [0.1417, 0.1865],
    [0.1163, 0.2158],
    [0.0442, 0.221],
  ]);
}

function spirits(b: Joinery, base: Point, glass: 'green' | 'amber') {
  // Both necks fit a 26 mm stopper. A raised lip catches light below the seal.
  const h = glass === 'green' ? 0.301 : 0.259;
  ring(b, 'shadow', base, 0, 0.051, 0.0015);
  b.lathe(
    glass,
    base,
    [
      [0.001, 0.038],
      [0.004, 0.046],
      [0.013, 0.049],
      [0.043, 0.05],
      [h - 0.121, 0.05],
      [h - 0.111, 0.049],
      [h - 0.1, 0.043],
      [h - 0.081, 0.023],
      [h - 0.071, 0.017],
      [h - 0.058, 0.016],
      [h - 0.007, 0.016],
      [h - 0.004, 0.02],
      [h, 0.021],
      [h + 0.006, 0.02],
      [h + 0.009, 0.018],
    ],
    18
  );
  ring(b, 'brass', base, h - 0.028, 0.017, 0.007);
  ring(b, 'oak', base, h + 0.008, 0.013, 0.014);
  ring(b, 'wine', base, h + 0.019, 0.019, 0.007);
  // Claret collar with two thin brass wire bindings on the reserve bottles.
  if (glass === 'green') {
    ring(b, 'wine', base, h - 0.051, 0.0167, 0.022, 16);
    ring(b, 'brass', base, h - 0.052, 0.017, 0.003, 16);
  }
}

function plates(b: Joinery, [x, y, z]: Point, n: number) {
  for (let i = 0; i < n; i++) {
    const base: Point = [x, y + i * 0.0097, z];
    b.lathe(
      'pewter',
      base,
      [
        [0, 0.082],
        [0.0045, 0.09],
        [0.0255, 0.118],
        [0.0315, 0.1245],
        [0.0323, 0.1147],
        [0.0097, 0.0848],
      ],
      16
    );
    // Only the rolled edge is brass. A capped cylinder would seal the dish.
    b.lathe(
      'brass',
      base,
      [
        [0.0238, 0.115],
        [0.0248, 0.122],
        [0.0285, 0.1248],
        [0.0295, 0.122],
      ],
      16,
      false
    );
  }
}

// A wine-red runner falls over the moulded edge of the bar. Its hem follows
// the folds, so the thread stays on the cloth even at grazing angles.
function runner(b: Joinery) {
  const x0 = 123.19,
    width = 0.58,
    front = -134.094;
  const depth = (u: number) =>
    front + 0.008 * Math.sin(8 * Math.PI * u) + 0.004 * Math.sin(14 * Math.PI * u);
  const edge = (u: number, v: number, offset = 0): Point => [
    x0 + u * width,
    2.645 - v + 0.008 * v * Math.cos(u * 25),
    depth(u) + offset,
  ];
  const top = (u: number): Point => [x0 + u * width, counter + 0.009, front - 0.033];
  const end = (u: number): Point => [x0 + u * width, counter + 0.009, -134.828];
  const stitch = (u: number, v: number) => edge(u, v, 0.004);
  for (let i = 0; i < 24; i++) {
    const u = i / 24,
      w = (i + 1) / 24;
    b.quad('wine', top(u), top(w), end(w), end(u));
    b.quad('wine', edge(u, 0), edge(w, 0), top(w), top(u));
    b.quad('wine', edge(u, 0.381), edge(w, 0.381), edge(w, 0), edge(u, 0));
    for (const h of [0.314, 0.338])
      b.quad('gold', stitch(u, h + 0.009), stitch(w, h + 0.009), stitch(w, h), stitch(u, h));
    const a = edge(u, 0.38),
      c = edge(u, 0.414 + 0.01 * Math.cos(i));
    b.tube(i % 3 === 0 ? 'gold' : 'wine', a, c, 0.006, 0.009, 5);
  }
  for (const u of [0, 1]) {
    const [x, , z] = top(u);
    b.quad('wine', [x, counter, z], top(u), end(u), [x, counter, end(u)[2]]);
  }
  b.quad('wine', end(0), end(1), [end(1)[0], counter, end(1)[2]], [end(0)[0], counter, end(0)[2]]);
  for (const u of [0.053, 0.927]) {
    b.quad('gold', stitch(u, 0.339), stitch(u + 0.02, 0.339), stitch(u + 0.02, 0), stitch(u, 0));
    b.box('gold', [x0 + (u + 0.01) * width, counter + 0.01, -134.481], [0.014, 0.004, 0.695]);
  }
  // Lozenge braid with a contrasting central knot.
  for (let i = 0; i < 6; i++) {
    const u = (i + 1) / 7;
    const p = [
      stitch(u - 0.071, 0.16),
      stitch(u, 0.085),
      stitch(u + 0.071, 0.16),
      stitch(u, 0.235),
    ];
    for (let j = 0; j < 4; j++) b.tube('gold', p[j], p[(j + 1) % 4], 0.005, 0.005, 5);
    b.quad(
      'linen',
      stitch(u - 0.022, 0.16),
      stitch(u, 0.186),
      stitch(u + 0.022, 0.16),
      stitch(u, 0.134)
    );
  }
}

function dripPans(b: Joinery) {
  for (const [x, y, z, dx, dz] of stands) {
    // The S6 counter sits 46 mm under the cast feet of its candlesticks.
    // Keep the wick centres and the lights registered to the original model.
    if (z < -134) {
      const base: Point = [x, counter, z];
      ring(b, 'shadow', base, 0, 0.133, 0.005);
      b.lathe(
        'brass',
        base,
        [
          [0.004, 0.126],
          [0.015, 0.129],
          [0.024, 0.112],
          [0.035, 0.101],
          [0.05, 0.107],
        ],
        16
      );
      ring(b, 'iron', base, 0.021, 0.119, 0.008, 16);
    }
    for (const k of [-1, 0, 1]) {
      const p: Point = [x + dx * k, y - 0.287 * taperScale, z + dz * k];
      b.lathe(
        'brass',
        p,
        [
          [-0.029, 0.022],
          [-0.008, 0.059],
          [0, 0.065],
          [0.01, 0.061],
        ],
        12
      );
      ring(b, 'iron', p, 0.009, 0.058, 0.006, 12);
    }
  }
}

export function tabletop(b: Joinery) {
  dripPans(b);
  edging(b, 124.898, -122.35, 0);
  edging(b, 124.88, -122.361, Math.PI);
  edging(b, 126.996, -128.047, Math.PI / 2);
  runner(b);
  // The groups leave gaps on the counter for serving.
  spirits(b, [121.802, counter, -134.61], 'green');
  spirits(b, [121.935, counter, -134.546], 'amber');
  tankard(b, [121.817, counter, -134.404], 2.98);
  pitcher(b, [123.46, counter + 0.009, -134.57], 2.99);
  tankard(b, [123.62, counter + 0.009, -134.349], -0.12);
  plates(b, [126.217, counter, -134.592], 3);
  tankard(b, [125.953, counter, -134.36], 2.83, 'pewter');
  spirits(b, [126.937, counter, -134.628], 'green');
  tankard(b, [127.081, counter, -134.454], 0.43);

  // The middle shelf has a single pre-existing pot at x=123.75.
  spirits(b, [123.025, shelf, -136.565], 'amber');
  spirits(b, [123.16, shelf, -136.513], 'green');
  tankard(b, [124.117, shelf, -136.523], -0.23, 'pewter');

  // Pair of pushed-together tables, with a thick trencher under the fruit,
  // cups and bottles from the original scene that otherwise hang in the air.
  b.box('walnut', [127.458, longTable + 0.042, -128.004], [0.899, 0.084, 1.486]);
  for (const z of [-128.662, -127.346])
    b.box('brass', [127.457, longTable + 0.039, z], [0.905, 0.06, 0.042]);
  tankard(b, [126.43, roundTable, -128.714], 1.98);
  pitcher(b, [126.638, roundTable, -127.618], 1.41);
  plates(b, [128.313, longTable, -128.423], 2);
  tankard(b, [128.237, longTable, -127.594], -0.42, 'pewter');

  // Far end of the common room and the two small tables against the wall.
  tankard(b, [124.884, roundTable, -122.836], -0.27);
  spirits(b, [124.369, roundTable, -122.469], 'amber');
  pitcher(b, [124.644, roundTable, -122.185], 2.79);
  plates(b, [125.422, roundTable, -121.988], 2);
  b.box('oak', [122.053, longTable + 0.02, -129.464], [0.585, 0.04, 0.434]);
  plates(b, [122.61, longTable, -129.58], 1);
  pitcher(b, [122.104, longTable, -125.536], 0.54);
  tankard(b, [122.534, longTable, -125.679], -0.94);
  tankard(b, [121.652, longTable, -125.365], 3.06, 'pewter');
}

// The far table is made of two slightly offset half rounds. Match each
// facet to the tangent of the existing fourteen-sided top to avoid gaps.
function edging(b: Joinery, x: number, z: number, start: number) {
  const point = (a: number, y: number, r: number): Point => [
    x + r * Math.cos(a),
    y - drop,
    z + r * Math.sin(a),
  ];
  for (let i = 0; i < 7; i++) {
    const a = start + (i * Math.PI) / 7,
      c = start + ((i + 1) * Math.PI) / 7;
    for (const y of [2.5, 2.44])
      b.tube('oak', point(a, y, 1.02), point(c, y, 1.02), 0.013, 0.013, 7);
    b.beam('iron', point(a, 2.47, 1.021), point(c, 2.47, 1.021), 0.018, 0.048);
    for (const f of [0.18, 0.82]) {
      const t = a + (c - a) * f;
      const r = (1.021 * Math.cos(Math.PI / 14)) / Math.cos(t - (a + c) / 2);
      b.tube('brass', point(t, 2.47, r), point(t, 2.47, r + 0.017), 0.013, 0.01, 6);
    }
  }
}
