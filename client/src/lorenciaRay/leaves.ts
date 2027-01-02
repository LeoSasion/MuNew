import type { Draw } from './pipeline';

// S6 cards left in the source batch, including partial crops that the
// planting pass cannot replace. tree_04 is also used by opaque stump caps
// and grass_01 is straw. Check the cutout, atlas and vertex stride together.
const cards = new Map<string, [number, number, number]>([
  ['tree_01', [32, 32, 288]],
  ['tree_02', [32, 32, 96]],
  ['tree_04', [64, 64, 360]],
  ['tree_05', [64, 64, 360]],
  ['tree_06', [128, 128, 432]],
  ['tree_07', [32, 32, 720]],
  ['tree_08', [32, 32, 360]],
  ['tree_09', [32, 64, 336]],
  ['Tree_a', [128, 128, 432]],
]);

export function leafBatch(d: Draw): 'field' | 'canopy' | undefined {
  if (d.terrain) return;
  const s = d.surface;
  if (!s) return d.name === 'Grass' && d.colors ? 'field' : undefined;
  const card = cards.get(d.name);
  if (
    !card ||
    s.name !== d.name ||
    s.character ||
    s.blended ||
    s.emissive ||
    s.alpha !== 1 ||
    !s.doubleSided ||
    !s.cutout ||
    s.cutoff !== 0.25 ||
    !d.indices.length ||
    d.indices.length * 3 !== d.positions.length
  )
    return;
  const [width, height, stride] = card;
  if (s.width !== width || s.height !== height) return;
  if (d.indices.length % stride === 0 || (d.name === 'Tree_a' && d.indices.length % 492 === 0))
    return 'canopy';
}
