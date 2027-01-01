// Broken rock between the masonry and the high water mark. A shelf forms
// where dry ground rises behind a wet tile; no support means no boulder.
import type { Renderer } from 'raysynapse';
import { Joinery, type Point } from './joinery';
import { hash, stoneNoise } from './moor';
import { forestFloor } from './wilds';
import { image } from './pipeline';
import { slope, variation } from './oak';

export function shingle(p: Float32Array, cells: readonly { x: number; z: number; edge: number }[]) {
  const g = new Joinery(),
    height = forestFloor(p);
  function chunk(x: number, z: number, w: number, d: number, h: number, angle: number, id: number) {
    const s = Math.sin(angle),
      c = Math.cos(angle);
    const face = (i: number, r: number, y: number): Point => {
      const t = (i * 2 * Math.PI) / 7 + hash(i, id) * 0.38;
      const size = r * (0.76 + hash(id, i + 7) * 0.42);
      const u = w * (Math.cos(t) * size + 0.14 * y),
        v = d * (Math.sin(t) * size - 0.17 * y);
      return [
        x + c * u - s * v,
        0.052 + h * (y + 0.14 * Math.sin(t + 0.7) + 0.13 * hash(id, i)),
        z + s * u + c * v,
      ];
    };
    const cap: Point = [x + w * 0.12 * c, 0.052 + h * 1.067, z + w * 0.12 * s];
    for (let i = 0; i < 7; i++) {
      const j = (i + 1) % 7;
      const lower = (a: number) => face(a, 1.1, -0.24);
      const mid = (a: number) => face(a, 0.95, 0.59);
      const top = (a: number) => face(a, 0.67, 0.88);
      g.quad('ebony', lower(i), mid(i), mid(j), lower(j));
      g.quad('ebony', mid(i), top(i), top(j), mid(j));
      g.tri('ebony', top(i), cap, top(j));
    }
  }
  for (const { x, z, edge } of cells) {
    if (!edge || x < 2 || z < 2 || x >= 254 || z >= 254) continue;
    for (let k = 0; k < 4; k++) {
      if (!(edge & (1 << k))) continue;
      const dx = [1, 0, -1, 0][k],
        dz = [0, 1, 0, -1][k],
        id = 4 * (z * 256 + x) + k;
      const a = x + 0.5 + 0.5 * dx,
        b = -z - 0.5 - 0.5 * dz;
      const shore = height(a + dx * 1.24, b - dz * 1.24);
      if (shore === undefined || shore < 0.49) continue;
      const seat = stoneNoise(a * 0.34, b * 0.34);
      const inner = Math.abs(a - 134) < 24 && Math.abs(b + 128) < 24;
      if (!inner && hash(id, 19) > 0.17 + seat * 0.59) continue;
      const v = (hash(id, 401) - 0.5) * 0.27;
      const theta = Math.atan2(dx, dz);
      const extent = inner ? 0.89 : 0.71;
      const peak =
        Math.min(1.22, shore - 0.14) *
        (inner ? 0.47 + 0.42 * seat + 0.11 * hash(id, 31) : 0.2 + 0.42 * seat);
      chunk(
        a + v * dz,
        b + v * dx,
        extent * (0.8 + 0.44 * hash(id, 30)),
        0.36 + 0.66 * seat,
        peak,
        theta + 0.32 * hash(id, 71),
        id
      );
      for (let j = 0; j < 3; j++) {
        const u = hash(id, 36 + j) - 0.5,
          dist = 0.33 + 0.84 * hash(id, j + 154);
        const t = 0.17 + hash(id, j + 46) * 0.36;
        chunk(
          a + dz * u - dx * dist,
          b + dx * u + dz * dist,
          t,
          t * 0.74,
          t * (0.71 + hash(id, j + 6)),
          theta + u * 1.2,
          id + 500 + j
        );
      }
    }
  }
  const rocks = g.batches.get('ebony');
  if (!rocks) return;
  const colours = [];
  for (let k = 0; k < rocks.positions.length; k += 3) {
    const x = rocks.positions[k],
      y = rocks.positions[k + 1],
      z = rocks.positions[k + 2];
    const l = stoneNoise(x * 2.3, z * 2.3);
    const dry = Math.max(0, Math.min(1, (y - 0.31 - 0.08 * l) * 5));
    const m = stoneNoise(x * 4.9, z * 4.9) * dry * Math.max(0, rocks.normals[k + 1]);
    const v = (0.32 + 0.58 * dry) * (0.55 + 0.45 * l);
    colours.push(v * (0.96 - 0.21 * m), v * (0.96 + 0.08 * m), v * (1 - 0.36 * m), 1);
  }
  return { ...rocks, colours };
}

export async function shoreline(
  r: Renderer,
  p: Float32Array,
  cells: Parameters<typeof shingle>[1]
) {
  const rock = shingle(p, cells);
  if (!rock) return;
  const model = r.createMesh({
    ...rock,
    name: 'Lorencia / riprap',
    material: { roughness: 1, doubleSided: true },
  });
  const n = 256,
    rgba = new Uint8Array(n * n * 4),
    normal = rgba.slice(),
    orm = rgba.slice(),
    relief = new Float32Array(n * n);
  for (let i = 0; i < relief.length; i++) {
    const u = (i % n) / n,
      v = Math.floor(i / n) / n;
    const warp = variation(u, v, 9, 9),
      deposit = variation(u, v + warp * 0.03, 7, 16);
    const line = Math.abs(variation(u, v + 0.03 * warp, 11, 24) - 0.5);
    const crevice = Math.pow(Math.max(0, 1 - 14 * line), 2);
    const dust = variation(u, v, 129, 115);
    const shade = 54 + 48 * deposit + 27 * dust - 39 * crevice;
    rgba.set([shade * 0.92, shade * 0.98, shade, 255], i * 4);
    orm.set([255 - 118 * crevice, 62 + 74 * dust + 42 * crevice, 0, 255], i * 4);
    relief[i] = deposit * 1.27 + warp * 1.43 - 0.21 * crevice + 0.13 * dust;
  }
  const get = (x: number, y: number) => relief[((x + n) % n) + n * ((y + n) % n)];
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++)
      slope(normal, (j * n + i) * 4, get(i - 1, j) - get(i + 1, j), get(i, j + 1) - get(i, j - 1));
  await model.setTexture('surface', image(rgba, n, n));
  await model.setTexture('surface', image(normal, n, n), 'normal');
  await model.setTexture('surface', image(orm, n, n), 'surface');
  r.spawn(model, { pickable: false });
}
