import type { Draw, RayStage } from './pipeline';

// Measured floor, working heights and 02 fixture origins, in renderer metres.
// Only the Lorencia inn in Ember uses these corrections. Keep the captured
// Babylon buffers intact so refreshing a moving batch cannot shrink it twice.
export const floor = 1.65,
  lift = 0.116,
  drop = 0.106,
  taperScale = 0.76;
const centre = (lo: number, hi: number) => (hi + lo) / 2;
const inside = (x: number, z: number) => x > 120.93 && x < 129.08 && z > -137.04 && z < -120.93;
const settings = /^(plate|plate2|pot3|apple)$/;

function vessels(p: Float32Array, cup: boolean) {
  // S6 uses separate 36-triangle instances for winecups and bottles.
  // Skip any unrecognised layout or batch crossing a cell boundary.
  const stride = 108 * 3;
  if (p.length % stride) return;
  for (let i = 0; i < p.length; i += stride) {
    let low = Infinity,
      high = -Infinity,
      left = Infinity,
      right = -Infinity,
      near = Infinity,
      far = -Infinity;
    for (let j = i; j < i + stride; j += 3) {
      left = Math.min(left, p[j]);
      right = Math.max(right, p[j]);
      low = Math.min(low, p[j + 1]);
      high = Math.max(high, p[j + 1]);
      near = Math.min(near, p[j + 2]);
      far = Math.max(far, p[j + 2]);
    }
    const x = centre(left, right),
      z = centre(near, far);
    if (
      !inside(x, z) ||
      right - left > 0.26 ||
      far - near > 0.265 ||
      high - low < 0.25 ||
      high - low > 0.63
    )
      continue;
    const shelf = z < -136,
      bar = z < -134;
    if (!shelf && !bar && !(x < 122.5 && z < -129) && !(x > 126.8 && z > -129 && z < -127))
      continue;
    const base = shelf ? (low > 3 ? 3.358 : 2.298) : bar ? 2.704 : (x < 123 ? 2.556 : 2.6) - drop;
    const h = high - low;
    const scale = cup ? 0.607 : h > 0.54 ? 0.55 : h > 0.44 ? 0.638 : 0.68;
    const width = cup ? 0.593 : h > 0.54 ? 0.707 : 0.783;
    for (let j = i; j < i + stride; j += 3) {
      p[j] = x + (p[j] - x) * width;
      p[j + 1] = base + (p[j + 1] - low) * scale;
      p[j + 2] = z + (p[j + 2] - z) * width;
    }
  }
}

export function proportions(d: Draw) {
  const name = d.name;
  if (
    d.surface?.character ||
    !(/^(bottle|winecup|bookshelf|desk_big|candle2?)$/.test(name) || settings.test(name))
  )
    return;
  const p = d.positions.slice();
  if (name === 'bottle' || name === 'winecup') vessels(p, name === 'winecup');
  else
    for (let i = 0; i < p.length; i += 3) {
      const x = p[i],
        y = p[i + 1],
        z = p[i + 2];
      if (!inside(x, z)) continue;
      if (name === 'bookshelf') {
        if (z > -133.76 && z < -133.14 && y > 2.02 && y < 2.21) p[i + 1] = y + lift;
      } else if (name === 'desk_big') {
        if (z > -131.1) p[i + 1] = y - drop * Math.min(1, Math.max(0, (y - floor) / 0.77));
      } else if (name === 'candle' || name === 'candle2') {
        const base = z < -134 ? 2.75 : 2.5;
        p[i + 1] = (z < -134 ? 2.75 : 2.513 - drop) + (y - base) * taperScale;
      } else if (x > 126.8 && x < 128.3 && z > -129 && z < -127) p[i + 1] = y - drop;
    }
  return p;
}

export function resizeProps(stage: RayStage, draws: Draw[]) {
  const corrected = new Set<number>();
  const sync = (i: number) => {
    const d = draws[i],
      positions = proportions(d);
    const model = stage.models[i];
    if (!positions || !model) return d;
    model.reshape(positions, { normals: d.normals, uvs: d.uvs });
    corrected.add(i);
    return { ...d, positions };
  };
  const adjusted = draws.map((_, i) => sync(i));
  return {
    adjusted,
    refresh: (i: number) => {
      if (corrected.has(i)) sync(i);
    },
  };
}
