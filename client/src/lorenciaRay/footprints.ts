import { brackets, crown, pendants } from './pendant';
import type { Shot } from './capture';
import type { TerrainAtlas } from './terrain';
import { stands } from './lantern';

const density = 48,
  width = 8 * density,
  height = 16 * density,
  floor = 1.65;
type Point = readonly [number, number, number];
export type Face = readonly [Point, Point, Point];

// Only immobile furniture contributes to this ground pass. Compute silhouettes
// from the captured mesh, never from a screenshot or a camera-dependent box.
function furniture(draws: Shot['draws']) {
  const faces: Face[] = [];
  for (const { name, positions: p, indices } of draws) {
    if (!/^(desk_big|bookshelf|drum)$/.test(name)) continue;
    const at = (i: number): Point => [p[3 * i], p[3 * i + 1], -p[3 * i + 2]];
    for (let i = 0; i < indices.length; i += 3) {
      const tri: Face = [at(indices[i]), at(indices[i + 1]), at(indices[i + 2])];
      if (
        tri.every(
          ([x, y, z]) =>
            121 - 0.1 <= x && x < 129.2 && z > 120.9 && z < 137.1 && y >= 1.56 && y < 2.94
        )
      )
        faces.push(tri);
    }
  }
  return faces;
}

export type Receiver = {
  x: number;
  z: number;
  floor: number;
  width: number;
  height: number;
  density: number;
};
const room: Receiver = { x: 121, z: 121, width, height, floor, density };

export function silhouette(faces: Face[], origin?: Point, area = room) {
  const { width, height, floor, density } = area;
  const mask = new Float32Array(width * height);
  function project([x, y, z]: Point) {
    const t = origin ? Math.max(0, y - floor) / (origin[1] - y) : 0;
    return [
      (x - area.x + (x - (origin?.[0] ?? 0)) * t) * density - 0.5,
      (z - area.z + (z - (origin?.[2] ?? 0)) * t) * density - 0.5,
    ];
  }
  for (const f of faces) {
    const [[a, b], [c, d], [e, g]] = f.map(project);
    const det = (c - a) * (g - b) - (e - a) * (d - b);
    if (Math.abs(det) < 0.0001) continue;
    const x0 = Math.max(0, Math.ceil(Math.min(a, c, e))),
      x1 = Math.min(width - 1, Math.max(a, c, e));
    const y0 = Math.max(0, Math.ceil(Math.min(b, d, g))),
      y1 = Math.min(height - 1, Math.max(b, d, g));
    const opacity = origin
      ? 1
      : 1 / (1 + 4 * Math.max(0, Math.min(f[0][1], f[1][1], f[2][1]) - floor));
    for (let j = y0; j <= y1; j++)
      for (let i = x0; i <= x1; i++) {
        const u = ((i - a) * (g - b) - (j - b) * (e - a)) / det;
        const v = ((j - b) * (c - a) - (i - a) * (d - b)) / det;
        if (u >= 0 && v >= 0 && u + v <= 1)
          mask[j * width + i] = Math.max(mask[j * width + i], opacity);
      }
  }
  return mask;
}

// Separable tent penumbra. Constant physical width across a change of
// terrain sampling density. No wrap from the opposite edge of the building.
export function soften(input: Float32Array<ArrayBuffer>, radius: number, area = room) {
  const { width, height } = area;
  let src = input,
    dst = new Float32Array(src.length);
  for (const step of [1, width]) {
    for (let k = 0; k < src.length; k++) {
      const coord = step === 1 ? k % width : Math.floor(k / width);
      const end = (step === 1 ? width : height) - 1 - coord;
      let sum = 0;
      for (let n = -radius; n <= radius; n++) {
        const index = k + Math.max(-coord, Math.min(n, end)) * step;
        sum += src[index] * (1 + radius - Math.abs(n));
      }
      dst[k] = sum / (radius + 1) ** 2;
    }
    [src, dst] = [dst, src];
  }
  return src;
}

// alpha.14 does not always allocate local shadow pages. Bake a visibility
// ratio for the stationary lights only. Moving objects still use the depth pass.
export function underFurniture(draws: Shot['draws']) {
  const faces = furniture(draws);
  if (!faces.length) return;
  const contact = soften(silhouette(faces), 3);
  const blocked = new Float32Array(contact.length);
  const total = new Float32Array(contact.length).fill(0.038);
  const lamps: Point[] = [
    ...stands.map(([x, y, z]): Point => [x, y + 0.07, -z]),
    [130.4, 4.67, 132.04],
    [121.43, 3.6, 127.98],
    [125.3, 3.66, 121.27],
    ...[...brackets, ...pendants, crown].map(([x, y, z]): Point => [x, y, -z]),
  ];
  for (const [id, lamp] of lamps.entries()) {
    const mask = soften(silhouette(faces, lamp), id < 5 ? 4 : 7);
    for (let j = 0, k = 0; j < height; j++)
      for (let i = 0; i < width; i++, k++) {
        const x = 121 + (i + 0.5) / density - lamp[0],
          z = 121 + (j + 0.5) / density - lamp[2];
        const d = lamp[1] - floor;
        const contribution = ((id < 5 ? 1 : 1.42) * d) / (d * d + x * x + z * z) ** 1.5;
        total[k] += contribution;
        blocked[k] += mask[k] * contribution;
      }
  }
  return (x: number, z: number) => {
    const u = Math.min(width - 1, Math.max(0, (x - 121) * density - 0.5)),
      v = Math.min(height - 1, Math.max(0, (z - 121) * density - 0.5));
    const a = Math.floor(u),
      b = Math.floor(v);
    const value = (i: number, j: number) => {
      const k = Math.min(j, height - 1) * width + Math.min(i, width - 1);
      return (1 - 0.94 * contact[k]) * (1 - (0.95 * blocked[k]) / total[k]);
    };
    return (
      ((1 - u + a) * value(a, b) + (u - a) * value(a + 1, b)) * (1 - v + b) +
      ((1 - u + a) * value(a, b + 1) + (u - a) * value(a + 1, b + 1)) * (v - b)
    );
  };
}

export function floorShadows(
  m: { rgba: Uint8Array; orm: Uint8Array },
  atlas: TerrainAtlas,
  draws: Shot['draws']
) {
  const { worldX: x, worldZ: z, width } = atlas;
  if (!x || !z || x[0] > 129 || z[0] > 137 || x[x.length - 1] < 121 || z[z.length - 1] < 121)
    return;
  const visibility = underFurniture(draws);
  if (!visibility) return;
  for (let j = 0; j < z.length; j++) {
    if (z[j] < 121 || z[j] > 137) continue;
    for (let i = 0; i < x.length; i++) {
      if (x[i] < 121 || x[i] > 129) continue;
      const k = 4 * (j * width + i),
        v = visibility(x[i], z[j]);
      m.orm[k] = Math.round(m.orm[k] * v);
      // AO alone only affects ambient light. Apply a partial sRGB attenuation
      // for fixed lamps and soften the specular response out of their reach.
      for (let c = 0; c < 3; c++) m.rgba[k + c] = Math.round(m.rgba[k + c] * Math.sqrt(v));
      m.orm[k + 1] = Math.min(255, m.orm[k + 1] + Math.round((1 - v) * 51));
    }
  }
}
