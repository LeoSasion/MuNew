import { expect, it } from 'vitest';
import { overcast } from './overcast';

it('wraps linear RGB without a seam and keeps contrast above the market skyline', () => {
  const { width, height, data } = overcast();
  expect([width, height, data.length]).toEqual([2048, 1024, 2048 * 1024 * 3]);
  let seam = 0;
  for (let y = 0; y < height; y++) {
    for (let k = 0; k < 3; k++) {
      const i = y * width * 3 + k;
      seam = Math.max(seam, Math.abs(data[i] - data[i + 3 * (width - 1)]));
    }
  }
  expect(seam).toBeLessThan(1e-6);
  expect(data.every((c) => c >= 0 && c < 0.6)).toBe(true);

  // Looking east towards the gate, about 3 to 14 degrees above the horizon.
  let low = 1,
    high = 0;
  for (let y = 430; y < 495; y++) {
    for (let x = 1230; x < 1570; x++) {
      const i = (y * width + x) * 3;
      const luma = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
      low = Math.min(low, luma);
      high = Math.max(high, luma);
    }
  }
  expect(low).toBeLessThan(0.035);
  expect(high).toBeGreaterThan(0.11);
});
