import { variation } from './material';

// Four pockets of light behind small panes of uneven crown glass.
// Lead cames dim the edges. The warmer lower panes face the candle.
export function leadedGlass() {
  const n = 128;
  const rgba = new Uint8Array(n * n * 4);
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const u = ((i % 32) + 0.5) / 32,
        v = (j + 0.5) / n,
        room = Math.floor(i / 32);
      const glint = variation(i / n, v, 17, 16);
      const a = u * 1.95,
        b = v * 4.39;
      const lead = Math.min(
        Math.abs(Math.sin(Math.PI * (a + b))),
        Math.abs(Math.sin(Math.PI * (a - b)))
      );
      const edge = Math.min(1, u * 10, (1 - u) * 10, (1 - v) * 17);
      const centre = 0.23 + 0.54 * variation(room / 4, 0, 4, 1);
      const glow = Math.exp(-6 * (u - centre) ** 2 - 11 * (v - 0.69) ** 2);
      const tint = 0.41 + 0.59 * variation(Math.floor(a + b) / 11, Math.floor(a - b) / 13, 11, 13);
      const heat =
        (0.29 + 0.33 * glint + 0.23 * tint + glow * 0.56) * edge * Math.min(1, 0.25 + 4.3 * lead);
      rgba.set(
        [
          Math.min(255, Math.round(286 * heat)),
          Math.min(255, Math.round(193 * heat)),
          Math.round(heat * (81 + 22 * glint)),
          255,
        ],
        4 * (j * n + i)
      );
    }
  return { rgba, n };
}
