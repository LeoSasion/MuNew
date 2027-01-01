import { shoreline } from './strand';
// Shallow, sheltered water at the base of World1. Only the surface moves.
// The retained terrain below it supplies the sloping banks and dry paths.
import type { Renderer } from 'raysynapse';
import type { Shot } from './capture';
import { hash, coverage, stoneNoise } from './moor';
import { slope, variation } from './oak';
import { image } from './pipeline';

const side = 256,
  level = 0.225,
  sub = 3;
type Cell = { x: number; z: number; edge: number };
// Bits point from a water tile towards a non-water neighbour.
const directions = [
  [1, 0],
  [0, 1],
  [-1, 0],
  [0, -1],
] as const;

export function inundated(p: Float32Array, map: Uint8Array): Cell[] {
  const mask = new Uint8Array(side * side);
  if (map.length !== mask.length * 6) return [];
  for (let i = 0; i + 11 < p.length; i += 12) {
    const x = p[i],
      z = -p[i + 2],
      k = x + z * side,
      b = k * 6;
    if (
      !Number.isInteger(x) ||
      !Number.isInteger(z) ||
      x < 0 ||
      x >= side ||
      z < 0 ||
      z >= side ||
      p[i + 3] !== x + 1 ||
      p[i + 5] !== -z ||
      p[i + 6] !== x + 1 ||
      p[i + 8] !== -z - 1 ||
      p[i + 9] !== x ||
      p[i + 11] !== -z - 1
    )
      continue;
    const a = map[b],
      c = map[b + 1],
      f = c <= 8 ? coverage(map, b, 0.5, 0.5) : 0;
    if ((a === 5 ? 1 - f : 0) + (c === 5 ? f : 0) < 0.5) continue;
    let flat = true;
    for (let t = 1; t <= 10; t += 3)
      if (!(p[i + t] <= level + 0.009 && p[i + t] > level - 0.061)) flat = false;
    if (flat) mask[k] = 1;
  }
  const out: Cell[] = [];
  for (let k = 0; k < mask.length; k++)
    if (mask[k]) {
      const x = k % side,
        z = Math.floor(k / side);
      let edge = 0;
      directions.forEach(([dx, dz], i) => {
        if (x + dx < 0 || x + dx >= side || !mask[k + dx + dz * side]) edge |= 1 << i;
      });
      out.push({ x, z, edge });
    }
  return out;
}

// Each shared vertex has a single phase, also on tile seams. Positive v runs
// south in map coordinates (negative renderer Z). Wave rates follow sqrt(g*k).
export function swells(cells: Cell[]) {
  const ids = new Int32Array((side * sub + 1) ** 2).fill(-1);
  const points: number[] = [],
    tri: number[] = [],
    tint: number[] = [],
    phase: number[] = [],
    rim: number[] = [];
  const stride = side * sub + 1;
  for (const { x, z, edge } of cells) {
    for (let j = 0; j <= sub; j++)
      for (let i = 0; i <= sub; i++) {
        const s = x * sub + i,
          t = z * sub + j,
          k = t * stride + s;
        if (ids[k] < 0) {
          const a = s / sub,
            b = t / sub;
          ids[k] = points.length / 3;
          points.push(a, level, -b);
          const w = stoneNoise(a * 0.41, b * 0.41);
          phase.push(
            a * 2.39 + b * 1.57 + w * 1.09,
            b * 4.33 - a * 1.83 + w * 0.78,
            a * 5.84 + b * 3.08 - w * 2.17
          );
          tint.push(0.009 + w * 0.009, 0.044 + w * 0.026, 0.053 + w * 0.027, 1);
          rim.push(1);
        }
        if (
          (i === sub && edge & 1) ||
          (j === sub && edge & 2) ||
          (!i && edge & 4) ||
          (!j && edge & 8)
        )
          rim[ids[k]] = 0;
        if (i && j)
          tri.push(
            ids[k - stride - 1],
            ids[k - stride],
            ids[k],
            ids[k - stride - 1],
            ids[k],
            ids[k - 1]
          );
      }
  }
  const positions = Float32Array.from(points),
    normals = new Float32Array(positions.length),
    uvs = new Float32Array((points.length / 3) * 2);
  const colours = Float32Array.from(tint);
  for (let j = 0; j < rim.length; j++)
    if (!rim[j]) {
      const l = 0.3 + 0.6 * hash(j, 31);
      for (let c = 0; c < 3; c++) colours[4 * j + c] *= l;
    }
  function advance(seconds: number) {
    for (let i = 0, k = 0, j = 0; i < positions.length; i += 3, k += 2, j++) {
      const a = phase[i] - seconds * 5.3,
        b = phase[i + 1] + seconds * 6.79,
        c = phase[i + 2] - seconds * 8.04;
      const h = rim[j];
      const x = 0.0092 * Math.cos(a),
        y = 0.0052 * Math.cos(b),
        z = 0.0032 * Math.cos(c);
      const sx = 2.39 * x - 1.83 * y + 5.84 * z,
        sz = 1.57 * x + 4.33 * y + 3.08 * z;
      const n = 1 / Math.sqrt(1 + sx * sx + sz * sz);
      positions[i + 1] =
        level +
        0.002 +
        h * (0.035 + 0.0092 * Math.sin(a) + 0.0052 * Math.sin(b) + 0.0032 * Math.sin(c));
      normals[i] = -sx * n;
      normals[i + 1] = n;
      normals[i + 2] = sz * n;
      uvs[k] = positions[i] / 6 - 0.018 * seconds + x * 0.31 + y * 0.22;
      uvs[k + 1] = -positions[i + 2] / 6 - 0.009 * seconds + z * 0.41 - y * 0.27;
    }
  }
  advance(0);
  return { mesh: { positions, normals, uvs, colours, indices: Uint32Array.from(tri) }, advance };
}

export function capillary() {
  const n = 512,
    normal = new Uint8Array(n * n * 4),
    orm = normal.slice(),
    heights = new Float32Array(n * n);
  // All frequencies fit an integer number of cycles within six metres.
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const u = i / n,
        v = j / n,
        id = j * n + i;
      const a = variation(u, v, 8, 9),
        b = variation(u, v, 22, 19);
      const w = u + 0.023 * a + 0.009 * b,
        t = v - 0.039 * a + 0.007 * b;
      const crest =
        Math.sin(6.2831853 * (9 * w + 23 * t)) +
        0.59 * Math.sin(6.2831853 * (41 * w - 14 * t) + b * 3.7) +
        0.34 * Math.sin(6.2831853 * (39 * w + 47 * t) + a * 2.6) +
        0.21 * Math.sin(6.2831853 * (18 * w - 68 * t));
      heights[id] = (crest + 0.66 * variation(u, v, 57, 71)) * (0.037 + 0.052 * a);
      orm.set([255, 24 + 19 * b + 12 * a, 0, 255], id * 4);
    }
  const get = (x: number, y: number) => heights[((x + n) % n) + n * ((y + n) % n)];
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++)
      slope(normal, (j * n + i) * 4, get(i - 1, j) - get(i + 1, j), get(i, j + 1) - get(i, j - 1));
  return { n, normal, orm };
}

export async function moat(r: Renderer, shot: Shot) {
  const ground = shot.draws.find((d) => d.paving?.moor);
  if (!ground) return;
  const cells = inundated(ground.positions, ground.paving!.moor!);
  if (!cells.length) return;
  await shoreline(r, ground.positions, cells);
  const { mesh, advance } = swells(cells);
  const m = r.createMesh({
    ...mesh,
    name: 'Lorencia / sheltered current',
    material: { roughness: 1, metallic: 0 },
  });
  const { n, normal, orm } = capillary();
  await m.setTexture('surface', image(normal, n, n), 'normal');
  await m.setTexture('surface', image(orm, n, n), 'surface');
  r.spawn(m, { pickable: false, weathers: false });
  let time = 0;
  return (dt: number) => {
    if (!(dt > 0 && Number.isFinite(dt))) return;
    time += dt;
    advance(time);
    m.reshape(mesh.positions, { normals: mesh.normals, uvs: mesh.uvs });
  };
}
