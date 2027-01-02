type Point = readonly [number, number, number];
type Section = { x: number; z: number };
type Vertex = { p: Point; u: number; v: number; light: number };

const clamp = (t: number) => Math.min(1, Math.max(0, t));
const ease = (t: number) => t * t * (3 - 2 * t);
const byte = (q: number) => Math.round(255 * clamp(q));

function random(x: number, y: number) {
  let h = Math.imul(x, 0x1e35a7bd) ^ Math.imul(y, 0x785cd233);
  h = Math.imul(h ^ (h >>> 16), 0x7feb352d);
  h = Math.imul(h ^ (h >>> 15), 0x846ca68b);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

// One continuous strip including recessed joints. The mitre vector is the
// intersection of the two offset lines per metre of transverse displacement.
// Each adjacent span computes the same joint even on a sloping path.
export function kerb(
  path: readonly Point[],
  width: number,
  height: number,
  seed: number,
  closed: boolean
) {
  const positions: number[] = [],
    normals: number[] = [],
    uvs: number[] = [],
    colours: number[] = [],
    indices: number[] = [];
  const mesh = { positions, normals, uvs, colours, indices };
  const nodes: Point[] = [];
  if (![width, height, seed].every(Number.isFinite) || width < 0.025 || height < 0.025) return mesh;
  for (const p of path) {
    if (!p.every(Number.isFinite)) return mesh;
    const prev = nodes[nodes.length - 1];
    if (prev && p[0] === prev[0] && p[2] === prev[2] && p[1] === prev[1]) continue;
    nodes.push(p);
  }
  if (closed && nodes.length && nodes[0].every((v, i) => v === nodes[nodes.length - 1][i]))
    nodes.pop();
  if (nodes.length < (closed ? 3 : 2)) return mesh;
  const spans: (Section & { a: Point; b: Point; length: number })[] = [];
  for (let i = 0; i < nodes.length - (closed ? 0 : 1); i++) {
    const a = nodes[i],
      b = nodes[(i + 1) % nodes.length];
    const dx = b[0] - a[0],
      dz = b[2] - a[2],
      length = Math.hypot(dx, dz);
    if (length < 0.015) return mesh;
    spans.push({ a, b, length, x: -dz / length, z: dx / length });
  }
  const sides: Section[] = [];
  for (let i = 0; i < nodes.length; i++) {
    const p = spans[i - 1] || (closed ? spans[spans.length - 1] : spans[0]);
    const q = spans[i] || p;
    const scale = 1 + p.x * q.x + p.z * q.z;
    if (scale < 0.125) return mesh;
    sides.push({ x: (p.x + q.x) / scale, z: (p.z + q.z) / scale });
  }
  // Reserve enough length to turn the offset lines back to a square cut
  // before the first interior joint. Fail atomically on impossible bends.
  const lengths = spans.map(({ x, z }, i) => {
    const run = (s: Section) => width * 0.56 * Math.abs(s.x * z - s.z * x);
    return [run(sides[i]), run(sides[(i + 1) % nodes.length])];
  });
  if (lengths.some(([a, b], i) => a + b + 0.009 > spans[i].length)) return mesh;

  const tint = [1, 1, 1];
  function face(a: Vertex, b: Vertex, c: Vertex) {
    const ux = b.p[0] - a.p[0],
      uy = b.p[1] - a.p[1],
      uz = b.p[2] - a.p[2];
    const vx = c.p[0] - a.p[0],
      vy = c.p[1] - a.p[1],
      vz = c.p[2] - a.p[2];
    const x = uy * vz - uz * vy,
      y = uz * vx - ux * vz,
      z = ux * vy - uy * vx;
    const d = Math.hypot(x, y, z);
    for (const v of [a, b, c]) {
      indices.push(indices.length);
      positions.push(...v.p);
      normals.push(x / d, y / d, z / d);
      uvs.push(v.u, v.v);
      colours.push(v.light * tint[0], v.light * tint[1], v.light * tint[2], 1);
    }
  }
  // U runs along a block. V unfolds the sides into the darker damp bands
  // of the texture. End faces use a planar chart in the local cross-section.
  function cap(ring: Vertex[], start: boolean) {
    const x = ring[4].p[0] - ring[3].p[0],
      z = ring[4].p[2] - ring[3].p[2];
    const length = Math.hypot(x, z);
    const flat = ring.map(({ p, light }) => ({
      p,
      light,
      u: 0.25 + ((p[0] - ring[0].p[0]) * x + (p[2] - ring[0].p[2]) * z) / length,
      v: 0.08 + ((p[1] - ring[0].p[1]) * 0.31) / height,
    }));
    const mid: Vertex = {
      p: [
        (flat[0].p[0] + flat[7].p[0]) / 2,
        flat[0].p[1] + 0.49 * height,
        (flat[0].p[2] + flat[7].p[2]) / 2,
      ],
      light: 0.82,
      u: (flat[0].u + flat[7].u) / 2,
      v: 0.08 + 0.49 * 0.31,
    };
    for (let j = 0; j < flat.length; j++) {
      const a = flat[j],
        b = flat[(j + 1) % flat.length];
      face(mid, start ? b : a, start ? a : b);
    }
  }
  for (let i = 0; i < spans.length; i++) {
    const { a, b, length, x, z } = spans[i];
    const [lead, tail] = lengths[i];
    const usable = length - lead - tail;
    const count = Math.max(1, Math.round(usable / Math.min(0.72, Math.max(0.32, width * 3.08))));
    const end = sides[(i + 1) % nodes.length];
    let along = 0;
    for (let k = 0; k < count; k++) {
      const key = seed ^ Math.imul(i + 1, 17389) ^ Math.imul(k + 11, 7529);
      const rand = (j: number) => random(key, j);
      const next = k === count - 1 ? length : lead + (usable * (k + 0.84 + 0.32 * rand(1))) / count;
      const run = next - along;
      const cut = Math.min(0.105, (width * (0.07 + 0.04 * rand(2))) / run);
      const h = 0.945 + 0.091 * rand(3),
        offset = 0.064 * (rand(4) - 0.5);
      const tone = 0.74 + 0.23 * rand(5);
      tint[0] = tone;
      tint[1] = tone * (0.95 + 0.07 * rand(6));
      tint[2] = tone * (0.88 + 0.13 * rand(7));
      const chip = rand(8) < 0.5,
        damage = 0.24 * Math.pow(rand(9), 1.7);
      const center = 0.32 + 0.36 * rand(10);
      const u0 = rand(11) * 3;
      const startCap = !closed && i === 0 && k === 0,
        endCap = !closed && i === spans.length - 1 && k === count - 1;
      let prev: Vertex[] | undefined;
      for (const f of [0, cut, center - 0.119, center, center + 0.129, 1 - cut, 1]) {
        const joint = f === 0 || f === 1;
        const open = f === 0 ? startCap : endCap;
        const t = f === 1 ? next : along + f * run;
        const head = k === 0 ? sides[i] : { x, z },
          foot = k === count - 1 ? end : { x, z };
        const side =
          f === 0
            ? head
            : f === 1
              ? foot
              : { x: head.x * (1 - f) + foot.x * f, z: head.z * (1 - f) + foot.z * f };
        const anchor: Point =
          t === 0
            ? a
            : t === length
              ? b
              : [
                  a[0] + ((b[0] - a[0]) * t) / length,
                  a[1] + ((b[1] - a[1]) * t) / length,
                  a[2] + ((b[2] - a[2]) * t) / length,
                ];
        const r = joint ? 0.875 : 0.968 + rand(17 + Math.round(f * 137)) * 0.029;
        const high = joint ? 0.843 : h + 0.016 * rand(29 + Math.round(f * 83));
        const nick = f === center ? damage : 0;
        const neg = 0.137 + (!chip ? nick : 0),
          pos = 0.137 + (chip ? nick : 0);
        const light = joint ? (open ? 0.9 : 0.39) : 1;
        const v = (q: number, y: number, coord: number, level: number): Vertex => {
          const s = 0.5 * width * (q + (joint ? 0 : offset));
          return {
            p: [anchor[0] + s * side.x, anchor[1] + height * y, anchor[2] + s * side.z],
            light: light * level,
            u: u0 + run * f,
            v: coord,
          };
        };
        const ring = [
          v(-r * 0.96, -0.08, 0.011, 0.42),
          v(-r, 0.11, 0.075, 0.74),
          v(-r, high - neg * 0.72, 0.316, 0.96),
          v(-r + neg, high, 0.351, 1),
          v(r - pos, high, 0.649, 1),
          v(r, high - pos * 0.72, 0.684, 0.96),
          v(r, 0.11, 0.925, 0.74),
          v(r * 0.96, -0.08, 0.989, 0.42),
        ];
        if (prev) {
          for (let j = 0; j < ring.length; j++) {
            const l = (j + 1) % ring.length;
            face(prev[j], prev[l], ring[l]);
            face(prev[j], ring[l], ring[j]);
          }
        }
        if ((f === 0 && startCap) || (f === 1 && endCap)) cap(ring, startCap && f === 0);
        prev = ring;
      }
      along = next;
    }
  }
  return mesh;
}

// Periodic value noise in both directions keeps the same pores on either
// side of the UV seam. Broad mineral staining modulates finer bedding.
function stone(u: number, v: number, nx: number, ny: number) {
  const x = u * nx,
    y = v * ny,
    ix = Math.floor(x),
    iy = Math.floor(y);
  const a = ease(x - ix),
    b = ease(y - iy);
  const at = (j: number, k: number) =>
    random(((((ix + j) % nx) + nx) % nx) + nx * 133, ((((iy + k) % ny) + ny) % ny) + ny * 173);
  return (1 - b) * ((1 - a) * at(0, 0) + a * at(1, 0)) + b * ((1 - a) * at(0, 1) + a * at(1, 1));
}

export function kerbMaps(n = 512) {
  if (!Number.isInteger(n) || n < 4 || n > 4096) throw RangeError('Invalid kerb texture size');
  const rgba = new Uint8Array(n * n * 4),
    normal = new Uint8Array(n * n * 4),
    orm = new Uint8Array(n * n * 4);
  const relief = new Float32Array(n * n);
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      const u = (x + 0.5) / n,
        v = (y + 0.5) / n,
        p = x + y * n,
        j = p * 4;
      const body = stone(u, v, 6, 3);
      const drift = stone(u, v, 17, 11);
      const strata = stone(u, v + 0.075 * body + 0.012 * drift, 11, 58);
      const grains = stone(u, v, 86, 69);
      const grit = stone(u, v, 246, 182);
      const pit = clamp((0.32 - grains) * 4.6) * clamp((0.67 - grit) * 4);
      const mineral = clamp((0.21 - strata) * 6) * clamp((drift - 0.4) * 3);
      const splash = clamp(
        (0.265 - Math.min(v, 1 - v) + 0.15 * (drift - 0.5) + 0.08 * (grains - 0.5)) * 5.4
      );
      const moss = splash * ease(clamp((0.6 * body + 0.27 * drift + 0.13 * grit - 0.37) * 4.6));
      const crust = clamp((drift + grains * 0.32 - 0.86) * 4.1) * splash;
      const rock =
        0.582 +
        0.145 * (body - 0.5) +
        0.122 * (drift - 0.5) +
        0.07 * (strata - 0.5) +
        0.132 * (grains - 0.5) +
        0.128 * (grit - 0.5) -
        0.167 * pit -
        0.124 * mineral;
      const base = rock * (1 - 0.25 * splash - 0.24 * moss) + 0.08 * crust;
      rgba[j] = byte(base * 1.025 - 0.016 * moss);
      rgba[j + 1] = byte(base * 0.973 + 0.038 * moss);
      rgba[j + 2] = byte(base * 0.888 - 0.086 * moss);
      rgba[j + 3] = 255;
      orm[j] = byte(0.976 - 0.26 * pit - 0.11 * mineral - 0.145 * splash);
      orm[j + 1] = byte(
        0.69 +
          0.176 * pit +
          0.086 * (grit - 0.5) -
          0.205 * splash +
          0.31 * moss +
          0.052 * mineral -
          0.11 * body
      );
      orm[j + 3] = 255;
      relief[p] =
        0.0021 * body +
        0.0018 * drift +
        0.00046 * strata +
        0.00086 * grains +
        0.00053 * grit -
        0.00138 * pit -
        0.00077 * mineral +
        0.00084 * crust;
    }
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      const p = y * n + x,
        j = p * 4;
      const dx = (relief[p + (x ? -1 : n - 1)] - relief[p + (x + 1 < n ? 1 : 1 - n)]) * n * 0.5;
      const dy =
        (relief[p + (y ? -n : n * (n - 1))] - relief[p + (y + 1 < n ? n : -n * (n - 1))]) *
        n *
        0.87;
      const k = 127.5 / Math.hypot(1, dx, dy);
      normal[j] = Math.round(127.5 + dx * k);
      normal[j + 1] = Math.round(127.5 + dy * k);
      normal[j + 2] = Math.round(127.5 + k);
      normal[j + 3] = 255;
    }
  return { width: n, height: n, rgba, normal, orm };
}
