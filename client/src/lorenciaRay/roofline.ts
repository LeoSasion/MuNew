import type { Joinery } from '../worldRay/joinery';
import { pitch, ridge, type RoofFrame, type SlateRoof } from '../worldRay/roof';

// The eight columns and ten courses match castleTile's slate relief.
// These meshes are part of the same section as the original gable so
// the camera can cut away the entire silhouette in one frame.
export function rooflines(
  b: Joinery,
  p: RoofFrame,
  run: number,
  long: number,
  base: number,
  rise: number,
  dormer = false
) {
  const spec: SlateRoof = {
    run,
    rise,
    base,
    length: long * 2,
    width: dormer ? 0.267 : 0.347,
    exposure: dormer ? 0.212 : 0.275,
    columns: 8,
    rows: 10,
    slate: 'ink',
    timber: 'ebony',
    seam: 'brass',
  };
  for (const sign of [-1, 1] as const) {
    pitch(b, p, spec, sign);
    // Knees at the eaves support the lower course and cast narrow, broken
    // shadows onto the old timber fascia. The original skirt remains below.
    if (dormer) continue;
    const spans = Math.max(4, Math.round((2 * long) / 0.72));
    for (let i = 0; i <= spans; i++) {
      const z = ((2 * i) / spans - 1) * (long - 0.096);
      const toe = run + 0.155;
      b.beam(
        'ebony',
        p(sign * (run - 0.22), base + 0.008, z),
        p(sign * toe, base - 0.174, z),
        0.096,
        0.078
      );
      if (i % 3 === 0)
        b.beam(
          'brass',
          p(sign * (toe - 0.035), base - 0.155, z),
          p(sign * (toe - 0.013), base - 0.166, z),
          0.107,
          0.085
        );
    }
  }
  ridge(b, p, spec, dormer ? 0.51 : 1);
}
