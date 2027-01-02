import type { TerrainAtlas } from './terrain';
import { variation, slope } from './oak';

// Narrow wool runner in the aisle. Work in world metres before applying
// static shadowing. It uses the existing ground atlas and has no collider.
const claret = [115, 38, 31],
  navy = [41, 49, 53],
  ochre = [186, 133, 72],
  wool = [192, 166, 117];
const repeat = (x: number, t: number) => Math.abs(x - t * Math.round(x / t));
function yarn(x: number, z: number) {
  const edge = Math.min(0.85 - x, 2.62 - z);
  if (edge < 0.018) return navy;
  if (edge < 0.033 || Math.abs(edge - 0.192) < 0.01) return ochre;
  if (edge < 0.058 || (edge > 0.154 && edge < 0.18)) return claret;
  if (edge < 0.18) {
    const along = x - 0.85 > z - 2.62 ? z : x;
    const d = repeat(along, 0.147) + Math.abs(edge - 0.106);
    return d < 0.019 ? wool : d < 0.044 ? claret : d < 0.063 ? ochre : navy;
  }
  if (edge < 0.221) return navy;
  // Five stepped eight-point medallions with alternating borders.
  const dz = repeat(z, 0.96);
  const u = Math.round(x * 57) / 57,
    v = Math.round(dz * 57) / 57;
  const star = Math.min(Math.max(u, v), 0.724 * (u + v));
  if (star < 0.067) return wool;
  if (star < 0.097 || (star > 0.287 && star < 0.314)) return ochre;
  if (star < 0.35) {
    const r = Math.hypot(u, v);
    return r > 0.176 && r < 0.251 ? claret : navy;
  }
  if (star < 0.369) return wool;
  const bud = Math.abs(x - 0.509) + repeat(z, 0.24);
  return bud < 0.03 ? ochre : bud < 0.065 || Math.abs(star - 0.412) < 0.014 ? navy : claret;
}
export function runner(
  m: { rgba: Uint8Array; normal: Uint8Array; orm: Uint8Array },
  atlas: TerrainAtlas
) {
  const { worldX: xs, worldZ: zs, width } = atlas;
  if (!xs || !zs) return;
  for (let j = 0; j < zs.length; j++) {
    const v = zs[j] - 127.29;
    if (Math.abs(v) > 2.73) continue;
    for (let i = 0; i < xs.length; i++) {
      const u = xs[i] - 124.361;
      if (Math.abs(u) > 0.875) continue;
      const warp = variation(u, v, 11, 13),
        nap = variation(u, v, 87, 79);
      const x = Math.abs(u + 0.006 * Math.sin(v * 5) + 0.005 * (warp - 0.5)),
        z = Math.abs(v + 0.009 * Math.cos(u * 9));
      if (x > 0.85 || z > 2.66 + nap * 0.045) continue;
      const fringe = z > 2.62;
      if (fringe && nap < 0.33) continue;
      const rgb = fringe ? wool : yarn(x, z);
      const thread = variation(u, v, 109, 17);
      const gain = 0.62 + 0.27 * warp + 0.21 * nap + 0.17 * thread;
      const wear = 0.07 + 0.24 * variation(u, v, 6, 7) * Math.exp(-3 * x * x);
      const k = 4 * (j * width + i);
      for (let c = 0; c < 3; c++)
        m.rgba[k + c] = Math.round(gain * ((1 - wear) * rgb[c] + wear * wool[c]));
      slope(m.normal, k, 0.37 * (thread - 0.5), 0.36 * (nap - 0.5));
      m.orm.set([255, 221 + Math.round(25 * nap), 0, 255], k);
    }
  }
}
