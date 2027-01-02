import { expect, it, vi } from 'vitest';
import type { MeshInput, Renderer } from 'raysynapse';
import type { Shot } from './capture';
import type { Point } from './joinery';
import {
  approaches,
  castleTile,
  citadel,
  fortifications,
  obscures,
  leadedGlass,
  stains,
} from './citadel';

vi.mock('./pipeline', () => ({ image: (pixels: Uint8Array) => pixels }));

it('leaves the original four portcullises, bridge approaches and inn interior traversable', () => {
  const structures = fortifications();
  expect(structures.filter((a) => a.name.startsWith('portcullis'))).toHaveLength(4);
  expect(structures.filter((a) => a.name.startsWith('gable'))).toHaveLength(6);
  expect(structures.filter((a) => a.name.startsWith('watchtower'))).toHaveLength(4);
  expect(structures.find((a) => a.name === 'grave chapel')).toBeTruthy();
  let triangleCount = 0,
    roofCount = 0;
  for (const { mesh, name } of structures)
    for (const g of mesh.batches.values()) {
      if (name.startsWith('gable ')) roofCount += g.indices.length / 3;
      else triangleCount += g.indices.length / 3;
      for (let k = 0; k < g.positions.length; k += 3) {
        const x = g.positions[k],
          y = g.positions[k + 1],
          z = g.positions[k + 2];
        if (y < 3.34) throw Error('Unplanned ground contact');
        if (x > 120.51 && x < 129.5 && z > -137.52 && z < -120.51 && y < 4.92)
          throw Error('Entered the inn');
        for (const [cx, cz, s, c] of approaches) {
          const u = (x - cx) * c - (z - cz) * s;
          const v = (x - cx) * s + (z - cz) * c;
          if (Math.abs(u) < 2 && Math.abs(v) < 2 && y < 4.15) throw Error('Gate clearance');
        }
      }
    }
  expect(triangleCount).toBeGreaterThan(10000);
  expect(triangleCount).toBeLessThan(60000);
  // Six removable roofs, with a separate face and broken lip for each
  // slate. These should never double up on top of the old continuous strips.
  expect(roofCount).toBeGreaterThan(60000);
  expect(roofCount).toBeLessThan(78000);
});

it('retains street sightlines, cutting away only the overhead sections on the camera path', () => {
  const all = fortifications();
  const blocked = (eye: Point, ray: Point) =>
    all.filter((a) => obscures(a.cover, eye, ray)).map((a) => a.name);
  expect(blocked([134, 3.3, -161], [0, 0.18, 0.98])).toEqual([]);
  expect(blocked([125.8, 3.05, -130.6], [-0.323, -0.024, -0.946])).toEqual([]);
  expect(blocked([141, 6, -134], [-0.95, -0.052, 0.315])).toEqual([]);
  const aim: Point = [125.83 - 134.65, 5.48 - 7.66, -129.52 + 123.82];
  const ray = aim.map((v) => v / Math.hypot(...aim)) as Point;
  expect(blocked([134.65, 7.66, -123.82], ray)).not.toContain('gable 0');
  expect(blocked([125, 7.66, -123.82], ray)).toContain('gable 0');
  expect(blocked([130, 10, -130], [-0.564, -0.826, 0])).toEqual(['gable 0']);
  expect(blocked([134, 8, -154], [0, -0.68, 0.733])).toContain('portcullis 0');
  expect(blocked([134, 8, -154], [0, -0.68, -0.733])).toEqual([]);
});

it('bakes distinct, opaque, deterministic slate and stone courses with relief', () => {
  const slate = castleTile(true),
    ashlar = castleTile(false);
  expect(slate.rgba.every((v, i) => i % 4 !== 3 || v === 255)).toBe(true);
  expect(ashlar.rgba.every((v, i) => i % 4 !== 3 || v === 255)).toBe(true);
  expect(slate.rgba.some((v, i) => v !== ashlar.rgba[i])).toBe(true);
  expect(ashlar.normal.some((v, i) => i % 4 === 0 && v > 147)).toBe(true);
  expect(slate.orm.some((v, i) => i % 4 === 1 && v < 146)).toBe(true);
  const again = castleTile(true);
  expect(slate.rgba.every((v, i) => v === again.rgba[i])).toBe(true);
});

it('uploads finite indexed surfaces with usable tangent charts and leaves actors alone', async () => {
  let faces = 0;
  const sections = new Map<string, { visible: boolean }>();
  const camera = { position: { toArray: () => [125, 3.1, -129] }, direction: [0, -1, 0] };
  const r = {
    camera,
    createMesh: (m: MeshInput) => {
      const p = Float32Array.from(m.positions),
        t = m.indices!,
        n = m.normals!,
        u = Float32Array.from(m.uvs!);
      if (n.length !== p.length || u.length !== (p.length / 3) * 2) throw Error('Vertex layout');
      if (!p.every(Number.isFinite) || !n.every(Number.isFinite) || !u.every(Number.isFinite))
        throw Error('Non-finite vertex');
      for (let i = 0; i < t.length; i += 3) {
        const a = t[i],
          b = t[i + 1],
          c = t[i + 2];
        const ux = u[2 * b] - u[2 * a],
          uy = u[2 * b + 1] - u[2 * a + 1];
        const vx = u[2 * c] - u[2 * a],
          vy = u[2 * c + 1] - u[2 * a + 1];
        if (!(Math.abs(ux * vy - uy * vx) > 1e-10)) throw Error('Singular UVs on ' + m.name);
        const x = p[3 * b] - p[3 * a],
          y = p[3 * b + 1] - p[3 * a + 1],
          z = p[3 * b + 2] - p[3 * a + 2];
        const d = p[3 * c] - p[3 * a],
          e = p[3 * c + 1] - p[3 * a + 1],
          f = p[3 * c + 2] - p[3 * a + 2];
        const facing =
          (y * f - z * e) * n[3 * a] +
          (z * d - x * f) * n[3 * a + 1] +
          (x * e - y * d) * n[3 * a + 2];
        if (!(facing > 1e-9)) throw Error('Missing area or inverted face on ' + m.name);
        faces++;
      }
      return { name: m.name, setTexture: async () => {} };
    },
    spawn: (model: MeshInput) => {
      const piece = { visible: true };
      sections.set(model.name!, piece);
      return piece;
    },
  } as unknown as Renderer;
  const actor = Object.freeze({ name: 'Lumen', surface: Object.freeze({ character: true }) });
  await citadel(r, { draws: [actor] } as unknown as Shot);
  expect(faces).toBe(0);
  const tick = await citadel(r, { draws: [{ name: 'Lorencia' }, actor] } as unknown as Shot);
  expect(faces).toBeGreaterThan(10000);
  const visible = (name: string) =>
    [...sections.entries()]
      .filter(([k]) => k.startsWith('Lorencia ' + name + ' /'))
      .some(([, p]) => p.visible);
  expect(visible('gable 0')).toBe(true);
  camera.position.toArray = () => [125, 11, -129];
  tick();
  expect(visible('gable 0')).toBe(false);
  expect(visible('footings')).toBe(true);
  expect(visible('portcullis 2')).toBe(true);
  camera.position.toArray = () => [134, 8, -150];
  tick();
  expect(visible('portcullis 0')).toBe(false);
  expect(visible('footings')).toBe(true);
  camera.position.toArray = () => [125, 3, -129];
  tick();
  expect(visible('gable 0')).toBe(true);
});

it('keeps leaded glass opaque and varies colour across the four rooms', () => {
  const { rgba, n } = leadedGlass();
  expect(rgba.length).toEqual(n * n * 4);
  const rooms = [0, 1, 2, 3].map((j) => {
    let lo = 255,
      hi = 0,
      sum = 0;
    for (let y = 0; y < n; y++)
      for (let x = 0; x < n / 4; x++) {
        const k = 4 * (y * n + x + (j * n) / 4);
        if (rgba[k + 3] !== 255) throw Error('transparent glass');
        const g = rgba[k + 1];
        sum += g;
        lo = Math.min(lo, g);
        hi = Math.max(hi, g);
      }
    expect(hi - lo).toBeGreaterThan(110);
    return sum;
  });
  expect(new Set(rooms).size).toBe(4);
});

it('darkens the wet footing and keeps the tint continuous at duplicated vertices', () => {
  const wall = [109, 0.33, -125, 111, 1.2, -125, 109, 0.33, -125];
  const weather = stains(wall, false);
  const dry = stains(wall, true);
  expect(weather.length).toBe(12);
  expect(weather.slice(8)).toEqual(weather.slice(0, 4));
  expect(weather[0]).toBeLessThan(dry[0]);
  expect(weather.every((v, i) => (i % 4 === 3 ? v === 1 : v >= 0 && v <= 1))).toBe(true);
});
