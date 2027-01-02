import { Joinery } from './joinery';
import { shifted, type Wall } from './facade';
import { hash } from './material';

// Each stem grows down from a sheltered joint. Fold each leaf along the
// midrib instead of orienting a cutout towards the active camera.
export function trailingVine(b: Joinery, p: Wall, top: number, length: number, seed: number) {
  const steps = Math.ceil(length / 0.068);
  let x = 0,
    previous = p(x, top, 0.012);
  for (let i = 1; i <= steps; i++) {
    const t = i / steps,
      y = top - t * length;
    x += 0.067 * (hash(i, seed) - 0.5);
    const z = 0.018 + 0.029 * t + 0.019 * Math.sin(t * 6);
    const at = p(x, y, z);
    b.tube('leather', previous, at, 0.009 - 0.005 * t, 0.008 - 0.005 * t, 4, false);
    previous = at;
    const side = i % 2 ? 1 : -1;
    const size = (0.079 + 0.066 * hash(i, seed + 1)) * (1 - 0.58 * t * t);
    const angle = 0.11 + hash(i, seed + 2) * 1.04;
    const s = Math.sin(angle),
      c = Math.cos(angle);
    const pt = (a: number, w: number, h: number) =>
      p(x + side * size * (a * c + w * s), y + size * (w * c - a * s), z + size * h);
    const root = pt(0.12, 0, 0.19),
      mid = pt(0.49, 0, 0.53),
      tip = pt(1.16, 0, 0.47);
    b.tube('leather', at, root, 0.003, 0.002, 3, false);
    const m = hash(seed + 6, i) > 0.68 ? 'dryLeaf' : 'leaf';
    for (const sign of [-1, 1]) {
      const lobe = pt(0.21, 0.39 * sign, 0.24),
        edge = pt(0.53, 0.29 * sign, 0.33);
      // Both mirrored lobes must present their front to the street.
      const face = (a: typeof root, b1: typeof root, c: typeof root) =>
        side === sign ? b.tri(m, a, b1, c) : b.tri(m, a, c, b1);
      face(root, mid, lobe);
      face(lobe, mid, edge);
      face(edge, mid, tip);
    }
  }
}

export function ivy(b: Joinery, p: Wall, top: number, n: number) {
  for (let i = 0; i < n; i++)
    trailingVine(
      b,
      shifted(p, 0.075 * (i - (n - 1) / 2), 0.14),
      top,
      0.32 + 0.73 * (0.5 + 0.5 * Math.sin(i * 4.312 + 1)),
      i * 31 + 18
    );
}
