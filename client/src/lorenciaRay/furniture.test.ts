import { it, expect } from 'vitest';
import { furniture } from './furniture';
import { counter } from './counter';
import { Joinery } from './joinery';

it('fits the backs to the original S6 stiles, including turned chairs', () => {
  const b = new Joinery();
  furniture(b);
  const leather = b.batches.get('leather')!.positions;
  // Independent measurements from the upper corners of the bookshelf batch,
  // with one straight back, one side-on and one rotated through 210 degrees.
  for (const [cx, cz, angle] of [
    [127.502, -129.747, 0],
    [125.253, -127.502, 90],
    [127.621, -126.285, 210],
  ]) {
    const a = (angle * Math.PI) / 180;
    const side: number[] = [],
      depth: number[] = [];
    for (let i = 0; i < leather.length; i += 3) {
      const x = leather[i] - cx,
        z = leather[i + 2] - cz;
      if (Math.hypot(x, z) > 0.22) continue;
      side.push(x * Math.cos(a) - z * Math.sin(a));
      depth.push(z * Math.cos(a) + x * Math.sin(a));
    }
    expect(Math.min(...side)).toBeCloseTo(-0.137, 2);
    expect(Math.max(...side)).toBeCloseTo(0.137, 2);
    expect(Math.min(...depth)).toBeCloseTo(-0.036, 2);
    expect(Math.max(...depth)).toBeCloseTo(0.036, 2);
  }
});

it('keeps the work surface clear and the cushions between 69 and 72 cm above the floor', () => {
  const b = new Joinery();
  furniture(b);
  for (const g of b.batches.values()) {
    const p = g.positions;
    for (let i = 0; i < p.length; i += 3) {
      // No dining chair is on the northern half of the round table.
      if (p[i + 2] > -122.34 && p[i + 2] < -121.3 && Math.abs(p[i] - 124.89) < 1.03) {
        expect(p[i + 1]).toBeLessThan(2.39);
      }
    }
  }
  const stools = new Joinery();
  counter(stools);
  const p = stools.batches.get('leather')!.positions;
  for (const x of [122.49, 124.5, 126.548]) {
    let top = -Infinity;
    for (let i = 0; i < p.length; i += 3)
      if (Math.abs(p[i] - x) < 0.24) top = Math.max(top, p[i + 1]);
    expect(top - 1.65).toBeGreaterThanOrEqual(0.69);
    expect(top - 1.65).toBeLessThanOrEqual(0.72);
  }
});
