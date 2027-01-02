import { canopyFerns } from './grove';
import { expect, it } from 'vitest';
import { grow, shoots } from './flora';
import { foliageMaterial, softenFernBacklight, wrapLeafNormals } from './leaf';
import { place, variations, type Plant } from './vegetation';

it('wraps more sky onto fern undersides without changing geometry, alpha or stems', () => {
  for (let variant = 0; variant < variations.fern; variant++) {
    const { leaves } = grow('fern', variant);
    wrapLeafNormals(leaves);
    const before = structuredClone(leaves);
    softenFernBacklight(leaves);
    const { positions, uvs, indices, normals, colours } = leaves;
    expect(positions).toEqual(before.positions);
    expect(uvs).toEqual(before.uvs);
    expect(indices).toEqual(before.indices);
    expect(normals.length).toBe(before.normals.length);
    expect(colours.length).toBe(before.colours.length);
    expect(colours.every((c) => c >= 0 && c <= 1)).toBe(true);
    const lift = [0, 0];
    for (let i = 0; i < positions.length / 3; i++) {
      const k = i * 3,
        j = i * 4;
      const [x, y, z] = normals.slice(k, k + 3);
      expect(Math.hypot(x, y, z)).toBeCloseTo(1, 6);
      expect(colours[j + 3]).toBe(before.colours[j + 3]);
      if (!uvs[2 * i + 1]) {
        expect([x, y, z]).toEqual(before.normals.slice(k, k + 3));
        expect(colours.slice(j, j + 4)).toEqual(before.colours.slice(j, j + 4));
      } else {
        expect(y).toBeGreaterThanOrEqual(before.normals[k + 1] - 1e-6);
        expect(x * before.normals[k] + z * before.normals[k + 2]).toBeGreaterThan(0);
        lift[k < positions.length / 2 ? 0 : 1] += y - before.normals[k + 1];
      }
    }
    expect(lift[0]).toBeGreaterThan(0);
    expect(lift[1]).toBeGreaterThan(lift[0]);
  }
});

it('keeps a dark green fern palette with a continuous rib and distinct folded pinnae', () => {
  const { n, rgba, normal } = shoots('fern');
  expect(n).toBe(256);
  expect(normal?.length).toBe(n * n * 4);
  const result = shoots('fern');
  expect(result.rgba.every((x, i) => x === rgba[i])).toBe(true);
  expect(result.normal!.every((x, i) => x === normal![i])).toBe(true);
  let count = 0,
    red = 0,
    green = 0,
    blue = 0,
    folds = 0,
    separated = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    const [a, b, c] = [normal![i], normal![i + 1], normal![i + 2]];
    if (
      Math.abs(Math.hypot(a - 127.5, b - 127.5, c - 127.5) - 127.5) > 1 ||
      c < 220 ||
      normal![i + 3] !== 255
    )
      throw new Error('Invalid fern normal');
    if (!rgba[i + 3]) {
      if (!(rgba[i + 1] > rgba[i] && rgba[i + 1] > rgba[i + 2]))
        throw new Error('Missing foliage gutter');
      continue;
    }
    count++;
    red += rgba[i];
    green += rgba[i + 1];
    blue += rgba[i + 2];
    if (Math.abs(b - 127.5) > 13) folds++;
  }
  for (let y = 1; y < n - 3; y++) {
    if (!rgba[4 * (n * y + 128) + 3]) throw new Error('Disconnected rib');
    const at = 4 * (n * y + 170) + 3;
    if (rgba[at] && !rgba[at - n * 4]) separated++;
  }
  expect(separated).toBeGreaterThan(6);
  expect(count / (n * n)).toBeGreaterThan(0.26);
  expect(count / (n * n)).toBeLessThan(0.46);
  expect(folds / count).toBeGreaterThan(0.45);
  expect(green / count).toBeGreaterThan(94);
  expect(green / count).toBeLessThan(125);
  expect(green).toBeGreaterThan(Math.max(red, blue) * 1.35);
});

it('bounds fern tint across wet and dry sites without draining the green channel', () => {
  const plants: Plant[] = [];
  for (let x = 3; x < 256; x += 8)
    for (let z = -4; z > -256; z -= 8) place(plants, 'fern', { x, y: 1.65, z }, 0.8);
  for (const {
    transform: { tint },
  } of plants) {
    if (
      !Array.isArray(tint) ||
      tint.some((c) => c < 0.73 || c > 1.17) ||
      tint[1] < 0.84 ||
      tint[1] > 1.05
    )
      throw new Error('Invalid fern tint');
  }
  const lit = foliageMaterial('fern', true),
    shade = foliageMaterial('fern', false);
  expect(lit.roughness).toBe(shade.roughness);
  expect(lit.roughness).toBeGreaterThan(foliageMaterial('thorn', true).roughness!);
  expect(lit.lobes?.scatter).toBeLessThan(foliageMaterial('thorn', true).lobes!.scatter!);
  for (const species of ['thorn', 'pine', 'sedge'] as const)
    expect(shoots(species).normal).toBeUndefined();
});

it('fades the understory tint in world space without stacking trees or recolouring open ground', () => {
  const fern = (x: number, y = 0): Plant => ({
    species: 'fern',
    variant: 1,
    transform: { position: [x, y, 0], tint: [0.95, 0.9, 1] },
  });
  const tree: Plant = {
    species: 'pine',
    variant: 1,
    transform: { position: [0, 0, 0], scale: [1, 1, 1] },
  };
  const a = fern(2),
    b = fern(4),
    c = fern(6),
    above = fern(2, 6),
    shrub: Plant = { ...fern(1), species: 'thorn' };
  const first = fern(2),
    prior = [c.transform, above.transform, shrub.transform, tree.transform];
  canopyFerns([first, tree]);
  canopyFerns([tree, a, b, c, above, tree, shrub]);
  expect(a.transform).toEqual(first.transform);
  const green = ({ transform: { tint } }: Plant) => {
    if (!tint) throw new Error('Missing tint');
    return 'y' in tint ? tint.y : tint[1];
  };
  expect(green(a)).toBeGreaterThan(green(b));
  expect(green(b)).toBeGreaterThan(green(c));
  expect(green(a)).toBeLessThan(1.7);
  expect(a.wrappedTint).toEqual(first.wrappedTint);
  expect(a.wrappedTint).toBeDefined();
  expect(b.wrappedTint).toBeDefined();
  for (const plant of [c, above, shrub, tree]) expect(plant.wrappedTint).toBeUndefined();
  expect([c.transform, above.transform, shrub.transform, tree.transform]).toEqual(prior);
  expect(a.transform.position).toEqual([2, 0, 0]);
  const other = fern(2);
  canopyFerns([
    other,
    {
      ...tree,
      species: 'oak',
      transform: { position: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
    },
  ]);
  expect(other.transform).toEqual(first.transform);
});
