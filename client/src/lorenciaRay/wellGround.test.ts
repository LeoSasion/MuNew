import { it, expect } from 'vitest';
import { divideGround, wellApron } from './understory';
import { roadAtlas } from '../worldRay/road';

it('fades the well apron before its tile boundary even at maximum noise', () => {
  expect(wellApron.cover(146, 116, 0)).toBe(1);
  for (const [x, z] of [
    [140, 116],
    [153, 116],
    [145, 109],
    [145, 119],
  ]) {
    expect(wellApron.cell(x, z)).toBe(false);
    expect(wellApron.cover(x, z, 1)).toBe(0);
  }
  expect(wellApron.cover(146, 118.9, 1)).toBe(0);
  expect(wellApron.cover(146, 118.5, 1)).toBeGreaterThan(0);
  expect(wellApron.cover(146, 118.5, 1)).toBeLessThan(1);
});

// A strip of uncovered soil, a blended verge and a solid flagstone.
function strip(remote: boolean) {
  const moor = new Uint8Array(256 * 256 * 6).fill(255);
  const p: number[] = [],
    uv: number[] = [],
    idx: number[] = [];
  const cells = remote ? [140, 145, 146, 147] : [145, 146, 147];
  for (const x of cells) {
    const k = p.length / 3;
    const [a, b] = x === 146 ? [1, 3] : x === 147 ? [3, 255] : [1, 255];
    moor.set([a, b, 0, 255, 255, 0], 6 * (116 * 256 + x));
    p.push(x, 1, -116, x + 1, 1, -116, x + 1, 1, -117, x, 1, -117);
    idx.push(k, k + 1, k + 2, k + 3, k, k + 2);
    uv.push(0, 0, 1, 0, 1, 1, 0, 1);
  }
  const atlas = {
    width: 1,
    height: 1,
    rgba: Uint8Array.of(154, 142, 115, 255),
    normal: Uint8Array.of(128, 128, 255, 255),
    orm: Uint8Array.of(244, 173, 0, 255),
  };
  const d = {
    positions: Float32Array.from(p),
    normals: Float32Array.from(p, (_, k) => +(k % 3 === 1)),
    indices: Uint32Array.from(idx),
    paving: { moor, uvs: Float32Array.from(uv), ...atlas },
  };
  const { floor, land } = divideGround(d, atlas.rgba)!;
  const bake = (active: boolean) =>
    roadAtlas(
      land,
      moor,
      atlas,
      atlas,
      {
        layers: [0, 1],
        span: 12,
        tint: [119, 119, 103],
        soil: active ? wellApron : { ...wellApron, cover: () => 0 },
      },
      {
        name: 'lane',
        slabs: 3,
        setts: 2,
        maxSide: 512,
        density: 48,
        nearDensity: 96,
        exclude: () => false,
      }
    )!;
  return { floor, land, d, bake };
}

it('routes only local soil to the road atlas with unchanged geometry, including a soil-only split', () => {
  for (const remote of [true, false]) {
    const { floor, land, d, bake } = strip(remote);
    const lane = bake(true);
    expect(floor.indices.length).toBe(remote ? 6 : 0);
    expect(land.positions).toEqual(d.positions.slice(remote ? 12 : 0));
    expect(lane.mesh.positions).toEqual(land.positions);
    expect(lane.mesh.indices).toEqual(land.indices);
    expect(lane.land.indices).toHaveLength(0);
    expect(lane.focused).toBe(3);
  }
});

it('darkens and roughens soil through the verge while preserving solid stone', () => {
  const { bake } = strip(false);
  const { maps, mesh } = bake(true),
    original = bake(false).maps;
  function offset(tile: number, x: number, y: number) {
    const i = 8 * tile;
    return (
      4 *
      (Math.round(mesh.uvs[i] * maps.width) +
        x +
        (Math.round(mesh.uvs[i + 1] * maps.height) + y) * maps.width)
    );
  }
  const roughness = new Set<number>(),
    slopes = new Set<number>();
  for (let y = 12; y < 84; y += 3)
    for (let x = 12; x < 84; x += 3) {
      const k = offset(0, x, y);
      if (maps.rgba[k] >= original.rgba[k] || maps.rgba[k + 3] !== 255 || maps.orm[k + 2] !== 0)
        throw Error('Invalid earth');
      roughness.add(maps.orm[k + 1]);
      slopes.add(maps.normal[k]);
      const j = offset(2, x, y);
      for (const map of ['rgba', 'normal', 'orm'] as const)
        for (let c = 0; c < 4; c++)
          if (maps[map][j + c] !== original[map][j + c]) throw Error('Stone changed');
    }
  expect(roughness.size).toBeGreaterThan(40);
  expect(slopes.size).toBeGreaterThan(15);
  const edge = offset(1, 8, 48);
  expect(maps.rgba[edge]).toBeLessThan(original.rgba[edge] - 30);
});
