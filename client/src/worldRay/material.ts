export const clamp = (x: number) => Math.max(0, Math.min(x, 1));
export const byte = (v: number) => Math.round(255 * clamp(v));
export const frac = (x: number) => x - Math.floor(x);
export const ease = (x: number) => x * x * (3 - 2 * x);
export function rand(x: number, y: number) {
  const a = Math.imul(x, 0x3b95d129) ^ Math.imul(y, 0x61c88647);
  const b = Math.imul(a ^ (a >>> 15), 0x85ebca6b);
  return ((b ^ (b >>> 13)) >>> 0) / 4294967296;
}
// Periodic value noise, wrapping at both UV seams.
export function variation(u: number, v: number, n: number, m: number) {
  const x = frac(u) * n,
    y = frac(v) * m,
    i = Math.floor(x),
    j = Math.floor(y);
  const a = (i + 1) % n,
    b = (j + 1) % m,
    p = ease(x - i),
    q = ease(y - j);
  return (
    (1 - q) * (rand(i, j) * (1 - p) + rand(a, j) * p) + q * (rand(i, b) * (1 - p) + rand(a, b) * p)
  );
}

export function hash(x: number, y: number) {
  const n = Math.imul(x, 0x1f123bb5) ^ Math.imul(y, 0x6ba7f51d);
  const v = Math.imul(n ^ (n >>> 16), 0x9e3779b1);
  return ((v ^ (v >>> 15)) >>> 0) / 4294967296;
}

export function slope(normal: Uint8Array, k: number, x: number, y: number) {
  const h = 0.5 / Math.hypot(x, y, 1);
  normal[k] = byte(0.5 + x * h);
  normal[k + 1] = byte(0.5 + y * h);
  normal[k + 2] = byte(0.5 + h);
  normal[k + 3] = 255;
}

// Wrap both edges so that scale changes affect texel density but not relief.
// RaySynapse has a positive bitangent towards the top of the image.
export function tileNormals(heights: Float32Array, span: number) {
  const n = Math.sqrt(heights.length);
  if (!Number.isInteger(n) || n < 1 || !(span > 0 && Number.isFinite(span)))
    throw Error('Expected a square height field with a positive repeat distance.');
  const normal = new Uint8Array(4 * heights.length);
  const gain = n / (2 * span);
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const k = j * n + i;
      slope(
        normal,
        4 * k,
        gain * (heights[j * n + ((i + n - 1) % n)] - heights[j * n + ((i + 1) % n)]),
        gain * (heights[((j + 1) % n) * n + i] - heights[((j + n - 1) % n) * n + i])
      );
    }
  return normal;
}
