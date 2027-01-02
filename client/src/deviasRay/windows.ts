import type { Vector3Tuple as V3 } from 'raysynapse';
import type { RayStage } from '../worldRay/source';
import type { Shot } from '../lorenciaRay/capture';

type Window = { centre: V3; dx: number; dz: number };

// Each World3 light_02 window consists of three additive ribbons. Fit the
// panes to the six near edges, and derive the outward normal from the far end.
export function findWindows(d: Shot['draws'][number]): Window[] {
  const s = d.surface,
    p = d.positions;
  if (
    !s?.emissive ||
    s.character ||
    d.name !== 'light_02' ||
    s.width !== 64 ||
    s.height !== 2 ||
    p.length % 54 !== 0
  )
    return [];
  const windows: Window[] = [];
  for (let k = 0; k < p.length; k += 54) {
    let x = 0,
      z = 0,
      dx = 0,
      dz = 0;
    let low = Infinity,
      high = -Infinity;
    for (let j = k; j < k + 54; j += 18) {
      x += p[j] + p[j + 3];
      z += p[j + 2] + p[j + 5];
      low = Math.min(low, p[j + 1], p[j + 4]);
      high = Math.max(high, p[j + 1], p[j + 4]);
      dx += p[j + 6] - p[j];
      dz += p[j + 8] - p[j + 2];
    }
    const length = Math.hypot(dx, dz);
    if (!(length > 3 && length < 4.5 && high - low > 0.6 && high - low < 1)) return [];
    windows.push({ centre: [x / 6, (low + high) / 2, z / 6], dx: dx / length, dz: dz / length });
  }
  return windows;
}

export function lightWindows(stage: RayStage, shot: Shot) {
  const positions: number[] = [],
    normals: number[] = [],
    indices: number[] = [];
  const r = stage.renderer;
  for (const [index, draw] of shot.draws.entries()) {
    const windows = findWindows(draw);
    if (!windows.length) continue;
    stage.models[index]?.unload();
    stage.models[index] = undefined;
    for (const {
      centre: [x, y, z],
      dx,
      dz,
    } of windows) {
      r.addLight({
        position: [x + 0.66 * dx, y - 0.24, z + 0.66 * dz],
        intensity: [5.2, 1.86, 0.4],
        radius: 0.42,
        range: 4.65,
      });
      for (const u of [-0.23, 0.23])
        for (const v of [-0.19, 0.19]) {
          const base = positions.length / 3;
          for (const [i, j] of [
            [-1, -1],
            [1, -1],
            [1, 1],
            [-1, 1],
          ]) {
            const side = u + i * 0.195;
            positions.push(
              x + 0.035 * dx + side * dz,
              y + v + j * 0.16,
              z + 0.035 * dz - side * dx
            );
            normals.push(dx, 0, dz);
          }
          indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
        }
    }
  }
  if (positions.length)
    r.spawn(
      r.createMesh({
        name: 'Devias candlelit panes',
        positions: Float32Array.from(positions),
        normals: Float32Array.from(normals),
        indices: Uint32Array.from(indices),
        material: { doubleSided: true, base: [0.12, 0.04, 0.01, 1], emissive: [0.82, 0.32, 0.062] },
      })
    );
}
