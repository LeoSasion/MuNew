import {
  cornerTint,
  solid,
  coverage,
  SIDE,
  STRIDE,
  type GroundProfile,
  type partitionGround,
} from './ground';
import type { PbrMaps } from './image';
import { dampEarth } from './soil';
import { clamp, ease, frac, hash, slope } from './material';

type Mesh = NonNullable<ReturnType<typeof partitionGround>>['land'];
export type RoadProfile = {
  name: string;
  setts: number;
  slabs: number;
  exclude: (x: number, z: number) => boolean;
  // Bound the atlas and reduce sampling density for unusually large maps.
  density: number;
  // The atlas already identifies the high-resolution region via its UV footprint.
  nearDensity?: number;
  maxSide: number;
};

function noise(x: number, z: number) {
  const i = Math.floor(x),
    j = Math.floor(z),
    u = ease(x - i),
    v = ease(z - j);
  return (
    (1 - v) * ((1 - u) * hash(i, j) + u * hash(i + 1, j)) +
    v * ((1 - u) * hash(i, j + 1) + u * hash(i + 1, j + 1))
  );
}
const smooth = (v: number) => ease(clamp(v));
const channel = (v: number) => Math.max(0, Math.min(255, Math.round(v)));

// Source charts can have a narrow footprint on just one axis. Reconstruct
// the contact shadows continuously, even across a 9 by 80 texel chart.
function sample(channel: Uint8Array, k: number, row: number, step: number, u: number, v: number) {
  const top = channel[k] + u * (channel[k + step] - channel[k]);
  const bottom = channel[k + row] + u * (channel[k + row + step] - channel[k + row]);
  return top + v * (bottom - top);
}

// A joint can hold standing water while the crown beside it remains exposed.
// All heights are in metres. Soften the meniscus over the last 3 mm.
export function waterCover(head: number, stone: number, retention: number) {
  return retention * smooth((head - stone + 0.001) / 0.003);
}

// Reduce standing water on grades. Take the lowest retention at each
// shared vertex and interpolate across the cell to avoid square pools.
function drainage(src: Mesh, road: number[]) {
  const stride = SIDE + 1;
  const vertices = new Float32Array(stride * stride).fill(1),
    p = src.positions;
  for (const cell of road) {
    const i = 12 * cell,
      k = p[i] - stride * p[i + 2];
    const a = p[i + 1],
      b = p[i + 4],
      c = p[i + 7],
      d = p[i + 10];
    const fall = Math.max(Math.abs(a - b), Math.abs(c - d), Math.abs(b - c), Math.abs(a - d));
    const hold = 1 - smooth((fall - 0.008) * 14);
    for (const index of [k, k + 1, k + stride, k + stride + 1])
      vertices[index] = Math.min(hold, vertices[index]);
  }
  return vertices;
}

function select(src: Mesh, cells: number[]) {
  const positions = new Float32Array(12 * cells.length),
    normals = new Float32Array(positions.length),
    uvs = new Float32Array(8 * cells.length),
    indices = new Uint32Array(6 * cells.length);
  for (let i = 0; i < cells.length; i++) {
    const cell = cells[i];
    positions.set(src.positions.subarray(12 * cell, 12 * cell + 12), 12 * i);
    normals.set(src.normals.subarray(12 * cell, 12 * cell + 12), 12 * i);
    uvs.set(src.uvs.subarray(8 * cell, 8 * cell + 8), 8 * i);
    for (let j = 0; j < 6; j++) indices[6 * i + j] = src.indices[cell * 6 + j] + 4 * (i - cell);
  }
  return { positions, normals, uvs, indices };
}

// Height-aware mixing favours the edges of raised setts over low mortar.
// At the endpoints the artist's original coverage is preserved exactly.
export function verge(weight: number, relief: number, grit: number) {
  return smooth(weight + 4 * weight * (1 - weight) * (0.36 * (relief - 0.5) + 0.5 * (grit - 0.5)));
}

const pad = 3;
export function roadLayout(
  low: number,
  high: number,
  density: number,
  near: number,
  maxSide: number
) {
  if (
    !Number.isInteger(low) ||
    !Number.isInteger(high) ||
    low < 0 ||
    high < 0 ||
    low + high < 1 ||
    ![density, near, maxSide].every(Number.isInteger) ||
    near < density
  )
    return;
  const limit = Math.min(4096, maxSide);
  const basePitch = Math.min(
    density + 2 * pad,
    Math.floor(limit / Math.ceil(Math.sqrt(low + high)))
  );
  const nearPitch = high ? near + 2 * pad : basePitch;
  if (basePitch < 24 + 2 * pad || nearPitch > limit) return;
  // Leave headroom for a denser spawn area without reserving the maximum
  // atlas on a sparse map. Snap the first layout to a complete row of near cells.
  let span = Math.min(
    limit,
    Math.ceil(Math.sqrt(low * basePitch ** 2 + high * nearPitch ** 2) / nearPitch) * nearPitch
  );
  const grid = (count: number, pitch: number) => {
    const cols = Math.max(
      1,
      Math.min(Math.floor(span / pitch), high ? count : Math.ceil(Math.sqrt(count)))
    );
    return {
      cols,
      pitch,
      width: count ? cols * pitch : 0,
      height: Math.ceil(count / cols) * pitch,
      index: 0,
    };
  };
  let regular = grid(low, basePitch),
    focus = grid(high, nearPitch);
  if (regular.height + focus.height > limit && span < limit) {
    span = limit;
    regular = grid(low, basePitch);
    focus = grid(high, nearPitch);
  }
  const width = Math.max(regular.width, focus.width),
    height = regular.height + focus.height;
  if (height > limit) return;
  return { regular, focus, width, height, basePitch, nearPitch };
}
// Work only on the remaining atlas mesh from partitionGround. Each tile gets
// its own padded rectangle. No new surfaces, changes to height or z-fighting.
export function roadAtlas(
  src: Mesh,
  layers: Uint8Array,
  atlas: PbrMaps,
  field: PbrMaps,
  ground: GroundProfile,
  profile: RoadProfile
) {
  const { setts, slabs, density, maxSide } = profile;
  if (
    layers.length !== SIDE * SIDE * STRIDE ||
    !Number.isInteger(density) ||
    !Number.isInteger(maxSide) ||
    setts === slabs ||
    [setts, slabs].some(
      (i) => !Number.isInteger(i) || i < 0 || i >= 255 || ground.layers.includes(i)
    )
  )
    return;
  const road: number[] = [],
    rest: number[] = [],
    active = new Uint8Array(SIDE * SIDE);
  const path = (id: number) => id === setts || id === slabs;
  const valid = (id: number) => path(id) || ground.layers.includes(id);
  for (let i = 0; i < src.positions.length / 12; i++) {
    const x = src.positions[12 * i],
      z = -src.positions[12 * i + 2],
      tile = z * SIDE + x,
      k = STRIDE * tile;
    const a = layers[k],
      b = layers[k + 1];
    if (
      (path(a) || path(b) || ground.soil?.cell(x, z)) &&
      valid(a) &&
      (valid(b) || b === 255) &&
      solid(src.positions, 12 * i) &&
      !profile.exclude(x, z)
    ) {
      active[tile] = 1;
      road.push(i);
    } else rest.push(i);
  }
  if (!road.length) return;
  const near = profile.nearDensity ?? density;
  if (!Number.isInteger(near) || near < density) return;
  // Stack two grids. Both read one occupancy mask so a density boundary
  // cannot turn into a faded strip or a duplicate pair of triangles.
  // A focus boundary can leave only nine samples along one axis. Give
  // slab/soil edges a square high-density cell too, if the page fits.
  // Drop only that extension on tight budgets, keeping the focus intact.
  const priority = (cell: number) => {
    const i = 8 * cell;
    const u = Math.abs(src.uvs[i + 4] - src.uvs[i]) * atlas.width,
      v = Math.abs(src.uvs[i + 5] - src.uvs[i + 1]) * atlas.height;
    if (near === density) return 0;
    if (Math.min(u, v) > density + 0.01) return 2;
    if (ground.soil?.cell(src.positions[12 * cell], -src.positions[12 * cell + 2])) return 1;
    if (Math.max(u, v) <= density + 0.01) return 0;
    const k = STRIDE * (src.positions[12 * cell] - SIDE * src.positions[12 * cell + 2]);
    const a = layers[k],
      b = layers[k + 1];
    return (a === slabs && ground.layers.includes(b)) || (b === slabs && ground.layers.includes(a))
      ? 1
      : 0;
  };
  const ranks = road.map(priority);
  let threshold = 1;
  let high = ranks.filter((n) => n >= threshold).length;
  let layout = roadLayout(road.length - high, high, density, near, maxSide);
  if (!layout && ranks.includes(1)) {
    threshold = 2;
    high = ranks.filter((n) => n >= threshold).length;
    layout = roadLayout(road.length - high, high, density, near, maxSide);
  }
  if (!layout) return;
  const { regular, focus, width, height, basePitch, nearPitch } = layout;
  const rgba = new Uint8Array(width * height * 4),
    normal = new Uint8Array(rgba.length),
    orm = new Uint8Array(rgba.length);
  const mesh = select(src, road);
  const level = new Float32Array(nearPitch * nearPitch),
    mix = new Float32Array(nearPitch * nearPitch);
  const tint = new Float32Array(12);
  const retention = drainage(src, road);
  const transition = (x: number, z: number) => {
    if (x < 0 || z < 0 || x >= SIDE || z >= SIDE) return false;
    const i = z * SIDE + x,
      k = i * STRIDE;
    return (
      active[i] ||
      (ground.layers.includes(layers[k]) &&
        (layers[k + 1] === 255 || ground.layers.includes(layers[k + 1])))
    );
  };
  for (let i = 0; i < road.length; i++) {
    const x0 = mesh.positions[i * 12],
      z0 = -mesh.positions[i * 12 + 2];
    const soil = ground.soil?.cell(x0, z0) ? ground.soil : undefined;
    const cornerIndex = x0 + (SIDE + 1) * z0;
    const group = ranks[i] >= threshold ? focus : regular;
    const { cols, pitch } = group,
      n = pitch - 2 * pad,
      cell = group.index++;
    const left = (cell % cols) * pitch,
      top = (group === focus ? regular.height : 0) + Math.floor(cell / cols) * pitch;
    const loX = transition(x0 - 1, z0),
      hiX = transition(x0 + 1, z0),
      loZ = transition(x0, z0 - 1),
      hiZ = transition(x0, z0 + 1);
    const u0 = mesh.uvs[8 * i] * atlas.width,
      v0 = mesh.uvs[8 * i + 1] * atlas.height;
    const du = mesh.uvs[8 * i + 4] * atlas.width - u0,
      dv = mesh.uvs[8 * i + 5] * atlas.height - v0;
    // Same nine-tap corner tint as the adjoining forest batch.
    for (let c = 0; c < 4; c++) {
      const a = c === 1 || c === 2 ? 1 : 0,
        b = c >= 2 ? 1 : 0;
      mesh.uvs[8 * i + 2 * c] = (left + pad + a * n) / width;
      mesh.uvs[8 * i + 2 * c + 1] = (top + pad + b * n) / height;
      cornerTint(
        tint,
        c * 3,
        atlas.rgba,
        atlas.width,
        atlas.height,
        u0 + a * du,
        v0 + b * dv,
        ground.tint
      );
    }
    for (let j = 0; j < pitch; j++)
      for (let k = 0; k < pitch; k++) {
        const u = (k - pad + 0.5) / n,
          v = (j - pad + 0.5) / n,
          x = x0 + u,
          z = z0 + v;
        const index = (top + j) * width + left + k,
          dst = index * 4,
          pos = j * pitch + k;
        const X = Math.max(0, Math.min(SIDE - 1, Math.floor(x))),
          Z = Math.max(0, Math.min(SIDE - 1, Math.floor(z)));
        const key = (Z * SIDE + X) * STRIDE,
          a = layers[key],
          b = layers[key + 1];
        const alpha = b === 255 ? 0 : coverage(layers, key, clamp(x - X), clamp(z - Z));
        const street = (path(a) ? 1 - alpha : 0) + (path(b) ? alpha : 0);
        const large = (a === slabs ? 1 - alpha : 0) + (b === slabs ? alpha : 0);
        // Adjacent water, raised floors or custom surfaces keep the original PBR.
        const edge = smooth(
          Math.min(loX ? 1 : u, hiX ? 1 : 1 - u, loZ ? 1 : v, hiZ ? 1 : 1 - v) * 5.5
        );
        const sx = Math.max(0, Math.min(atlas.width - 1, u0 + u * du - 0.5)),
          sz = Math.max(0, Math.min(atlas.height - 1, v0 + v * dv - 0.5));
        const ix = Math.floor(sx),
          iz = Math.floor(sz),
          tx = sx - ix,
          tz = sz - iz;
        const source = (iz * atlas.width + ix) * 4,
          stride = iz === atlas.height - 1 ? 0 : atlas.width * 4;
        const step = ix === atlas.width - 1 ? 0 : 4;
        const fieldIndex =
          4 *
          (Math.floor(frac(z / ground.span) * field.height) * field.width +
            Math.floor(frac(x / ground.span) * field.width));
        const broad = noise(x * 0.58, z * 0.58),
          clod = noise(x * 5.4, z * 5.4),
          grit = noise(x * 34, z * 34);
        const sand = hash(Math.floor(x * 139), Math.floor(z * 139)) - 0.5;
        // Bend the bed joints independently of the vertical cuts. Each
        // head joint has a single displaced boundary shared by both stones.
        const chipNoise = noise(15.7 * x + 3.1 * z, 18.2 * z - 4.5 * x);
        const slab = large > 0 && (large === street || large > 0.5 + (clod - 0.5) * 0.31);
        const course = slab ? 2.5 : 3.85;
        const t =
            (z +
              0.019 * (noise(x * 2.2, z * 1.8) - 0.5) +
              0.018 * (clod - 0.5) +
              0.008 * (chipNoise - 0.5)) *
            course,
          row = Math.floor(t);
        const rate = slab ? 1.7 + 0.57 * hash(47, row) : 2.57 + 0.78 * hash(row, 37);
        const raw =
          (x + 0.015 * (clod - 0.5) + 0.009 * (grit - 0.5)) * rate +
          (slab ? 0.47 * (row & 1) : hash(row, -47));
        const cut = Math.round(raw),
          along = frac(t) - 0.5;
        const s =
          raw -
          (0.35 * (hash(cut + 381, row) - 0.5) + 0.084 * along * (hash(row + 541, cut) - 0.5)) *
            (1 - 2 * Math.abs(raw - cut));
        const col = Math.floor(s),
          seed = hash(col, row),
          age = hash(row + 74, col + 331);
        const across = frac(s) - 0.5;
        const dx = (0.5 - Math.abs(across)) / rate,
          dz = (0.5 - Math.abs(along)) / course;
        const r = 0.021 + 0.031 * age;
        const rx = Math.max(r - dx, 0),
          rz = Math.max(r - dz, 0);
        const chip = smooth((0.45 - chipNoise) * 3.5) * (0.005 + 0.019 * age);
        const edgeDistance =
          Math.min(dx, dz, r - Math.sqrt(rx * rx + rz * rz)) -
          chip -
          0.004 * (0.5 + age) -
          0.006 * sand;
        const topFace = smooth((edgeDistance + 0.002) / (slab ? 0.027 : 0.023));
        const seam = 1 - smooth((edgeDistance + 0.003) * 69);
        const bevel = 4 * topFace * (1 - topFace);
        const crown = 1 - 1.6 * (across * across + along * along);
        const flake = smooth((0.36 - grit) * 5) * smooth((0.64 - clod) * 4);
        // Hairline fractures in a minority of the oldest blocks.
        const fault =
          across +
          along * (seed - 0.5) * 1.6 +
          0.135 * (clod - 0.5) +
          0.064 * (chipNoise - 0.5) +
          (seed - 0.5) * 0.52;
        const split =
          age > 0.84
            ? topFace * smooth((0.034 - Math.abs(fault)) * 53) * smooth((0.33 - along) * 3)
            : 0;
        const weight = verge(clamp(street), topFace, 0.68 * clod + 0.32 * grit);
        const fringe = 4 * weight * (1 - weight);
        const moss = (seam + 0.24 * bevel) * smooth((clod + 0.21 * broad - 0.58) * 4.1);
        // A continuous low-frequency catchment under the uneven paving.
        // The same worn lip and fissures drive colour, normal and water.
        const bed =
          (topFace - 1) * (0.011 + 0.005 * age) +
          topFace *
            (0.007 * (seed - 0.5) +
              0.0041 * crown +
              0.004 * along * (age - 0.5) -
              0.0022 * flake -
              0.004 * split) +
          0.0029 * (clod - 0.5) +
          0.0017 * (grit - 0.5) +
          0.0009 * sand;
        const j0 = cornerIndex + SIDE + 1;
        const hold = clamp(
          (1 - v) * ((1 - u) * retention[cornerIndex] + u * retention[cornerIndex + 1]) +
            v * ((1 - u) * retention[j0] + u * retention[j0 + 1])
        );
        const basin =
          0.57 * broad + 0.29 * noise(x * 1.54, z * 1.54) + 0.14 * noise(x * 3.6 - 11, z * 3.6 + 9);
        const wet = smooth((basin - 0.31) * 3.75);
        const film = waterCover((basin - 0.565) * 0.091, bed, hold * wet * smooth(weight));
        const red = sample(atlas.rgba, source, stride, step, tx, tz),
          green = sample(atlas.rgba, source + 1, stride, step, tx, tz),
          blue = sample(atlas.rgba, source + 2, stride, step, tx, tz);
        const sourceLuma = red * 0.28 + green * 0.6 + blue * 0.12;
        const shade = clamp((sourceLuma + 49) / 129);
        const stone =
          (106 +
            (seed - 0.5) * 43 +
            21 * (clod - 0.5) +
            16 * (grit - 0.5) +
            13 * sand +
            8 * crown +
            10 * bevel -
            12 * flake) *
          (1 - 0.37 * seam - 0.17 * wet - 0.058 * film - 0.11 * fringe - 0.32 * split) *
          shade;
        // Use one metric relief field on both the exposed ground and its
        // transition into paving. Solid stone keeps its own rain and finish.
        const contact = sample(atlas.orm, source, stride, step, tx, tz);
        const amount = soil && weight < 1 ? soil.cover(x, z, 0.56 * broad + 0.44 * clod) : 0;
        const earth =
          amount > 0
            ? dampEarth(x, z, broad, clod, grit, sand, chipNoise, hold, contact / 255)
            : undefined;
        const fraction = amount * (1 - weight);
        const warmth = (hash(col + 77, row + 24) - 0.5) * 15 + 4 - 4 * wet;
        for (let c = 0; c < 3; c++) {
          const worldTint =
            u > v
              ? tint[c] * (1 - u) + tint[3 + c] * (u - v) + tint[6 + c] * v
              : tint[c] * (1 - v) + tint[9 + c] * (v - u) + tint[6 + c] * u;
          let forest = field.rgba[fieldIndex + c] * Math.sqrt(clamp(worldTint));
          if (earth) forest += amount * (earth.rgb[c] - forest);
          const colour = stone + (c === 0 ? warmth : c === 1 ? 10 * moss : -warmth - 13 * moss);
          const original = c === 0 ? red : c === 1 ? green : blue;
          const roadValue = 0.81 * colour + 0.19 * original;
          rgba[dst + c] = channel(
            (1 - edge) * original + edge * (roadValue * weight + forest * (1 - weight))
          );
        }
        const ao = clamp(
          (0.99 - (1 - 0.42 * film) * (0.35 * seam + 0.17 * split + 0.13 * flake) - 0.12 * fringe) *
            (0.37 + (0.63 * contact) / 255)
        );
        const substrate =
          0.566 +
          0.17 * seam -
          0.253 * wet +
          0.085 * (grit - 0.5) +
          0.098 * (age - 0.5) +
          0.105 * fringe +
          0.062 * flake;
        const rough = clamp(substrate * (1 - film) + film * (0.137 + 0.046 * (chipNoise - 0.5)));
        orm[dst] = channel(
          (1 - edge) * contact +
            edge *
              (255 * ao * weight +
                (1 - weight) * field.orm[fieldIndex] +
                (earth ? fraction * (earth.ao - field.orm[fieldIndex]) : 0))
        );
        orm[dst + 1] = channel(
          (1 - edge) * sample(atlas.orm, source + 1, stride, step, tx, tz) +
            edge *
              (255 * rough * weight +
                (1 - weight) * field.orm[fieldIndex + 1] +
                (earth ? fraction * (earth.rough - field.orm[fieldIndex + 1]) : 0))
        );
        rgba[dst + 3] = orm[dst + 3] = 255;
        // Attenuate the derivative, not the input height: otherwise
        // differentiating the water mask produces a raised shoreline.
        level[pos] = earth ? bed * weight + earth.height * (1 - weight) : bed;
        mix[pos] =
          edge * (weight * (1 - 0.982 * film) + (earth ? fraction * (1 - 0.94 * earth.pool) : 0));
        for (let c = 0; c < 2; c++)
          normal[dst + c] = channel(
            (1 - edge) * sample(atlas.normal, source + c, stride, step, tx, tz) +
              edge *
                ((weight + fraction) * 127.5 +
                  (1 - weight - fraction) * field.normal[fieldIndex + c])
          );
      }
    for (let j = 0; j < pitch; j++)
      for (let k = 0; k < pitch; k++) {
        const pos = j * pitch + k,
          dst = ((top + j) * width + left + k) * 4;
        const dx = level[k ? pos - 1 : pos] - level[k + 1 < pitch ? pos + 1 : pos],
          dz = level[j + 1 < pitch ? pos + pitch : pos] - level[j ? pos - pitch : pos];
        const gain = 0.5 * n * mix[pos];
        slope(
          normal,
          dst,
          dx * gain + (normal[dst] - 127.5) / 127.5,
          dz * gain + (normal[dst + 1] - 127.5) / 127.5
        );
      }
  }
  return {
    land: select(src, rest),
    mesh,
    maps: { width, height, rgba, normal, orm },
    density: basePitch - 2 * pad,
    focused: high,
  };
}
