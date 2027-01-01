import { it, expect } from 'vitest';
import { ivyAtlas } from './ivyAtlas';

it('keeps hanging ivy, three-leaf runners and grass distinct and within their charts', () => {
  const { width, height, rgba, orm, normal } = ivyAtlas();
  expect([width, height]).toEqual([256, 256]);
  for (const map of [rgba, orm, normal]) expect(map.length).toBe(width * height * 4);
  const signatures = new Set<number>();
  for (let chart = 0; chart < 4; chart++) {
    const start = (chart % 2) * 128 + (chart >> 1) * 128 * width;
    let visible = 0,
      signature = 0,
      base = 0;
    for (let y = 0; y < 128; y++)
      for (let x = 0; x < 128; x++) {
        const k = (start + y * width + x) * 4,
          a = rgba[k + 3];
        if (Math.min(x, y, 127 - x, 127 - y) < 3 && a > 0) throw Error('Ivy crosses its UV gutter');
        if (a > 255 * 0.32) {
          visible++;
          signature = Math.imul(signature ^ (y * 128 + x), 16777619);
          if (y >= 123 && x >= 54 && x < 74) base++;
        }
        if (!rgba[k] || !rgba[k + 1] || !rgba[k + 2]) throw Error('Unpadded ivy colour');
        if (
          !orm[k] ||
          orm[k + 1] < (chart === 2 ? 85 : 95) ||
          orm[k + 1] > 230 ||
          orm[k + 2] ||
          orm[k + 3] !== 255
        )
          throw Error('Invalid ivy surface');
        const len = Math.hypot(normal[k] - 127.5, normal[k + 1] - 127.5, normal[k + 2] - 127.5);
        if (Math.abs(len - 127.5) > 1 || normal[k + 2] < 200 || normal[k + 3] !== 255)
          throw Error('Invalid ivy normal');
      }
    signatures.add(signature);

    const coverage = visible / (128 * 128);
    expect(coverage).toBeGreaterThan([0.42, 0.42, 0.16, 0.07][chart]);
    expect(coverage).toBeLessThan([0.55, 0.55, 0.22, 0.11][chart]);
    if (chart >= 2) {
      for (let y = 33; y <= 123; y++) {
        let green = 0,
          visible = 0;
        for (let x = 3; x < 125; x++) {
          const i = 4 * (start + y * width + x);
          if (rgba[i + 3] < 90) continue;
          visible++;
          if (rgba[i + 1] > rgba[i]) green++;
        }
        if (!visible) throw Error('Disconnected ground cover');
        if (y < 65 && !green) throw Error('Missing green leaf or blade');
      }
    }
    expect(base).toBeGreaterThan(0);
  }
  expect(signatures.size).toBe(4);
  expect(normal.some((channel, i) => i % 4 === 2 && channel < 245)).toBe(true);
});

it('generates repeatable maps and rejects invalid atlas sizes', () => {
  const a = ivyAtlas(64),
    b = ivyAtlas(64);
  for (const k of ['rgba', 'normal', 'orm'] as const)
    expect(a[k].every((v, i) => v === b[k][i])).toBe(true);
  for (const n of [0, 31, 33, 64.25, Infinity]) expect(() => ivyAtlas(n)).toThrow();
});
