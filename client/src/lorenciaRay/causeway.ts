// Faceted edges on the causeways remain visible even when the camera moves
// outside the high-density area of the terrain chart.
import { type Renderer } from 'raysynapse';
import { crossings } from './quay';
import { variation, slope } from './oak';
import { image } from './pipeline';
import { hash } from './moor';

export function pavers() {
  const positions: number[] = [],
    normals: number[] = [],
    uvs: number[] = [],
    indices: number[] = [],
    colours: number[] = [];
  for (const [x, z, dx, dz] of crossings) {
    for (let row = -8; row < 40; row++) {
      let u = -2.345;
      for (let col = 0; u < 2.344; col++) {
        const rng = (k: number) => hash(x + col * 117 + row * 523, z + k * 31);
        const d = 0.44 + 0.43 * rng(0);
        let end = u + (row % 2 && col === 0 ? d * 0.56 : d);
        if (end > 2.05) end = 2.345;
        const center = (end + u) / 2,
          v = 0.2 + row * 0.4;
        const w = (end - u) * 0.5 - 0.006,
          h = 0.195;
        const A = 0.018 + 0.051 * rng(1),
          B = 0.021 + 0.043 * rng(2),
          C = 0.025 + 0.037 * rng(3),
          D = 0.013 + 0.054 * rng(4);
        const ring = [
          [-w + A, -h],
          [w - B, -h],
          [w, -h + B],
          [w, h - C],
          [w - C, h],
          [-w + D, h],
          [-w, h - D],
          [-w, -h + A],
        ];
        const shade = 0.3 + 0.62 * rng(8),
          base = positions.length / 3;
        const height = 1.664 + rng(6) * 0.009;
        const tx = (rng(10) - 0.5) * 0.027,
          tz = (rng(11) - 0.5) * 0.027;
        const gain = 1 / Math.hypot(1, tx, tz);
        for (let edge = 0; edge <= 1; edge++)
          for (const [s, t] of ring) {
            const l = s * (1 - edge * 0.061),
              m = t * (1 - edge * 0.087);
            const a = x + dx * (v + m) - dz * (center + l),
              b = z + dz * (v + m) + dx * (center + l);
            positions.push(a, edge ? height + tx * l + tz * m : 1.648, b);
            const f = edge ? 1 : 0.62;
            const k = Math.sqrt(1 - f * f) / Math.hypot(s, t);
            normals.push(
              (dx * tz - dz * tx) * -f * gain + k * (dx * t - dz * s),
              f * gain,
              (dz * tz + dx * tx) * -f * gain + k * (dz * t + dx * s)
            );
            uvs.push(0.42 * a + rng(7), 0.42 * b + rng(9));
            // Damp selvedges next to the curb and darkness in the gate throat.
            const curb = Math.max(0, (Math.abs(center + l) - 1.83) * 1.92);
            const below = Math.max(0, 1 - Math.abs(v + 1) / 2.2);
            const y = shade * (edge ? 1 : 0.27) * (1 - 0.55 * curb) * (1 - 0.39 * below);
            colours.push(y, y * (0.95 + 0.11 * rng(12)), y * (0.92 + 0.15 * rng(13)), 1);
          }
        for (let i = 0; i < 8; i++) {
          const a = base + i,
            b = base + ((i + 1) % 8);
          indices.push(a, b, b + 8, a, b + 8, a + 8);
          if (i >= 2) indices.push(base + 8, a + 7, a + 8);
        }
        u = end;
      }
    }
  }
  return { positions, normals, uvs, indices, colours };
}

export function rainstone() {
  const n = 512,
    rgba = new Uint8Array(n * n * 4),
    normal = rgba.slice(),
    orm = rgba.slice(),
    height = new Float32Array(n * n);
  for (let i = 0; i < height.length; i++) {
    const x = (i % n) / n,
      z = Math.floor(i / n) / n;
    const grey = variation(x, z, 9, 7),
      water = variation(x, z, 5, 5),
      chip = variation(x, z, 91, 108);
    const grit = variation(x, z, 198, 194) - 0.5,
      crack = Math.max(0, 1 - 88 * Math.abs(variation(x + 0.02 * chip, z, 12, 11) - 0.47));
    const film = Math.max(0, Math.min(1, 3 * (water + 0.18 * grey - 0.39)));
    const b = 95 + 39 * grey + 24 * chip + 33 * grit - 18 * film - 25 * crack;
    rgba.set([b + 6, b + 3, b, 255], 4 * i);
    orm.set(
      [255 - 80 * crack, 109 + 38 * chip - 74 * film + 24 * grit + 51 * crack, 0, 255],
      4 * i
    );
    height[i] = (grey * 2 + 0.38 * chip + grit * 0.17 - 0.33 * crack) * (1.02 - film * 0.72);
  }
  const tap = (x: number, y: number) => height[((x + n) % n) + ((y + n) % n) * n];
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      slope(normal, 4 * (n * y + x), tap(x - 1, y) - tap(x + 1, y), tap(x, y + 1) - tap(x, y - 1));
    }
  return { n, rgba, normal, orm };
}
export async function causeways(r: Renderer) {
  const { n, rgba, normal, orm } = rainstone();
  const m = r.createMesh({
    ...pavers(),
    name: 'Lorencia / four bridges',
    material: { doubleSided: true, roughness: 1 },
  });
  await m.setTexture('surface', image(rgba, n, n));
  await m.setTexture('surface', image(normal, n, n), 'normal');
  await m.setTexture('surface', image(orm, n, n), 'surface');
  r.spawn(m);
}
