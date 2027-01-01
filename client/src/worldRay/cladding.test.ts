import { expect, it } from 'vitest';
import { cladding, type CladdingDetail } from './cladding';

function bake(detail?: CladdingDetail) {
  const pixels = new Uint8Array(64 * 64 * 4).fill(142);
  for (let i = 3; i < pixels.length; i += 4) pixels[i] = 255;
  return cladding({ width: 64, height: 64, pixels }, { kind: 'stone', detail })!;
}

it('cuts staggered courses into the panel and leaves the decorated borders alone', () => {
  const original = bake();
  const wall = bake({ type: 'ashlar', top: 0.125, bottom: 0.875, rows: 4, columns: 3 });
  for (const key of ['rgba', 'normal', 'orm'] as const) {
    const border = 4 * wall.width * 30;
    expect(wall[key].subarray(0, border).every((v, i) => v === original[key][i])).toBe(true);
    const tail = original[key].subarray(-border);
    expect(wall[key].subarray(-border).every((v, i) => v === tail[i])).toBe(true);
  }
  const joints = (row: number) => {
    const xs = [];
    for (let x = 0; x < wall.width; x++) {
      const j = 4 * (row * wall.width + x);
      if (wall.orm[j] < 160) xs.push(x);
    }
    return xs;
  };
  const first = joints(56),
    second = joints(104);
  expect(first.length).toBeGreaterThan(1);
  expect(second.length).toBeGreaterThan(1);
  expect(second.some((x) => first.includes(x))).toBe(false);
});

it('follows the plank axis and leaves adjacent atlas ornaments uncut', () => {
  const original = bake();
  for (const axis of ['u', 'v'] as const) {
    const timber = bake({ type: 'fibres', axis, end: 0.5 });
    const j = 4 * (axis === 'u' ? 200 * 256 + 40 : 40 * 256 + 200);
    expect(timber.orm.slice(j, j + 4)).toEqual(original.orm.slice(j, j + 4));
    expect(timber.rgba[4 * 20]).toBeLessThan(original.rgba[4 * 20]);
  }
});

it('shades the receiving course below a painted shingle lip', () => {
  const { orm, width } = bake({ type: 'shingles', laps: [0.25, 0.62] });
  for (const row of [64, 159]) {
    expect(orm[4 * width * (row + 2)]).toBeLessThan(orm[4 * width * (row - 4)]);
  }
});
