import type { MeshInput } from 'raysynapse';
import type { Species } from './flora';

// Use the renderer's thin-surface lobe, not refraction or emission. A
// cutout still casts a shadow, and there is no backlight without a lamp
// or a sun. Optical distances are in metres, longest in green.
export function foliageMaterial(
  species: Species,
  scatter: boolean
): NonNullable<MeshInput['material']> {
  const pine = species === 'pine',
    grass = species === 'sedge';
  const base = {
    roughness: species === 'stump' ? 0.84 : pine ? 0.51 : grass ? 0.56 : 0.59,
    cutoff: pine ? 0.29 : 0.32,
    doubleSided: true,
  };
  if (!scatter || species === 'stump' || species === 'oak') return base;
  return {
    ...base,
    lobes: {
      scatter: pine ? 0.47 : grass ? 0.66 : 0.72,
      thickness: pine ? 0.00118 : grass ? 0.00058 : 0.00076,
      scatterDistance: pine ? [0.0004, 0.00064, 0.00025] : [0.00029, 0.00046, 0.00017],
      specular: pine ? 0.78 : 0.56,
    },
  };
}

// RaySynapse's linear scatter map stores scattering fraction in R and
// thickness in G. The root and central stem transmit less light than the
// blade. Sample alpha on both axes so a narrow leaflet stays thin even
// when it lies beside another. The left sedge chart holds single blades.
export function leafThickness(species: Species, rgba: Uint8Array, n: number) {
  const map = new Uint8Array(rgba.length);
  const has = (x: number, y: number) =>
    x >= 0 && y >= 0 && x < n && y < n && rgba[4 * (x + n * y) + 3] > 0 ? 1 : 0;
  for (let y = 0; y < n; y++)
    for (let x = 0; x < n; x++) {
      if (!has(x, y)) continue;
      const u = (x + 0.5) / n,
        v = (y + 0.5) / n,
        i = (x + n * y) * 4;
      const blade = species === 'sedge' && u < 0.25;
      const rib =
        species === 'sedge'
          ? blade
            ? Math.exp(-Math.abs(u - 0.11) * 130)
            : 0
          : Math.exp(-Math.abs(u - 0.5) * 57);
      const coverage = (has(x - 2, y) + has(x + 2, y) + has(x, y - 2) + has(x, y + 2)) * 0.25;
      const tissue = 0.48 * rib + 0.25 * coverage + 0.27 * (1 - v);
      map[i] = Math.round(254 - 167 * tissue);
      map[i + 1] = Math.round(46 + 209 * tissue);
      map[i + 3] = 255;
    }
  return map;
}
