import { describe, expect, it } from 'vitest';
import { loam } from './loam';

describe('repeatable damp loam', () => {
  const n = 256;
  const { width, height, rgba, normal, orm } = loam(n);

  it('uses only its own seed, and accepts odd texture dimensions', () => {
    const a = loam(37, 19);
    const b = loam(37, -19);
    const c = loam(37, 19);
    for (const key of ['rgba', 'normal', 'orm'] as const) {
      expect(a[key].every((v, i) => v === c[key][i])).toBe(true);
      expect(a[key].some((v, i) => v !== b[key][i])).toBe(true);
    }
    expect(() => loam(0)).toThrow(RangeError);
    expect(() => loam(15.3)).toThrow(RangeError);
  });

  it('encodes an opaque dielectric and unit tangent normals', () => {
    expect([width, height]).toEqual([n, n]);
    for (const map of [rgba, normal, orm]) {
      expect(map).toHaveLength(n * n * 4);
      expect(map.every((b, i) => i % 4 !== 3 || b === 255)).toBe(true);
    }
    let error = 0;
    for (let i = 0; i < rgba.length; i += 4) {
      const len = Math.hypot(normal[i] - 127.5, normal[i + 1] - 127.5, normal[i + 2] - 127.5);
      error = Math.max(error, Math.abs(len - 127.5));
      if (normal[i + 2] < 128 || orm[i + 2]) throw Error('Flipped normal or metallic earth');
    }
    expect(error).toBeLessThan(0.87);
  });

  it('keeps the glossy pockets darker than rough, dry ground', () => {
    let damp = 0,
      dry = 0,
      dampTone = 0,
      dryTone = 0;
    for (let i = 0; i < rgba.length; i += 4) {
      if (orm[i + 1] < 105) {
        damp++;
        dampTone += rgba[i + 1];
      }
      if (orm[i + 1] > 190) {
        dry++;
        dryTone += rgba[i + 1];
      }
    }
    expect(damp).toBeGreaterThan(0.02 * n * n);
    expect(dry).toBeGreaterThan(0.15 * n * n);
    expect(dampTone / damp + 12).toBeLessThan(dryTone / dry);
  });

  it('keeps the jump across both UV seams comparable to interior texel changes', () => {
    // Texel centres at the two ends are one pitch apart. They must not
    // duplicate each other or behave like unrelated texture edges.
    for (const map of [rgba, normal, orm]) {
      for (const step of [1, n]) {
        let seam = 0,
          interior = 0;
        for (let i = 0; i < n * n; i++) {
          const wraps = Math.floor(i / step) % n === n - 1;
          const other = wraps ? i - step * (n - 1) : i + step;
          for (let c = 0; c < 3; c++) {
            const diff = Math.abs(map[i * 4 + c] - map[other * 4 + c]);
            if (wraps) seam += diff;
            else interior += diff;
          }
        }
        const ratio = (seam * (n - 1)) / interior;
        expect(ratio).toBeGreaterThan(0.52);
        expect(ratio).toBeLessThan(1.49);
      }
    }
  });
});
