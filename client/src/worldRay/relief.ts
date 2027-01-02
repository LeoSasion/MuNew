const clamp = (x: number) => Math.max(0, Math.min(1, x));

// Generate temporary tangent-space relief from the original diffuse image.
// These are estimates for the frozen view; no source PBR maps are overwritten.
export function relief(s: { name: string; width: number; height: number; pixels: Uint8Array }) {
  const { name, width: w, height: h, pixels: src } = s;
  const stone = /ston|wall|tile_house|tile_0|statue/i.test(name);
  const leather = /boot|glove|pant|lower|upper|armor|helm/i.test(name);
  const iron = /steel|metal|armor|helm|sword|badge|shield/i.test(name);
  const timber = /wood|desk|drum|bridge|cart|barrel|chair|horse_drawn/i.test(name);
  const depth = stone ? 3.5 : timber ? 2.5 : leather ? 1.45 : 1;
  const rough = iron ? 0.41 : leather ? 0.56 : stone ? 0.69 : timber ? 0.72 : 0.82;
  const norm = new Uint8Array(w * h * 4),
    orm = new Uint8Array(w * h * 4);
  const luma = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    const j = 4 * i;
    luma[i] = (src[j] * 0.25 + src[j + 1] * 0.64 + src[j + 2] * 0.11) / 255;
  }
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x,
        j = i * 4;
      const left = luma[x ? i - 1 : i + w - 1],
        right = luma[x === w - 1 ? i - w + 1 : i + 1];
      const top = luma[y ? i - w : i + (h - 1) * w],
        bottom = luma[y === h - 1 ? x : i + w];
      const nx = depth * (left - right),
        ny = depth * (bottom - top);
      const gain = 127.5 / Math.hypot(1, nx, ny);
      norm[j] = Math.round(127.5 + nx * gain);
      norm[j + 1] = Math.round(127.5 + ny * gain);
      norm[j + 2] = Math.round(127.5 + gain);
      norm[j + 3] = 255;
      const cavity = clamp((left + right + top + bottom) * 0.45 - 1.8 * luma[i]);
      orm[j] = Math.round(255 * (1 - 0.5 * cavity));
      orm[j + 1] = Math.round(255 * clamp(rough + (0.35 - luma[i]) * 0.22 + 0.15 * cavity));
      orm[j + 2] = iron ? 182 : leather ? 33 : 0;
      orm[j + 3] = 255;
    }
  return { normal: norm, orm };
}
