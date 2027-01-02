import { type Point, Joinery } from './joinery';
import { pin } from './fittings';
import { hash } from './material';
import type { Wall } from './facade';

// Narrow planted borders. Stems share the same signed frame as the curb.
// Grow each patch from the soil, not from the top of its retaining wall.
export function wildflowers(b: Joinery, p: Wall, seed: number, size: number, count: number) {
  const noise = (i: number, k: number) => hash(seed + 17 * i, 97 + k);
  const tau = 2 * Math.PI;
  for (let j = 0; j < 10; j++) {
    const a = j * 2.4 + noise(j, 1);
    const w = (0.016 + 0.028 * noise(j, 2)) * size;
    const h = (0.23 + 0.33 * noise(j, 3)) * size;
    const spread = (0.16 + 0.12 * noise(j, 4)) * size;
    const leaf = (t: number, v: number): Point => {
      const bend = t * t * spread;
      const u = bend + 0.028 * t;
      return p(
        Math.cos(a) * u - v * w * Math.sin(a),
        t * h + 0.056 * Math.sin(Math.PI * t) - bend * 0.65 - Math.abs(v) * 0.014,
        Math.sin(a) * u + v * w * Math.cos(a)
      );
    };
    const m = j % 4 ? 'leaf' : 'sage';
    for (const s of [-1, 1]) {
      // Point both halves upward before applying the common underside.
      const mid = leaf(0.46, 0),
        edge = leaf(0.46, s);
      const high = leaf(0.78, 0),
        rim = leaf(0.78, s * 0.68);
      b.tri(m, leaf(0, 0), s < 0 ? mid : edge, s < 0 ? edge : mid);
      if (s < 0) b.quad(m, mid, high, rim, edge);
      else b.quad(m, edge, rim, high, mid);
      b.tri(m, s < 0 ? high : rim, leaf(1, 0), s < 0 ? rim : high);
    }
  }
  for (let j = 0; j < count; j++) {
    const a = noise(j, 5) * tau;
    const h = (0.34 + 0.224 * noise(j, 6)) * size;
    const u = 0.155 * Math.cos(a) * size,
      v = 0.152 * Math.sin(a) * size;
    const mid = p(u * 0.24, h * 0.53, v * 0.24),
      top = p(u, h, v);
    pin(b, 'green', p(0, 0, 0), mid, 0.006, 4);
    pin(b, 'green', mid, top, 0.004, 4);
    const petal = (t: number, r: number, y: number) =>
      p(u + Math.cos(t) * r * size, h + y, v + Math.sin(t) * r * size);
    const m = noise(j, 12) < 0.41 ? 'linen' : 'ochre';
    for (let i = 0; i < 6; i++) {
      const t = a + (i * tau) / 6;
      const l = petal(t - 0.49, 0.032, 0.017),
        r = petal(t + 0.49, 0.032, 0.017);
      b.tri(m, top, l, r);
      b.tri(m, l, petal(t, 0.048, 0.019 + noise(i, j) * 0.013), r);
    }
    b.lathe(
      'ochre',
      top,
      [
        [0.003, 0.014],
        [0.021, 0.01],
        [0.023, 0.005],
      ],
      5
    );
  }
}
