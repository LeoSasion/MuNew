import type { MeshInput, Renderer } from 'raysynapse';
import type { Joinery, Finish } from './joinery';
import { variation, slope } from './material';
import { leafFaces } from './leaf';
import { image } from './image';

type Grain = 'wood' | 'hammer' | 'hide' | 'weave' | 'rock';
// Linear reflectance, metal fraction and roughness at a well-polished point.
const palette: Record<Finish, [number, number, number, number, number, Grain?]> = {
  oak: [0.335, 0.157, 0.062, 0, 0.45, 'wood'],
  walnut: [0.211, 0.097, 0.048, 0, 0.48, 'wood'],
  ebony: [0.055, 0.027, 0.017, 0, 0.42, 'wood'],
  iron: [0.097, 0.098, 0.104, 0.79, 0.39, 'hammer'],
  brass: [0.482, 0.264, 0.088, 0.77, 0.31, 'hammer'],
  gold: [0.82, 0.494, 0.173, 0.58, 0.34, 'hammer'],
  pewter: [0.43, 0.405, 0.36, 0.71, 0.29, 'hammer'],
  wine: [0.355, 0.024, 0.029, 0, 0.79, 'weave'],
  linen: [0.73, 0.54, 0.32, 0, 0.76, 'weave'],
  leather: [0.163, 0.059, 0.034, 0, 0.56, 'hide'],
  green: [0.009, 0.043, 0.027, 0.39, 0.157],
  amber: [0.089, 0.026, 0.006, 0.41, 0.178],
  limestone: [0.3, 0.253, 0.197, 0, 0.69, 'rock'],
  basalt: [0.152, 0.151, 0.142, 0, 0.62, 'rock'],
  slate: [0.082, 0.098, 0.106, 0, 0.42, 'rock'],
  flax: [0.32, 0.197, 0.099, 0, 0.77, 'weave'],
  pool: [0.015, 0.032, 0.034, 0, 0.079],
  leaf: [0.056, 0.111, 0.047, 0, 0.62],
  dryLeaf: [0.147, 0.126, 0.045, 0, 0.759],
  sage: [0.124, 0.184, 0.072, 0, 0.54],
  ochre: [0.53, 0.212, 0.028, 0, 0.5],
  ceramic: [0.249, 0.218, 0.162, 0.11, 0.291],
  ink: [0.018, 0.006, 0.003, 0, 0.169],
  wax: [0.91, 0.649, 0.341, 0, 0.594],
  flame: [1, 0.37, 0.047, 0, 0.5],
  shadow: [0.009, 0.004, 0.003, 0, 1],
};

// A small seamless tile per surface family. Use the same height field for
// normal changes and dirt in the recesses, keeping highlights off the dirt.
export function relief(kind: Grain) {
  const n = kind === 'wood' ? 256 : 128,
    count = n * n;
  const color = new Uint8Array(count * 4),
    polish = new Uint8Array(count * 4),
    normal = new Uint8Array(count * 4),
    height = new Float32Array(count);
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++) {
      const u = i / n,
        v = j / n,
        k = i + j * n;
      const coarse = variation(u, v, 7, 5),
        pore = variation(u, v, 113, 109);
      let h = 0.43 * coarse + 0.4 * variation(u, v, 39, 28) + 0.17 * pore;
      if (kind === 'wood') {
        const warp = u + 0.028 * coarse + 0.004 * variation(u, v, 26, 6) + 0.003 * pore;
        const early = variation(warp, v, 38, 5);
        const late = Math.pow(0.5 + 0.5 * Math.cos(2 * Math.PI * (warp * 30 + early * 0.66)), 5);
        h =
          0.18 * h +
          0.43 * variation(warp, v, 139, 17) +
          0.24 * early +
          0.17 * variation(warp, v, 52, 9) -
          0.24 * late;
      }
      if (kind === 'rock') {
        const strata = variation(u, v + 0.081 * coarse, 14, 63);
        const fissure = Math.max(0, 1 - Math.abs(variation(u, v + 0.12 * h, 6, 12) - 0.45) * 24);
        h =
          0.37 * coarse +
          0.3 * strata +
          0.36 * pore -
          0.22 * fissure -
          0.23 * Math.max(0, 1 - 8 * pore);
      }
      if (kind === 'hide') {
        const line = variation(u + 0.05 * coarse, v + 0.04 * h, 27, 22);
        h =
          0.55 * h +
          0.38 * coarse +
          0.19 * pore -
          0.21 * Math.max(0, 1 - Math.abs(line - 0.47) * 11);
      }
      if (kind === 'weave')
        h = 0.68 * h + 0.14 * (1 + Math.cos(2 * Math.PI * 24 * u) * Math.cos(2 * Math.PI * 29 * v));
      height[k] = h;
      const wood = kind === 'wood',
        leather = kind === 'hide';
      const value = Math.max(
        16,
        Math.round(Math.min(255, wood ? 95 + 218 * h : leather ? 112 + 168 * h : 137 + 148 * h))
      );
      const warm = wood || leather ? Math.round((coarse - 0.5) * 30) : 0;
      color.set(
        [value, Math.min(255, value + warm * 0.6), Math.min(255, value + warm), 255],
        k * 4
      );
      const wear = Math.max(0, Math.min(1, 0.64 * h + 0.36 * coarse));
      polish.set(
        [
          255,
          Math.min(255, 268 - (kind === 'weave' ? 37 : 110) * wear),
          kind === 'hammer' ? Math.round(200 + 54 * wear) : 255,
          255,
        ],
        k * 4
      );
    }
  const gain = kind === 'hammer' ? 0.17 : kind === 'weave' ? 0.46 : 0.58;
  const read = (x: number, y: number) => height[((x + n) % n) + ((y + n) % n) * n];
  for (let j = 0; j < n; j++)
    for (let i = 0; i < n; i++)
      slope(
        normal,
        (i + j * n) * 4,
        gain * (read(i - 1, j) - read(i + 1, j)),
        gain * (read(i, j - 1) - read(i, j + 1))
      );
  return { n, color, normal, polish };
}
// A surface can supply a local material or an emissive texture, without
// changing the finishes used by another building.
export type Coatings = Partial<
  Record<
    Finish,
    {
      material: MeshInput['material'];
      texture?: { rgba: Uint8Array; n: number };
    }
  >
>;

export async function mount(
  r: Renderer,
  defaultSet: Joinery,
  overhead: Joinery,
  label: string,
  coatings?: Coatings
) {
  const tiles = new Map<Grain, ReturnType<typeof relief>>();
  const models = [];
  const hanging = [];
  for (const group of [defaultSet, overhead])
    for (const [finish, g] of group.batches) {
      const [red, green, blue, metallic, roughness, grain] = palette[finish];
      const material: MeshInput['material'] = {
        base: [red, green, blue, 1],
        metallic,
        roughness: grain ? Math.min(1, roughness * 1.21) : roughness,
        doubleSided: true,
      };
      if (finish === 'flame') material.emissive = [12, 4.67, 1.08];
      const paint = coatings?.[finish];
      Object.assign(material, paint?.material);
      // Other green surfaces include glass bottles and flower stems.
      const leaves = finish === 'leaf' || finish === 'dryLeaf' || finish === 'sage';
      const surface = { ...g, colours: new Float32Array((g.positions.length / 3) * 4).fill(1) };
      if (leaves) material.doubleSided = false;
      const mesh = r.createMesh({
        name: label + ' / ' + finish,
        ...(leaves ? leafFaces(surface, 'ivy') : surface),
        material,
      });
      if (paint?.texture) {
        const { rgba, n } = paint.texture;
        await mesh.setTexture('surface', image(rgba, n, n));
      } else if (grain) {
        const tile = tiles.get(grain) ?? relief(grain);
        tiles.set(grain, tile);
        const { n, color, normal, polish } = tile;
        await mesh.setTexture('surface', image(polish, n, n), 'surface');
        await mesh.setTexture('surface', image(color, n, n));
        await mesh.setTexture('surface', image(normal, n, n), 'normal');
      }
      models.push(mesh);
      const object = r.spawn(mesh);
      if (group === overhead) hanging.push(object);
    }
  return { models, hanging };
}
