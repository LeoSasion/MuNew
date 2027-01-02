import type { FireOptions, Renderer, Vector3Tuple as V3 } from 'raysynapse';

// These coordinates are tied to the Lorencia gate piers, parapet and the
// timber to the right of the tavern door. All values use RaySynapse axes.
export const hearths = [
  { at: [131.5, 3.06, -148.71], size: 1, mount: 'gate' },
  { at: [136.5, 3.06, -148.71], size: 1, mount: 'gate' },
  { at: [131.39, 2.87, -153.56], size: 1.18, mount: 'bridge' },
  { at: [129.78, 3.24, -133.28], size: 0.69, mount: 'inn' },
] as const;

export function flame(index: number): FireOptions {
  const {
    at: [x, y, z],
    size: s,
    mount,
  } = hearths[index];
  const h = (dx: number, dy: number, dz: number): V3 => [x + dx * s, y + dy * s, z + dz * s];
  return {
    lower: h(-0.39, -0.1, -0.39),
    upper: h(0.39, 1.46, 0.39),
    seed: 31 + index * 17,
    steady: true,
    rate: 60,
    scale: s,
    wind: mount === 'inn' ? [0.06, 0, -0.025] : [0.29, 0, -0.09],
    turbulence: 1.34,
    roll: 1.15,
    cooling: 1.03,
    fade: 1.18,
    sources: [
      {
        a: h(-0.079, 0, 0),
        b: h(0.079, 0.008, 0),
        radius: 0.092 * s,
        strength: 1.48,
        velocity: [0, 1.36 * s, 0],
        soot: 0.12,
        breakup: 0.85,
      },
    ],
    flame: {
      brightness: 2.35,
      body: [1, 0.175, 0.012],
      core: [1.55, 0.91, 0.25],
      baseStrength: 0.08,
    },
    smoke: { density: 0.49, albedo: [0.34, 0.38, 0.44], firelight: 3.8 },
    sparks: { count: 36, life: 0.88, size: 0.005 * s, brightness: 4.4, ash: 0.15 },
  };
}

// Sweep a row of radii around a segment, with a hard edge at each change
// of slope. The metal cups, bars and brackets share one draw per finish.
type Batch = { positions: number[]; normals: number[]; indices: number[] };
const batch = (): Batch => ({ positions: [], normals: [], indices: [] });
function rod(mesh: Batch, a: V3, b: V3, r0: number, r1 = r0, n = 10) {
  const [x, y, z] = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const length = Math.hypot(x, y, z);
  const l = x / length,
    k = y / length,
    h = z / length;
  const t = Math.hypot(l, h);
  const u = t > 1e-6 ? [h / t, 0, -l / t] : [1, 0, 0];
  const v = [k * u[2], h * u[0] - l * u[2], -k * u[0]];
  const first = mesh.positions.length / 3;
  const slope = (r0 - r1) / length,
    scale = 1 / Math.hypot(slope, 1);
  for (let i = 0; i < n; i++) {
    const theta = (i * 2 * Math.PI) / n;
    const normal = u.map((p, c) => p * Math.cos(theta) + v[c] * Math.sin(theta));
    for (const [anchor, rad] of [
      [a, r0],
      [b, r1],
    ] as const) {
      for (let j = 0; j < 3; j++) {
        mesh.positions.push(anchor[j] + normal[j] * rad);
        mesh.normals.push((normal[j] + slope * [l, k, h][j]) * scale);
      }
    }
    const p = first + 2 * i,
      q = first + 2 * ((i + 1) % n);
    mesh.indices.push(p, q, p + 1, q, q + 1, p + 1);
  }
}

// Independent of the random state of the game. The fixture origins are also
// the fuel centres, so neither the fire nor the hot coals float off the ledge.
export function fittings() {
  const iron = batch(),
    brass = batch(),
    coals = batch();
  for (const {
    at: [x, y, z],
    size: s,
    mount,
  } of hearths) {
    const w = (i: number, j: number, k: number): V3 => [x + i * s, y + j * s, z + k * s];
    const flute = (m: Batch, lo: number, hi: number, r0: number, r1 = r0) =>
      rod(m, w(0, lo, 0), w(0, hi, 0), r0 * s, r1 * s, 18);
    const band = (y: number, r: number, thickness: number) => flute(brass, y, y + thickness, r);
    flute(iron, -0.28, -0.16, 0.038, 0.084);
    flute(iron, -0.16, -0.013, 0.084, 0.204);
    band(-0.042, 0.204, 0.037);
    flute(iron, -0.006, 0.025, 0.205, 0.185);
    flute(coals, -0.007, 0.025, 0.19, 0.008);
    for (let i = 0; i < 8; i++) {
      const t = (i * Math.PI) / 4,
        dx = Math.cos(t),
        dz = Math.sin(t);
      rod(iron, w(dx * 0.065, -0.19, dz * 0.065), w(dx * 0.212, 0.044, dz * 0.212), s * 0.014);
      rod(
        brass,
        w(dx * 0.212, 0.044, dz * 0.212),
        w(dx * 0.216, 0.109, dz * 0.216),
        0.023 * s,
        0.001 * s
      );
    }
    if (mount === 'bridge') {
      flute(iron, -0.193, -0.144, 0.16, 0.08);
      band(-0.206, 0.16, 0.025);
    } else {
      const post = mount === 'inn' ? w(-0.63, -0.23, 0) : w(0, -0.23, -0.5);
      rod(iron, post, w(0, -0.23, 0), 0.041 * s);
      rod(iron, [post[0], post[1] - 0.33 * s, post[2]], w(0, -0.239, 0), 0.021 * s);
      flute(iron, -0.362, -0.284, 0.001, 0.073);
      band(-0.29, 0.074, 0.036);
    }
    if (mount === 'inn') {
      for (let i = 0; i < 6; i++) {
        const t = (i * Math.PI) / 3,
          dx = Math.cos(t),
          dz = Math.sin(t);
        rod(iron, w(dx * 0.202, 0.018, dz * 0.202), w(dx * 0.265, 0.84, dz * 0.265), 0.012 * s);
      }
      band(0.806, 0.265, 0.035);
      flute(iron, 0.836, 1.04, 0.311, 0.062);
      band(1.04, 0.065, 0.048);
      flute(iron, 1.083, 1.18, 0.063, 0.002);
    }
  }
  return { iron, brass, coals };
}

// Supply explicit vertex attributes. On alpha.14, relying on the default
// colour for untextured, newly appended meshes can saturate the HDR buffer.
function metalwork(g: Batch) {
  const uvs = Float32Array.from(g.positions.filter((_, i) => i % 3 !== 2));
  return { ...g, uvs, colours: new Float32Array((g.positions.length / 3) * 4).fill(1) };
}
export function mountFixtures(r: Renderer) {
  const { iron, brass, coals } = fittings();
  return [
    r.createMesh({
      name: 'Wrought iron',
      ...metalwork(iron),
      material: {
        base: [0.047, 0.036, 0.031, 1],
        metallic: 0.84,
        roughness: 0.43,
        doubleSided: true,
      },
    }),
    r.createMesh({
      name: 'Brasier rims',
      ...metalwork(brass),
      material: { base: [0.39, 0.19, 0.062, 1], metallic: 0.87, roughness: 0.3, doubleSided: true },
    }),
    r.createMesh({
      name: 'Embers',
      ...metalwork(coals),
      material: { base: [0.18, 0.022, 0.004, 1], emissive: [4.5, 0.41, 0.025], doubleSided: true },
    }),
  ].map((m) => {
    r.spawn(m);
    return m;
  });
}

// World1 contains four recognisable outdoor fire pits, plus other objects
// marked as fires (e.g. distant decoration). Require the logs as well as
// the emitter, so incomplete captures never get fire hovering over bare soil.
export function campfires(shot: import('./capture').Shot) {
  const result: FireOptions[] = [];
  const logs = shot.draws.filter((d) => d.name === 'fire_01' && !d.surface?.character);
  for (const {
    position: [x, y, z],
    kind,
  } of shot.beacons ?? []) {
    if (kind !== 'fire' || result.length >= 4) continue;
    let top = -Infinity;
    for (const { positions: p } of logs) {
      for (let i = 0; i < p.length; i += 3) {
        if (
          Math.abs(x - p[i]) < 0.58 &&
          Math.abs(z - p[i + 2]) < 0.58 &&
          Math.abs(p[i + 1] - y) < 0.72
        )
          top = Math.max(top, p[i + 1]);
      }
    }
    if (!Number.isFinite(top)) continue;
    const h = top - 0.104;
    const fire = flame(0);
    result.push({
      ...fire,
      lower: [x - 0.52, h - 0.2, z - 0.52],
      upper: [x + 0.52, h + 1.64, z + 0.52],
      seed: 133 + result.length * 17,
      scale: 1.1,
      wind: [0.17, 0, -0.1],
      sources: [-1, 1].map((sign) => ({
        ...fire.sources![0],
        a: [x - 0.11, h, z + 0.084 * sign] as V3,
        b: [x + 0.11, h + 0.02, z + 0.084 * sign] as V3,
        radius: 0.12,
      })),
    });
  }
  return result;
}
