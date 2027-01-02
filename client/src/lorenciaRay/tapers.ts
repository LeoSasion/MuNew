import type { Joinery, Point } from './joinery';
import { stands } from './lantern';
import { taperScale } from './proportion';

// The four corners of the S6 wax reach 42.2 mm from their flame axis.
// Turn a round shell just outside them, with a sunken pool around the wick.
function beeswax(b: Joinery, tip: Point, height: number, seed: number) {
  const sides = 16;
  const r = 0.045 + 0.0008 * Math.sin(seed * 5);
  const roll = 0.015 + 0.004 * Math.cos(seed);
  const profile: [number, number][] = [
    [-height, r + 0.001],
    [-0.024, r],
    [-0.003, r + 0.002],
    [roll - 0.003, r + 0.001],
    [roll, r - 0.005],
    [0.004, 0.026],
    [0.002, 0.009],
  ];
  b.lathe('wax', tip, profile, sides, false);

  // Round off the melted lip in one continuous ring, including the UV seam.
  const batch = b.batches.get('wax')!;
  const first = batch.positions.length - 3 * (sides + 1) * profile.length;
  for (let j = 2; j <= 4; j++) {
    const weight = j === 2 ? 0.4 : 1;
    for (let i = 0; i <= sides; i++) {
      const a = (2 * Math.PI * i) / sides;
      const k = first + 3 * (j * (sides + 1) + i);
      const wave = a * 2 + seed,
        ripple = a * 5 - seed;
      batch.positions[k + 1] += weight * (0.006 * Math.sin(wave) + 0.003 * Math.sin(ripple));
      const n = batch.normals;
      const slope = (weight * (0.012 * Math.cos(wave) + 0.015 * Math.cos(ripple))) / profile[j][1];
      n[k] += Math.sin(a) * slope * n[k + 1];
      n[k + 2] += Math.cos(a) * slope * n[k + 1];
      const len = Math.hypot(n[k], n[k + 1], n[k + 2]);
      for (let c = 0; c < 3; c++) n[k + c] /= len;
    }
  }

  const [x, y, z] = tip;
  for (let j = 0; j < 3; j++) {
    const angle = seed + 2.17 * j + 0.24 * Math.cos(seed + j);
    const length = 0.027 + 0.044 * (1 + Math.sin(seed * 3 + j * 4));
    const w = 0.007 + 0.002 * Math.cos(angle);
    const start: Point = [x + r * Math.cos(angle), y, z + r * Math.sin(angle)];
    b.lathe(
      'wax',
      start,
      [
        [-length, 0],
        [-length + w, w],
        [-length * 0.57, w * 0.64],
        [-0.009, w * 1.23],
        [0.004, 0],
      ],
      7,
      false
    );
  }
  b.tube('amber', [x, y + 0.001, z], [x, y + 0.003, z], 0.011);
  b.tube('shadow', tip, [x + 0.004 * Math.sin(seed), y + 0.021, z], 0.0022, 0.0016, 6);
}

export function tapers(b: Joinery) {
  for (const [i, [x, y, z, dx, dz]] of stands.entries()) {
    // The counter already has raised feet. The table versions rest directly
    // on the boards, under a shallow turned foot and a beaded stem.
    if (i >= 3) {
      b.lathe(
        'brass',
        [x, y - 0.717 * taperScale, z],
        [
          [0, 0.114],
          [0.009, 0.12],
          [0.017, 0.111],
          [0.023, 0.078],
          [0.033, 0.036],
        ],
        16
      );
    }
    b.lathe(
      'brass',
      [x, y, z],
      [
        [-0.39, 0.016],
        [-0.37, 0.04],
        [-0.354, 0.077],
        [-0.344, 0.074],
        [-0.326, 0.042],
        [-0.305, 0.016],
      ],
      14,
      false
    );
    b.lathe(
      'brass',
      [x, y, z],
      [
        [-0.492, 0.016],
        [-0.482, 0.041],
        [-0.472, 0.039],
        [-0.465, 0.031],
        [-0.424, 0.016],
      ],
      12,
      false
    );
    for (const k of [-1, 0, 1]) {
      const neck = y - 0.287 * taperScale;
      const tip: Point = [x + dx * k, y - (k ? 0.054 * taperScale : 0), z + dz * k];
      const base: Point = [tip[0], neck, tip[2]];
      b.lathe(
        'brass',
        base,
        [
          [0.012, 0.05],
          [0.019, 0.054],
          [0.031, 0.051],
          [0.036, 0.055],
          [0.04, 0.054],
          [0.042, 0.043],
        ],
        14,
        false
      );
      beeswax(b, tip, tip[1] - neck - 0.032, 2.4 * (i * 3 + k + 1));
    }
  }
}
