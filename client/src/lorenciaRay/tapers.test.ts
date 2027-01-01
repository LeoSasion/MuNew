import { expect, it } from 'vitest';
import { Joinery } from './joinery';
import { stands, candleFire } from './lantern';
import { tapers } from './tapers';

it('keeps all fifteen wicks above the wax pools and inside the flame sources', () => {
  const b = new Joinery();
  tapers(b);
  const wicks = b.batches.get('shadow')!.positions;
  const wax = b.batches.get('wax')!.positions;
  const rims = new Set<number>();
  for (const [i] of stands.entries()) {
    for (const source of candleFire(i).sources!) {
      const [x, y, z] = source.a as readonly number[];
      let wick = 0,
        rim = 0;
      for (let j = 0; j < wicks.length; j += 3)
        if (Math.hypot(wicks[j] - x, wicks[j + 2] - z) < source.radius!)
          wick = Math.max(wick, wicks[j + 1] - y);
      for (let j = 0; j < wax.length; j += 3) {
        const r = Math.hypot(wax[j] - x, wax[j + 2] - z);
        if (r < 0.06) {
          rim = Math.max(rim, wax[j + 1] - y);
          if (r < source.radius!) expect(wax[j + 1] - y).toBeLessThan(0.005);
        }
      }
      expect(wick).toBeGreaterThan(0.013);
      expect(wick).toBeLessThan(source.radius! + 0.013);
      expect(rim).toBeGreaterThan(0.009);
      expect(rim).toBeLessThan(0.03);
      rims.add(Math.round(1000 * rim));
    }
  }
  expect(rims.size).toBeGreaterThan(3);
});
