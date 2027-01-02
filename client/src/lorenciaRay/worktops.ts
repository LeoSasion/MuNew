import type { Renderer } from 'raysynapse';
import type { Joinery } from './joinery';
import { image, type Draw } from './pipeline';
import { stands } from './lantern';
import { brackets, pendants } from './pendant';
import { slope } from './oak';
import { brocade, patina } from './patina';
import { silhouette, soften, type Face } from './footprints';

type P = Face[0];
type Surface = {
  x: number;
  z: number;
  floor: number;
  w: number;
  h: number;
  u: number;
  v: number;
  density: number;
  lamps: P[];
  tray?: boolean;
  cloth?: boolean;
};
const width = 2048,
  height = 1024;
const lamps: P[] = stands.map(([x, y, z]) => [x, y + 0.044, -z]);
function light([x, y, z]: P): P {
  return [x, y, -z];
}

// Metric islands in a single atlas. A little pad around each face prevents
// filtering a different table's colour through the edge at oblique angles.
export const slabs: Surface[] = [
  {
    x: 121.48,
    z: 134.15,
    floor: 2.704,
    w: 6.04,
    h: 0.704,
    u: 32,
    v: 14,
    density: 324,
    lamps: [...lamps.slice(0, 3), ...pendants.map(light), [126.78, 3.58, 136.78]],
  },
  {
    x: 120.97,
    z: 124.98,
    floor: 2.41,
    w: 2.06,
    h: 1.04,
    u: 12,
    v: 274,
    density: 245,
    lamps: [light(brackets[1])],
  },
  {
    x: 120.97,
    z: 128.98,
    floor: 2.41,
    w: 2.06,
    h: 1.04,
    u: 12,
    v: 566,
    density: 245,
    lamps: [light(brackets[3])],
  },
  {
    x: 123.85,
    z: 121.35,
    floor: 2.407,
    w: 2.08,
    h: 2.02,
    u: 544,
    v: 274,
    density: 245,
    lamps: [lamps[4], [125.3, 3.66, 121.27]],
  },
  {
    x: 126,
    z: 126.98,
    floor: 2.409,
    w: 3.03,
    h: 2.1,
    u: 1080,
    v: 274,
    density: 245,
    lamps: [lamps[3], [127.8, 3.87, 129.32]],
  },
  {
    x: 127.0085,
    z: 127.261,
    floor: 2.494,
    w: 0.899,
    h: 1.486,
    u: 1846,
    v: 274,
    density: 210,
    lamps: [lamps[3], [127.8, 3.87, 129.32]],
    tray: true,
  },
  {
    x: 123.185,
    z: 134.12,
    floor: 2.713,
    w: 0.59,
    h: 0.713,
    u: 1846,
    v: 626,
    density: 314,
    lamps: [lamps[0], lamps[1], light(pendants[0])],
    cloth: true,
  },
];

function triangles(p: ArrayLike<number>, ix: ArrayLike<number>, add: (t: Face) => void) {
  const at = (i: number): P => [p[3 * i], p[3 * i + 1], -p[3 * i + 2]];
  for (let i = 0; i < ix.length; i += 3) add([at(ix[i]), at(ix[i + 1]), at(ix[i + 2])]);
}
function contains(s: Surface, [x, , z]: P, margin = 0) {
  return (
    x >= s.x - margin && x <= s.x + s.w + margin && z >= s.z - margin && z <= s.z + s.h + margin
  );
}

// Only static tableware casts into the wood. Never capture the player,
// a moving lamp, NPC, or the shadow of an object from an outdoor batch.
export function tableFaces(draws: Draw[], b: Joinery) {
  const tops: Face[][] = slabs.map(() => []),
    props: Face[][] = slabs.map(() => []);
  const collect = (t: Face, source: string) => {
    const timber = source === 'desk_big';
    const y = Math.min(t[0][1], t[1][1], t[2][1]);
    const high = Math.max(t[0][1], t[1][1], t[2][1]);
    if (high < 2.405 || y > 3.31) return;
    for (const [i, s] of slabs.entries()) {
      if (!contains(s, t[0], 0.06)) continue;
      if (
        (s.cloth ? source === 'wine' : s.tray ? source === 'walnut' : timber) &&
        Math.abs(y - s.floor) < 0.003 &&
        high - y < 0.0001 &&
        t.every((p) => contains(s, p))
      )
        tops[i].push(t);
      if (
        !timber &&
        source !== 'wine' &&
        high > s.floor + 0.001 &&
        y >= s.floor - 0.006 &&
        high < s.floor + 0.62 &&
        t.every((p) => contains(s, p, 0.06))
      )
        props[i].push(t);
    }
  };
  for (const d of draws) {
    if (
      d.surface?.character ||
      !/^(desk_big|bottle|winecup|candle|plate2?|pot3|apple)$/.test(d.name)
    )
      continue;
    triangles(d.positions, d.indices, (t) => collect(t, d.name));
  }
  for (const [m, g] of b.batches)
    if (m !== 'flame' && m !== 'shadow') triangles(g.positions, g.indices, (t) => collect(t, m));
  return { tops, props };
}

export function occlusion(s: Surface, props: Face[]) {
  const density = 100;
  const grid = {
    ...s,
    density,
    width: Math.ceil(s.w * density),
    height: Math.ceil(s.h * density),
  };
  const w = grid.width,
    h = grid.height;
  const mask = silhouette(props, undefined, grid);
  // The separable filter uses its input for the second pass. Preserve the
  // unblurred coverage for the wider penumbra.
  const touch = soften(mask.slice(), 3, grid);
  const broad = soften(mask, 11, grid);
  const total = new Float32Array(w * h).fill(0.26),
    blocked = new Float32Array(w * h);
  for (const lamp of s.lamps) {
    const visible = props.filter((t) =>
      t.every(
        ([x, y, z]) =>
          y < lamp[1] - 0.054 && (Math.abs(x - lamp[0]) > 0.2 || Math.abs(z - lamp[2]) > 0.19)
      )
    );
    const cover = soften(silhouette(visible, lamp, grid), lamp[1] - s.floor < 0.75 ? 4 : 7, grid);
    const dy = lamp[1] - s.floor;
    for (let k = 0; k < cover.length; k++) {
      const x = s.x + ((k % w) + 0.5) / density - lamp[0],
        z = s.z + (Math.floor(k / w) + 0.5) / density - lamp[2];
      const d = x * x + z * z + dy * dy,
        energy = dy / (d * Math.sqrt(d));
      total[k] += energy;
      blocked[k] += energy * cover[k];
    }
  }
  for (let k = 0; k < mask.length; k++)
    mask[k] = Math.max(
      0.19,
      (1 - 0.54 * touch[k] - 0.28 * broad[k]) * (1 - (0.55 * blocked[k]) / total[k])
    );
  return (x: number, z: number) => {
    const u = Math.min(w - 1.001, Math.max(0, x * density - 0.5)),
      v = Math.min(h - 1.001, Math.max(0, z * density - 0.5));
    const i = Math.floor(u),
      j = Math.floor(v),
      k = i + w * j;
    return (
      (mask[k] * (1 - u + i) + mask[k + 1] * (u - i)) * (1 - v + j) +
      (mask[k + w] * (1 - u + i) + mask[k + w + 1] * (u - i)) * (v - j)
    );
  };
}

export async function worktops(r: Renderer, draws: Draw[], b: Joinery) {
  if (!draws.some((d) => d.name === 'desk_big')) return;
  const { tops, props } = tableFaces(draws, b);
  if (!tops.some((a, i) => a.length && !slabs[i].tray && !slabs[i].cloth)) return;
  const positions: number[] = [],
    normals: number[] = [],
    indices: number[] = [],
    uvs: number[] = [];
  const rgb = new Uint8Array(width * height * 4),
    orm = new Uint8Array(rgb.length),
    normal = new Uint8Array(rgb.length);
  const depth = new Float32Array(width * height);
  for (const [id, s] of slabs.entries()) {
    if (!tops[id].length) continue;
    const shade = occlusion(s, props[id]);
    const { x, z, u, v, density: d } = s;
    // Mirror the actual top triangles including the offset halves of
    // round tables. A sub-millimetre finish sits under the vessel feet.
    for (const face of tops[id])
      for (const [a, y, c] of face) {
        indices.push(indices.length);
        positions.push(a, y + 0.00048, -c);
        normals.push(0, 1, 0);
        uvs.push((u + (a - x) * d) / width, (v + (c - z) * d) / height);
      }
    const w = Math.ceil(s.w * d),
      h = Math.ceil(s.h * d);
    for (let j = -9; j < h + 9; j++)
      for (let i = -9; i < w + 9; i++) {
        const k = u + i + (v + j) * width,
          dx = (i + 0.5) / d,
          dz = (j + 0.5) / d;
        depth[k] = s.cloth
          ? brocade(rgb, orm, k * 4, dx, dz, shade(dx, dz))
          : patina(rgb, orm, k * 4, x + dx, z + dz, s.tray ? dx : dz, shade(dx, dz), !!s.tray);
      }
    for (let j = -8; j < h + 8; j++)
      for (let i = -8; i < w + 8; i++) {
        const k = u + i + (v + j) * width;
        slope(
          normal,
          4 * k,
          (depth[k - 1] - depth[k + 1]) * d * 0.5,
          (depth[k - width] - depth[k + width]) * d * 0.5
        );
      }
  }
  const mesh = r.createMesh({
    name: 'Lorencia inn / rubbed oak',
    positions,
    normals,
    indices,
    uvs,
    material: { doubleSided: true, roughness: 1, metallic: 1 },
  });
  await mesh.setTexture('surface', image(rgb, width, height));
  await mesh.setTexture('surface', image(orm, width, height), 'surface');
  await mesh.setTexture('surface', image(normal, width, height), 'normal');
  r.spawn(mesh);
  return mesh;
}
