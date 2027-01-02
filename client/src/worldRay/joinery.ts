// Local, in metres, already in renderer coordinates. All fittings with the
// same finish share an indexed mesh regardless of the number of fixtures.
export type Point = [number, number, number];
export type Finish =
  | 'oak'
  | 'walnut'
  | 'ebony'
  | 'iron'
  | 'brass'
  | 'gold'
  | 'pewter'
  | 'wine'
  | 'linen'
  | 'leather'
  | 'green'
  | 'amber'
  | 'limestone'
  | 'basalt'
  | 'slate'
  | 'flax'
  | 'pool'
  | 'leaf'
  | 'dryLeaf'
  | 'sage'
  | 'ochre'
  | 'ceramic'
  | 'ink'
  | 'wax'
  | 'flame'
  | 'shadow';
type Batch = { positions: number[]; normals: number[]; uvs: number[]; indices: number[] };
const delta = (p: Point, q: Point): Point => [p[0] - q[0], p[1] - q[1], p[2] - q[2]];
const add = (p: Point, q: Point, s: number): Point => [
  p[0] + s * q[0],
  p[1] + s * q[1],
  p[2] + s * q[2],
];
const mul = (a: Point, s: number): Point => [a[0] * s, a[1] * s, a[2] * s];
const unit = (a: Point) => mul(a, 1 / Math.hypot(...a));
const cross = ([x, y, z]: Point, [a, b, c]: Point): Point => [
  y * c - z * b,
  z * a - x * c,
  x * b - y * a,
];
const radial = (d: Point): Point =>
  Math.abs(d[1]) > 0.998 ? unit([d[1], -d[0], 0]) : unit([d[2], 0, -d[0]]);

export class Joinery {
  readonly batches = new Map<Finish, Batch>();
  private batch(m: Finish) {
    let b = this.batches.get(m);
    if (!b) {
      b = { positions: [], normals: [], uvs: [], indices: [] };
      this.batches.set(m, b);
    }
    return b;
  }
  // Align the grain with the longest edge. Vary the cut so adjacent boards
  // and both ends of a joint don't appear sliced from the same photograph.
  private face(m: Finish, a: Point, b: Point, c: Point, d?: Point) {
    const u = delta(b, a),
      v = delta(d ?? c, a);
    const n = cross(u, v);
    if (Math.hypot(...n) < 1e-10) return;
    const norm = unit(n),
      g = this.batch(m),
      k = g.positions.length / 3;
    const w = Math.hypot(...u),
      h = Math.hypot(...v);
    const seed = (k * 0.381966) % 1;
    const vertex = (p: Point, x: number, y: number) => {
      g.positions.push(...p);
      g.normals.push(...norm);
      g.uvs.push((w > h ? y : x) * 1.55 + seed, (w > h ? x : y) * 0.63 + seed);
    };
    vertex(a, 0, 0);
    vertex(b, w, 0);
    vertex(c, d ? w : 0, h);
    g.indices.push(k, k + 1, k + 2);
    if (d) {
      vertex(d, 0, h);
      g.indices.push(k, k + 2, k + 3);
    }
  }
  tri(m: Finish, a: Point, b: Point, c: Point) {
    this.face(m, a, b, c);
  }
  quad(m: Finish, a: Point, b: Point, c: Point, d: Point) {
    this.face(m, a, b, c, d);
  }
  box(m: Finish, [x, y, z]: Point, [w, h, d]: Point) {
    this.beam(m, [x, y - h / 2, z], [x, y + h / 2, z], w, d);
  }
  beam(m: Finish, p: Point, q: Point, width: number, depth: number, transverse?: Point) {
    const dir = unit(delta(q, p)),
      x = mul(transverse ? unit(transverse) : radial(dir), width / 2),
      z = mul(unit(cross(x, dir)), depth / 2);
    const corners = (o: Point) => [
      add(add(o, x, -1), z, -1),
      add(add(o, x, 1), z, -1),
      add(add(o, x, 1), z, 1),
      add(add(o, x, -1), z, 1),
    ];
    const a = corners(p),
      b = corners(q);
    this.quad(m, a[0], a[1], a[2], a[3]);
    this.quad(m, b[0], b[3], b[2], b[1]);
    for (let i = 0; i < 4; i++) {
      const j = (i + 1) % 4;
      this.quad(m, a[i], b[i], b[j], a[j]);
    }
  }
  tube(m: Finish, p: Point, q: Point, r: number, endRadius = r, sides = 10, caps = true) {
    const d = delta(q, p);
    this.turn(
      m,
      p,
      unit(d),
      [
        [0, r],
        [Math.hypot(...d), endRadius],
      ],
      sides,
      caps
    );
  }
  lathe(m: Finish, base: Point, profile: [number, number][], sides = 12, caps = true) {
    this.turn(m, base, [0, 1, 0], profile, sides, caps);
  }
  private turn(
    m: Finish,
    base: Point,
    axis: Point,
    profile: [number, number][],
    sides: number,
    caps: boolean
  ) {
    const g = this.batch(m),
      u = radial(axis),
      v = cross(axis, u);
    const around = Array.from({ length: sides + 1 }, (_, i) => {
      const t = (Math.PI * 2 * i) / sides;
      return add(mul(u, Math.cos(t)), v, Math.sin(t));
    });
    const first = g.positions.length / 3;
    const last = profile.length - 1;
    for (let j = 0; j <= last; j++) {
      const [h, r] = profile[j],
        [a, b] = profile[Math.max(0, j - 1)],
        [c, d] = profile[Math.min(last, j + 1)];
      const origin = add(base, axis, h);
      for (let i = 0; i <= sides; i++) {
        const t = around[i];
        g.positions.push(...add(origin, t, r));
        g.normals.push(...unit(add(mul(t, c - a), axis, b - d)));
        g.uvs.push(i / sides, h);
        if (!j || !i) continue;
        const k = first + j * (sides + 1) + i,
          lower = k - sides - 1;
        if (profile[j - 1][1] > 0) g.indices.push(lower - 1, lower, k);
        if (r > 0) g.indices.push(lower - 1, k, k - 1);
      }
    }
    if (!caps) return;
    // Pins and fine wire ends share the circular edge with the bevel.
    if (profile.length === 2 && Math.max(profile[0][1], profile[1][1]) <= 0.035) {
      const top = first + sides + 1;
      for (let i = 2; i < sides; i++) {
        if (profile[0][1]) g.indices.push(first, first + i, first + i - 1);
        if (profile[1][1]) g.indices.push(top, top + i - 1, top + i);
      }
      return;
    }
    for (const end of [0, last]) {
      const [h, r] = profile[end];
      if (!r) continue;
      const o = add(base, axis, h),
        k = g.positions.length / 3,
        n = mul(axis, end ? 1 : -1);
      for (let i = 0; i < sides; i++) {
        g.positions.push(...add(o, around[i], r));
        g.normals.push(...n);
        g.uvs.push(
          0.5 + r * Math.cos((i * 2 * Math.PI) / sides),
          0.5 + r * Math.sin((i * 2 * Math.PI) / sides)
        );
        if (i >= 2) g.indices.push(k, k + i - (end ? 1 : 0), k + i - (end ? 0 : 1));
      }
    }
  }
}
