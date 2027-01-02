import { fernFrond } from './fern';

// Local-space plants. Each cultivar is uploaded once and instanced across the map.
export type Species = 'pine' | 'oak' | 'thorn' | 'fern' | 'sedge' | 'stump';
type V = [number, number, number];
const tau = Math.PI * 2;
const add = (p: V, d: V, s = 1): V => [p[0] + d[0] * s, p[1] + d[1] * s, p[2] + d[2] * s];
const cross = ([a, b, c]: V, [x, y, z]: V): V => [b * z - c * y, c * x - a * z, a * y - b * x];
const unit = (p: V): V => {
  const l = Math.hypot(...p);
  return [p[0] / l, p[1] / l, p[2] / l];
};
const radial = (a: number, h: number, r: number): V => [Math.cos(a) * r, h, Math.sin(a) * r];
const batch = () => ({
  positions: [] as number[],
  normals: [] as number[],
  uvs: [] as number[],
  colours: [] as number[],
  indices: [] as number[],
});

// Independent seeds for shape, placement and colour. Hiding one tree in the
// camera crop must not change the outline of any other tree.
export function dice(seed: number) {
  return () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}

export function grow(species: Species, variant: number) {
  const random = dice(77 + variant * 5311);
  const rot = species === 'stump' ? variant / 3 : 0;
  const wood = batch(),
    leaves = batch();

  // Transport a circular frame along each bent limb. The doubled seam keeps
  // the metre-scale bark texture continuous, with no singular UV triangles.
  function limb(nodes: V[], radii: number[], sides: number) {
    let u: V = [1, 0, 0],
      distance = random();
    const phase = random() * tau;
    for (let j = 0; j < nodes.length; j++) {
      const p = nodes[j],
        prev = nodes[Math.max(0, j - 1)],
        next = nodes[Math.min(j + 1, nodes.length - 1)];
      const tangent = unit(add(next, prev, -1));
      if (Math.abs(tangent[0] * u[0] + tangent[1] * u[1] + tangent[2] * u[2]) > 0.98)
        u = Math.abs(tangent[1]) < 0.88 ? [0, 1, 0] : [0, 0, 1];
      const v = unit(cross(tangent, u));
      u = cross(v, tangent);
      distance += Math.hypot(...add(p, prev, -1));
      for (let i = 0; i <= sides; i++) {
        const a = (i / sides) * tau,
          n = add(add([0, 0, 0], u, Math.cos(a)), v, Math.sin(a));
        const trunk = sides >= 12;
        const furrow = trunk ? Math.sin(7 * a + 2 * phase + j * 0.21) : 0;
        const scar = Math.max(0, Math.sin(2 * a + phase)) ** 18;
        const radius =
          radii[j] *
          (1 + 0.091 * Math.sin(3 * a + phase + j * 0.25) + 0.045 * furrow - 0.13 * rot * scar);
        const inset =
          trunk && species === 'stump'
            ? ((0.026 + rot * 0.013) * Math.cos(a + phase) + 0.005 * furrow - 0.043 * scar * rot) *
              Math.min(1, Math.max(0, p[1] * 4))
            : 0;
        const k = wood.positions.length / 3;
        const point = add(p, n, radius);
        point[1] += inset;
        wood.positions.push(...point);
        wood.normals.push(...n);
        wood.uvs.push(i / sides, distance * 0.63);
        // Damp lichen near the foot, paler dry ends.
        const t =
          (0.67 + 0.33 * Math.min(1, Math.max(0, p[1]) * 0.74)) *
          (0.94 + 0.06 * furrow) *
          (1 - 0.31 * rot * scar);
        wood.colours.push(t, t + 0.058 * (1 - t), t, 1);
        if (i && j) {
          const b = k - sides - 1;
          wood.indices.push(b - 1, b, k, b - 1, k, k - 1);
        }
      }
    }
  }

  // Tapered, curved strips have a real centre line for the rachis. Crosswise
  // tilt varies between shoots so the needles don't disappear at eye height.
  function frond(
    p: V,
    a: number,
    run: number,
    rise: number,
    bow: number,
    width: number,
    tilt: number,
    light: number
  ) {
    // The scythe-like bend and torsion of the tip are independent of the
    // growth RNG so changes to the leaf mesh leave the woody skeleton alone.
    const pine = species === 'pine',
      fern = species === 'fern';
    const curl = Math.sin(11 * a + p[1] * 5) * run * (pine ? 0.19 : 0.11);
    const segments = pine ? 2 : 3;
    const across = radial(a + Math.PI / 2, 0, 1);
    for (let j = 0; j <= segments; j++) {
      const t = j / segments,
        y = rise * t + bow * (4 * t * (1 - t));
      const center = add(add(p, radial(a, y, run * t)), across, curl * t * t);
      const roll =
        tilt +
        (pine ? (t - 0.5) * Math.sin(a * 9) * 0.86 : fern ? Math.sin(a * 4 + t * 3) * 0.39 * t : 0);
      const edge = radial(a + Math.PI / 2, Math.sin(roll), Math.cos(roll));
      const tangent = add(radial(a, rise + 4 * bow * (1 - 2 * t), run), across, 2 * curl * t);
      // Bend shading normals around a spray of needles, rather than shading
      // a leaf cluster as one flat sheet with a single sharp highlight.
      const normal = unit(
        add(cross(edge, tangent), [0, 1, 0], (pine ? 0.62 : 0.31) * Math.hypot(run, rise))
      );
      const c = fern
        ? Math.min(0.96, (0.59 + 0.33 * t) * light)
        : Math.min(1, (0.47 + t * 0.63) * light);
      const profile = pine ? 0.87 + 0.1 * Math.sin(Math.PI * t) - 0.35 * t : 1 - 0.54 * t;
      for (const side of [-1, 1]) {
        leaves.positions.push(...add(center, edge, side * width * profile));
        leaves.normals.push(...unit(add(normal, edge, side * (pine ? 0.54 : 0.28))));
        // Sedge shares its atlas with opaque, folded blade geometry.
        leaves.uvs.push(side < 0 ? (species === 'sedge' ? 0.25 : 0) : 1, t);
        leaves.colours.push(c * (0.89 + 0.11 * t), c, c * (1 - 0.13 * t), 1);
      }
      if (j) {
        const i = leaves.positions.length / 3 - 2;
        leaves.indices.push(i - 2, i - 1, i + 1, i - 2, i + 1, i);
      }
    }
  }

  if (species === 'stump') {
    // The hewn end meets the actual irregular last ring of the trunk.
    const sides = 28;
    const girth = [0.93, 1.02, 0.84, 0.99][variant % 4];
    const lean = 0.032 * Math.sin(variant * 2.1);
    limb(
      [
        [0, -0.08, 0],
        [0, 0.04, 0],
        [lean * 0.5, 0.17, 0],
        [lean, 0.364, 0],
        [lean, 0.38, 0],
      ],
      [0.33, 0.31, 0.253, 0.249, 0.229].map((r) => r * girth),
      sides
    );
    // Scoop the weathered heartwood slightly below the raised rim. The
    // outside loop follows both the lean of the saw cut and the torn bark.
    leaves.positions.push(lean, 0.372 - rot * 0.023, 0);
    leaves.normals.push(0, 1, 0);
    leaves.uvs.push(0.5, 0.5);
    leaves.colours.push(0.84, 0.81, 0.78, 1);
    for (const radius of [0.78, 0.94, 1]) {
      const first = leaves.positions.length / 3;
      for (let j = 0; j < sides; j++) {
        const k = (4 * (sides + 1) + j) * 3;
        const x = radius === 1 ? wood.positions[k] : lean + (wood.positions[k] - lean) * radius,
          z = wood.positions[k + 2] * radius;
        const y =
          0.38 + (wood.positions[k + 1] - 0.38) * radius + (radius === 1 ? 0 : random() * 0.009);
        leaves.positions.push(x, y, z);
        const slope = radius === 1 ? 2.3 : -0.31;
        leaves.normals.push(...unit([x * slope, 1, z * slope]));
        leaves.uvs.push(0.5 + (x - lean) * 1.74, 0.5 + z * 1.74);
        const c = radius === 1 ? 0.34 + random() * 0.23 : 1 - rot * (0.26 + random() * 0.31);
        leaves.colours.push(c, c, c, 1);
        const a = first + j,
          b = first + ((j + 1) % sides);
        if (first === 1) leaves.indices.push(0, a, b);
        else leaves.indices.push(a - sides, a, b, b, b - sides, a - sides);
      }
    }
    const roots = 4 + variant;
    for (let j = 0; j < roots; j++) {
      const a = (j * tau) / roots + random() * 0.57;
      limb(
        [
          radial(a, 0.12 + random() * 0.14, 0.137),
          radial(a, 0.03 + random() * 0.05, 0.285 * girth),
          radial(a + random() * 0.46 - 0.23, -0.047, 0.34 + random() * 0.12),
        ],
        [0.08, 0.064, 0.015],
        7
      );
    }
    // Small, grounded splinters in uneven piles around cut roots. Reuse
    // the bark atlas and stay within the existing root radius.
    for (let j = 0; j < 16; j++) {
      const angle = (j % 3) * 2.4 + random() * 0.86;
      const center = radial(angle, 0.003, 0.275 * girth + random() * 0.123);
      const turn = random() * tau;
      const n = wood.positions.length / 3;
      const length = 0.023 + random() * 0.048;
      const width = length * (0.16 + random() * 0.41);
      for (const [u, v, h] of [
        [-1, 0, 0],
        [0, 1, -0.006],
        [1, 0, 0],
        [0, -1, -0.006],
        [0.21, 0, 0.006 + random() * 0.013],
      ]) {
        const offset = add(radial(turn, h, u * length), radial(turn + Math.PI / 2, 0, v * width));
        wood.positions.push(...add(center, offset));
        wood.normals.push(...unit([offset[0] * 13, 1, offset[2] * 13]));
        wood.uvs.push(0.5 + u * length, 0.5 + v * width);
        wood.colours.push(0.96, 0.79, 0.56, 1);
      }
      for (let i = 0; i < 4; i++) wood.indices.push(n + 4, n + i, n + ((i + 1) % 4));
    }
  }
  if (species === 'oak' || species === 'pine') {
    const pine = species === 'pine';
    const h = pine ? 6.6 : 3.65;
    // Independent lean and crown asymmetry keep treetops out of lockstep.
    const drift = pine ? [-0.44, 0.17, 0.52][variant % 3] : 0;
    const bend = (t: number): V => [
      Math.sin(t * 6 + variant) * t * (pine ? 0.187 : 0.49) + drift * t * t,
      t * h,
      Math.sin(t * 8) * t * 0.24,
    ];
    const levels = [0, 0.032, 0.089, 0.23, 0.4, 0.6, 0.8, 1];
    const trunk = levels.map(bend);
    // Branches root on the actual segmented stem, including near the tip.
    const spine = (t: number) => {
      const j = levels.findIndex((level) => level >= t);
      const fraction = (t - levels[j - 1]) / (levels[j] - levels[j - 1]);
      return add(trunk[j - 1], add(trunk[j], trunk[j - 1], -1), fraction);
    };
    trunk[0][1] = -0.24;
    limb(
      trunk,
      pine
        ? [0.342, 0.232, 0.192, 0.152, 0.127, 0.096, 0.055, 0.006]
        : [0.483, 0.389, 0.34, 0.281, 0.238, 0.174, 0.124, 0.056],
      21
    );
    for (let i = 0; i < 6; i++) {
      const a = (i * tau) / 6 + random() * 0.43;
      limb(
        [[0, 0.39, 0], radial(a, 0.079, 0.36), radial(a, -0.1, 0.56 + random() * 0.32)],
        [0.165, 0.109, 0.017],
        5
      );
    }
    if (pine) {
      // The bare lower snags still have forks. Each living bough carries
      // multiple sprays rooted on its actual wood, drooping over the older
      // lateral growth and turning upward at the leading tip.
      const heading = random() * tau;
      for (let i = 0; i < 54; i++) {
        const dead = i < 6 || (i < 14 && random() < 0.32);
        const t = 0.111 + i * 0.0163 + random() * 0.011;
        const a = heading + i * 2.4 + random() * 0.52;
        const size = Math.pow(1 - t, 0.71);
        // Broad skirts in the lower crown, short weathered branches on
        // the exposed side. Suppress the lowest tier where it meets roots.
        const exposure = Math.cos(a + variant * 1.8);
        const span = dead
          ? 0.19 + random() * 0.49
          : (1.44 + random() * 0.68 + exposure * 0.23) * size;
        const rise = dead ? 0.24 * (random() - 0.71) : 0.46 * t - size * (0.11 + 0.54 * random());
        const p = spine(t);
        const sweep = random() * 0.55 - 0.275;
        const sag = size * (0.16 + 0.11 * Math.sin(i * 7));
        const half = add(p, radial(a + sweep, rise * 0.39 - sag * 0.77, span * 0.39));
        const elbow = add(p, radial(a + sweep * 0.7, rise * 0.76 - sag, span * 0.76));
        const tip = add(p, radial(a, rise, span));
        limb([p, half, elbow, tip], [0.02 + size * 0.028, 0.023, 0.011, 0.003], 4);
        if (dead) {
          const fork = add(half, radial(a + 0.7, -0.17, span * 0.27));
          limb([half, fork], [0.016, 0.003], 4);
          continue;
        }

        const live = 0.09 + random() * 0.14;
        const tint = 0.88 + t * 0.24 + random() * 0.27;
        const laterals = 7 + Math.round(size * 5);
        for (let j = 0; j < laterals; j++) {
          const side = j % 2 ? 1 : -1;
          const d = live + ((0.97 - live) * (j + random() * 0.45)) / laterals;
          const pivot =
            d < 0.39
              ? add(p, add(half, p, -1), d / 0.39)
              : d < 0.76
                ? add(half, add(elbow, half, -1), (d - 0.39) / 0.37)
                : add(elbow, add(tip, elbow, -1), (d - 0.76) / 0.24);
          const run = (0.154 + size * (0.66 + 0.43 * random())) * (1 - 0.52 * d);
          const cant = side * (0.49 + random() * 0.68);
          // Alternating fans above and below the supporting branch.
          // The young shoots aim up through the older hanging growth.
          const high = (j + i) % 3 === 0;
          const bend = run * (high ? -0.27 : 0.24 + random() * 0.46);
          const drop = Math.max(0.79 - pivot[1], 0.16 * t - bend * (1.44 - d));
          frond(
            pivot,
            a + cant,
            run,
            drop,
            run * (0.21 * random() - (high ? 0.15 : 0.02)),
            Math.min(0.284, 0.085 + 0.348 * run),
            side * (0.09 + random() * 0.87),
            tint
          );
        }
        // The extension shoot follows the branch tip without a horizontal
        // sheet joining it to the stem.
        frond(
          tip,
          a,
          0.09 + size * (0.32 + 0.22 * random()),
          0.09 + 0.18 * t,
          -0.044,
          0.068 + 0.112 * size,
          random() - 0.5,
          tint
        );
      }
    } else {
      // Wind-pruned cemetery oaks have open crowns and irregular forks.
      function fork(p: V, a: number, len: number, r: number, depth: number) {
        const angle = 0.34 + random() * 0.66;
        const bend = 0.37 + random() * 0.54;
        const mid = add(p, radial(a - bend, len * 0.34, len * 0.37));
        const tip = add(mid, radial(a, angle * len * 0.65, len * 0.55));
        limb([p, mid, tip], [r, r * 0.72, depth === 0 ? 0.004 : r * 0.51], depth > 1 ? 7 : 4);
        if (!depth) return;
        fork(tip, a + random() * 0.83 - 0.3, len * 0.65, r * 0.52, depth - 1);
        fork(mid, a - 0.65 - random(), len * 0.61, r * 0.47, depth - 1);
      }
      for (let i = 0; i < 8; i++) {
        const t = 0.32 + i * 0.094;
        fork(spine(t), i * 2.4 + random() * 0.3, 1.2 + random() * 0.55, 0.132 - 0.057 * t, 3);
      }
    }
  }
  if (species === 'thorn') {
    for (let i = 0; i < 23; i++) {
      const a = i * 2.4 + random() * 0.42,
        t = (i + 1) / 23;
      const p = radial(a, -0.055, random() * 0.26);
      const reach = (0.28 + random() * 0.84) * Math.sqrt(t);
      const height = 0.36 + (0.82 + random() * 0.53) * (1 - t);
      const mid = add(p, radial(a, height * 0.55, reach * 0.29));
      const tip = add(p, radial(a, height, reach));
      limb([p, mid, tip], [0.023, 0.012, 0.003], 4);
      frond(p, a, reach, height, 0.13, 0.36, random() * 0.9 - 0.45, 1.1 - 0.45 * t);
      frond(mid, a + 0.59, reach * 0.78, height * 0.41, 0.07, 0.23, random() * 1.16 - 0.58, 0.9);
    }
  }
  if (species === 'sedge') {
    // Discrete blades overlap the short basal sprays. Give each leaf a
    // tapered knee and a different cant, bending outer blades back down.
    // All blades root below ground, even at the edge of a damp tuft.
    const wind = radial(variant * 2.93, 0, 0.056 + variant * 0.024);
    const spreadHabit = variant % 2 === 0;
    const n = spreadHabit ? 27 : 22;
    for (let i = 0; i < n; i++) {
      const a = i * 2.4 + random() * 0.65;
      const spread = Math.sqrt(random());
      const p = radial(a, -0.086, spread * 0.19);
      const reach = spread * ((spreadHabit ? 0.245 : 0.14) + random() * 0.218);
      const height = ((spreadHabit ? 0.38 : 0.48) + 0.41 * random()) * (1 - 0.37 * spread);
      const across = radial(a + Math.PI / 2, 0, 1);
      const width = 0.011 + 0.014 * random();
      const base = leaves.positions.length / 3;
      const straw = random() < (variant === 2 ? 0.42 : 0.18);
      const tone = 0.8 + random() * 0.2;
      for (let j = 0; j < 3; j++) {
        const t = j / 2;
        const arc = Math.sin(t * Math.PI);
        const y = t * height + arc * (0.062 + 0.129 * spread);
        const center = add(add(p, radial(a, y, reach * t * t)), wind, t * t);
        // Turn the highlights around the folded midrib as the leaf twists.
        const twist = Math.sin(3.7 * a + variant) * t;
        const edge = add(across, radial(a, 0, Math.sin(twist)), 1);
        const normal = unit(radial(a + twist, 0.41 + 1.8 * t, -1 + t));
        for (const side of j === 2 ? [0] : [-1, 1]) {
          const v = tone * (0.48 + 0.52 * t);
          leaves.positions.push(...add(center, edge, side * width * (1 - 0.37 * t)));
          leaves.normals.push(...unit(add(normal, edge, side * 0.43)));
          leaves.uvs.push(0.11 + side * 0.082, 0.05 + t * 0.9);
          leaves.colours.push(
            v * (straw ? 1 : 0.48 + t * 0.2),
            v * (straw ? 0.68 : 1),
            v * (straw ? 0.53 : 0.79),
            1
          );
        }
      }
      leaves.indices.push(
        base,
        base + 1,
        base + 3,
        base,
        base + 3,
        base + 2,
        base + 2,
        base + 3,
        base + 4
      );
    }
  }
  if (species === 'fern' || species === 'sedge') {
    const fern = species === 'fern';
    for (let i = 0; i < (fern ? 15 : 4); i++) {
      const a = i * 2.4 + random() * 0.56,
        t = (i + 1) / 15;
      const p = radial(a, -0.074, random() * (fern ? 0.12 : 0.18));
      const run = fern ? 0.15 + (0.54 + 0.075 * random()) * t : 0.12 + 0.2 * random();
      const rise = fern ? 0.74 - 0.56 * t + 0.18 * random() : 0.25 + random() * 0.17;
      frond(
        p,
        a,
        run,
        rise,
        fern ? 0.08 + (0.1 + 0.075 * random()) * t : 0.036,
        fern ? 0.119 + random() * 0.083 : 0.134,
        random() * 0.88 - 0.44,
        0.77 + random() * 0.57
      );
    }
  }
  return { wood, leaves };
}

// Draw a branch into a transparent mask with tapered strokes. The branch
// runs in +V. Empty texels carry a leaf colour for mip and edge filtering.
export function shoots(species: Species): { n: number; rgba: Uint8Array; normal?: Uint8Array } {
  if (species === 'fern') return fernFrond();
  const n = 256,
    rgba = new Uint8Array(n * n * 4);
  const rng = dice(907);
  const colour: V =
    species === 'pine'
      ? [156, 192, 138]
      : species === 'sedge'
        ? [144, 141, 98]
        : species === 'thorn'
          ? [147, 141, 84]
          : [145, 163, 110];
  for (let i = 0; i < n * n; i++) rgba.set(colour, 4 * i);
  function stroke(
    x: number,
    y: number,
    x2: number,
    y2: number,
    w: number,
    l: number,
    broad = false
  ) {
    const run = x2 - x,
      h = y2 - y,
      len = Math.hypot(run, h);
    const count = Math.ceil(len * 1.5);
    for (let i = 0; i <= count; i++) {
      const t = i / count,
        px = x + run * t,
        py = y + h * t;
      const r = Math.max(0.7, w * (broad ? Math.sin(Math.PI * t) : 1 - 0.87 * t));
      for (let j = Math.floor(py - r); j <= py + r; j++) {
        for (let k = Math.floor(px - r); k <= px + r; k++) {
          if (j < 0 || j >= n || k < 0 || k >= n) continue;
          const d = (px - k) ** 2 + (py - j) ** 2;
          if (d > r * r) continue;
          const q = (j * n + k) * 4;
          const value = l * (0.74 + 0.25 * t + 0.27 * (1 - d / (r * r)));
          for (let c = 0; c < 3; c++) rgba[q + c] = Math.min(255, Math.round(colour[c] * value));
          rgba[q + 3] = 255;
        }
      }
    }
  }
  if (species === 'sedge') {
    // An opaque strip with a waxy midrib for individual sedge blades.
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < 57; x++) {
        const k = (y * n + x) * 4;
        const rib = 0.84 + 0.12 * (x > 28 ? 1 : 0) + 0.21 * Math.exp(-Math.abs(x - 28) * 0.74);
        rgba.set([203 * rib, 211 * rib, 115 * rib, 255], k);
      }
    }
    for (let j = 0; j < 27; j++) {
      const x = 73 + rng() * 172,
        end = 160 + (x - 160) * 0.78 + rng() * 31 - 15,
        h = 98 + rng() * 156;
      stroke(x, 0, end, h, 1.6 + rng() * 2.8, 0.7 + rng() * 0.68);
      if (j % 7 === 0) stroke(x * 0.13 + end * 0.87, h * 0.87, end, h, 3.6, 1.39, true);
    }
  } else {
    const pine = species === 'pine',
      thorn = species === 'thorn';
    const max = pine ? 11 : thorn ? 10 : 25;
    stroke(128, 0, 128, 251, 4.2, 0.87);
    for (let i = 0; i < max; i++) {
      for (const sign of [-1, 1]) {
        const t = i / max,
          y = 6 + 212 * t + rng() * 6;
        const span =
          (0.64 + rng() * 0.36) *
          (1 - 0.71 * t * t) *
          111 *
          (pine ? 0.54 + 0.52 * Math.sin(Math.PI * t) : 1);
        const x = 128 + sign * span,
          tipY = y + (pine ? 25 + rng() * 43 : 26) * (1 - t * 0.64);
        const l = 0.79 + rng() * 0.54;
        if (!pine && !thorn) {
          stroke(128, y, x, tipY, 5.8 * (1 - 0.46 * t), l, true);
          continue;
        }
        stroke(128, y, x, tipY, 2.6, l);
        const steps = pine ? 17 : 9;
        for (let j = 0; j < steps; j++) {
          const f = j / steps,
            ax = 128 + sign * span * f,
            ay = y + (tipY - y) * f;
          const s = j % 2 ? 1 : -1,
            w = pine ? 2.44 : 5.42;
          stroke(
            ax,
            ay,
            ax + sign * (8 + rng() * 7),
            ay + s * (10 + rng() * 16),
            w,
            l * (0.68 + rng() * 0.58),
            thorn
          );
        }
      }
    }
  }
  return { n, rgba };
}

// Radial saw marks, latewood and checks in the exposed cut.
export function rings() {
  const n = 256,
    rgba = new Uint8Array(n * n * 4),
    rng = dice(483);
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const x = (i - 119) / 119,
        z = (j - 135) / 119,
        a = Math.atan2(x, z);
      const r = Math.hypot(x, z) * (1 + 0.053 * Math.cos(3 * a) + 0.04 * Math.sin(5 * a));
      const wave = Math.sin(r * 79 + 1.2 * Math.sin(r * 19) + 0.12 * Math.sin(x * 13 + z * 114));
      const split = Math.abs(Math.sin(3 * a + 0.17 * Math.sin(r * 16)));
      const f =
        (0.82 + 0.18 * rng() + 0.12 * wave - 0.26 * Math.max(0, wave) ** 6) *
        (split < 0.078 && r > 0.43 + 0.22 * Math.sin(5 * a) ? 0.22 : 1);
      rgba.set([211 * f, 164 * f, 116 * f, 255], (j * n + i) * 4);
    }
  return { n, rgba };
}

export function bark() {
  const n = 256,
    rgba = new Uint8Array(n * n * 4),
    normal = new Uint8Array(n * n * 4);
  const h = new Float32Array(n * n),
    rng = dice(39);
  const at = (x: number, y: number) => ((y + n) % n) * n + ((x + n) % n);
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const x = (i * tau) / n,
        y = (j * tau) / n;
      const grain = x * 17 + 1.46 * Math.sin(y * 2 + x * 3) + 0.63 * Math.cos(x * 7 - y * 4);
      const ridge = Math.pow(0.5 + 0.5 * Math.sin(grain), 0.26);
      const crack = 0.06 * Math.sin(3 * grain) + 0.04 * Math.cos(9 * grain + y * 5);
      const seam =
        Math.max(
          0,
          Math.sin(x * 8 + Math.cos(y + x) + 0.37 * Math.sin(grain) + Math.cos(x * 2 - y))
        ) ** 6;
      const plates = Math.cos(9 * y + Math.sin(grain) * 0.7 + Math.sin(4 * x + 2 * y) * 2.4);
      const fracture = Math.max(0, plates) ** 13 * Math.max(0, Math.sin(5 * x + y));
      const f = 0.51 + 0.45 * ridge + crack + rng() * 0.16 - 0.29 * seam - 0.27 * fracture;
      const lichen = Math.max(
        0,
        0.43 * Math.cos(8 * x + 2 * y) + 0.3 * Math.cos(15 * x - y * 9) + rng() * 0.32 - 0.29
      );
      const k = at(i, j);
      h[k] = f;
      rgba.set([158 * f + 5 * lichen, 142 * f + 57 * lichen, 124 * f + 22 * lichen, 255], k * 4);
    }
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const v = unit([h[at(i - 1, j)] - h[at(i + 1, j)], h[at(i, j + 1)] - h[at(i, j - 1)], 0.51]);
      normal.set(
        [127.5 + 127.5 * v[0], 127.5 + 127.5 * v[1], 127.5 + 127.5 * v[2], 255],
        at(i, j) * 4
      );
    }
  return { n, rgba, normal };
}
