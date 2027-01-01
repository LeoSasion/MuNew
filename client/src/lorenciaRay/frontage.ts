import { refit } from './carpentry';
import type { Renderer } from 'raysynapse';
import {
  wall,
  shifted,
  framing,
  canopy,
  casement,
  escutcheon,
  sconce,
  type Wall,
  type SurfaceDraw,
  type WallMarker,
  matchWalls,
} from '../worldRay/facade';
import { ivy } from '../worldRay/creeper';
import { leadedGlass } from '../worldRay/glass';
import { Joinery, type Point } from '../worldRay/joinery';
import { mount } from '../worldRay/finishes';
import type { Shot } from './capture';

// The inn's brass stag. Separate tines catch the grazing light on the sign.
function hart(b: Joinery, face: Wall) {
  const pin = (x: number, y: number) => face(x, y, 0.127);
  for (const s of [-1, 1]) {
    const rod = (x: number, y: number, u: number, v: number, r: number) => {
      b.tube('gold', pin(s * x, y), pin(s * u, v), r, r * 0.72, 6, false);
    };
    rod(0.05, -0.54, 0.205, -0.48, 0.026);
    rod(0.205, -0.48, 0.289, -0.344, 0.022);
    rod(0.16, -0.5, 0.14, -0.36, 0.018);
    rod(0.249, -0.412, 0.335, -0.404, 0.016);
    rod(0.13, -0.459, 0.084, -0.395, 0.013);
    b.tri('gold', pin(0.035 * s, -0.615), pin(0.086 * s, -0.529), pin(0.235 * s, -0.558));
    b.tri('gold', pin(0.098 * s, -0.524), pin(0, -0.51), pin(0, -0.895));
    b.tri('gold', pin(0.098 * s, -0.524), pin(0, -0.895), pin(0.039 * s, -0.862));
    b.tube(
      'ink',
      face(0.049 * s, -0.61, 0.127),
      face(0.049 * s, -0.61, 0.143),
      0.012,
      0.009,
      6,
      false
    );
  }
}

// Coordinates were measured at the outer faces, not at the centre of
// each house. A cropped capture may contain only a subset of these.
const sources: WallMarker[] = [
  { name: 'tile_wood01', x: 129.36, z: -131, radius: 0.25 },
  { name: 'tile_ston04', x: 140.98, z: -145.19, radius: 0.25 },
  { name: 'tile_ston04', x: 150.29, z: -145.16, radius: 0.25 },
  { name: 'c_wall04', x: 143.45, z: -110.38, radius: 0.25 },
  { name: 'tile_ston04', x: 120.25, z: -144.29, radius: 0.25 },
  { name: 'tile_wood01', x: 81.4, z: -155.03, radius: 0.25 },
];
export function frontages(draws: readonly SurfaceDraw[]) {
  const b = new Joinery(),
    lamps: Point[] = [],
    spill: Point[] = [];
  const present = matchWalls(draws, sources, 2, 4.6);
  if (present[0]) {
    const p = wall(129.36, -129, 1, 0);
    // Two passages, centred at z = -124 and -132. Keep a two metre
    // opening below the existing lintel for the entire depth of both.
    framing(b, p, {
      base: 1.65,
      sill: 2.39,
      top: 4.302,
      posts: [-8.26, -6.1, -3.9, -2, 0, 1.9, 4.1, 6.02, 8.27],
      passages: [1, 5],
      braces: [0, 7],
    });
    for (const [u, q] of [
      [-3, 1],
      [1, 2],
    ]) {
      casement(b, shifted(p, u), 2.96, 0.902, 0.808, q);
      spill.push(p(u, 3.21, 0.264));
    }
    hart(b, escutcheon(b, shifted(p, -1), 3.986));
    lamps.push(sconce(b, shifted(p, -3.77), 3.31), sconce(b, shifted(p, -6.46), 3.31));
    for (const u of [-7.81, -2.29, 5.97, 7.8]) ivy(b, shifted(p, u), 4.08, 5);
    // The pub has windows under both gables. Keep them clear of the
    // doorway and of the stables attached to the opposite side.
    for (const s of [-1, 1]) {
      const end = wall(125.12, -129 + s * 8.36, 0, s);
      framing(b, end, {
        base: 1.65,
        sill: 2.38,
        top: 4.31,
        posts: [-4.16, -2.12, 0, 2.12, 4.16],
        passages: [],
        braces: [0, 3],
      });
      casement(b, shifted(end, s * 0.884), 2.964, 0.91, 0.809, s + 1);
      ivy(b, shifted(end, s * 3.55), 4.09, 6);
    }
  }
  for (const i of [1, 2]) {
    if (!present[i]) continue;
    const p = wall(i === 1 ? 141.69 : 151.01, i === 1 ? -145.19 : -145.16, 0, 1);
    framing(b, p, {
      base: 1.65,
      sill: 2.26,
      top: 4.08,
      posts: [-1.43, -0.825, 0.825, 2.94, 4.04],
      passages: [1],
      braces: [3],
    });
    casement(b, shifted(p, 1.95, 0.132), 2.87, 0.944, 0.891, i - 1, false);
    // The ladder on the first shop climbs past its window.
    canopy(
      b,
      shifted(p, i === 1 ? 0 : 1.95),
      4.21,
      i === 1 ? 2.14 : 2.09,
      i === 1 ? 1.12 : 0.884,
      i === 1 ? 'wine' : 'leather',
      7
    );
    lamps.push(sconce(b, shifted(p, 1.136), 3.23));
    spill.push(p(1.95, 3.13, 0.392));
    ivy(b, shifted(p, 3.72), 3.94, i + 4);
  }
  if (present[3]) {
    const p = wall(143.45, -109.67, 1, 0);
    framing(b, p, {
      base: 1.65,
      sill: 2.32,
      top: 4.521,
      posts: [-2.076, -0.85, 0.85, 2.74],
      passages: [1],
      braces: [0],
    });
    casement(b, shifted(p, 1.75, 0.115), 2.86, 0.94, 0.896, 2);
    lamps.push(sconce(b, shifted(p, -1.194), 3.296));
    ivy(b, shifted(p, 2.562), 4.275, 6);
    const side = wall(141.51, -112.49, 0, -1);
    framing(b, side, {
      base: 2.8,
      sill: 3.214,
      top: 4.52,
      posts: [-1.84, 0, 1.84],
      passages: [0, 1],
      braces: [],
    });
    casement(b, shifted(side, -0.971), 3.412, 0.785, 0.766, 3, false);
    casement(b, shifted(side, 0.971), 3.412, 0.785, 0.766, 0, false);
    spill.push(side(0.971, 3.59, 0.346));
    ivy(b, shifted(side, 1.66), 4.28, 6);
  }
  if (present[4]) {
    const p = wall(118.75, -144.29, 0, 1);
    framing(b, p, {
      base: 1.65,
      sill: 2.171,
      top: 3.84,
      posts: [-2.31, -0.932, 0.485, 2.38],
      passages: [],
      braces: [0],
    });
    casement(b, shifted(p, 1.19), 2.76, 0.68, 0.731, 3);
    lamps.push(sconce(b, shifted(p, -0.49), 3.054));
    ivy(b, shifted(p, -1.094), 3.604, 5);
  }
  if (present[5]) {
    const p = wall(81.4, -153, 1, 0);
    framing(b, p, {
      base: 1.68,
      sill: 2.416,
      top: 4.32,
      posts: [-4.321, -2.12, 0, 2.12, 4.32],
      passages: [],
      braces: [0, 3],
    });
    for (const s of [-1, 1]) casement(b, shifted(p, s * 1.05), 3.01, 0.934, 0.793, 1 + s);
    lamps.push(sconce(b, shifted(p, 0.01), 3.13));
    ivy(b, shifted(p, 3.794), 4.09, 6);
  }
  return { b, lamps, spill, present };
}

export async function dressFrontages(r: Renderer, shot: Shot) {
  const { b, lamps, spill } = frontages(shot.draws);
  const retired = refit(b, shot.draws);
  if (!b.batches.size) return retired;
  await mount(r, b, new Joinery(), 'Lorencia facade', {
    amber: {
      texture: leadedGlass(),
      material: { base: [1, 0.825, 0.57, 1], emissive: [0.49, 0.197, 0.057], unlit: true },
    },
    flame: { material: { emissive: [6.1, 2.65, 0.869] } },
    gold: { material: { roughness: 0.39, metallic: 0.566, emissive: [0.109, 0.054, 0.012] } },
    green: { material: { base: [0.056, 0.111, 0.047, 1], metallic: 0, roughness: 0.488 } },
    leather: { material: { base: [0.147, 0.126, 0.045, 1], roughness: 0.759 } },
    wine: { material: { base: [0.218, 0.024, 0.011, 1] } },
  });
  for (const position of lamps)
    r.addLight({ position, range: 4.86, radius: 0.215, intensity: [5.1, 2.42, 0.807] });
  for (const position of spill)
    r.addLight({ position, range: 2.54, radius: 0.392, intensity: [1.16, 0.474, 0.117] });
  return retired;
}
