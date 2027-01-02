import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { ENUM_WORLD } from '../common/types';
import { assetWorldNum } from '../common/worldAssets';
import { TERRAIN_SIZE, TWFlags } from '../common/terrain/consts';
import { buildGroundArrays } from '../common/terrain/groundArrays';
import { parseTerrainAttribute } from '../common/terrain/parseTerrainAttribute';
import { parseTerrainHeight } from '../common/terrain/parseTerrainHeight';
import { parseTerrainMapping } from '../common/terrain/parseTerrainMapping';
import { forestFloor, packMoor, partitionGround } from './ground';

// Test recipes only. Selecting a layer here never enables a renderer for a map.
const samples = [
  { world: ENUM_WORLD.WD_0LORENCIA, layers: [0, 1], span: 12, tint: [119, 119, 103] },
  { world: ENUM_WORLD.WD_2DEVIAS, layers: [1], span: 8, tint: [180, 192, 211] },
  { world: ENUM_WORLD.WD_3NORIA, layers: [0], span: 9, tint: [106, 132, 107] },
  { world: ENUM_WORLD.WD_7ATLANSE, layers: [9, 10], span: 6, tint: [97, 124, 131] },
] as const;

const assets = process.env.MU_GAME_ASSETS ?? join(process.cwd(), 'public', 'game-assets');
const side = TERRAIN_SIZE;
for (const recipe of samples) {
  const number = assetWorldNum(recipe.world);
  const folder = join(assets, 'World' + number);
  const att = join(folder, 'EncTerrain' + number + '.att');
  const map = join(folder, 'EncTerrain' + number + '.map');
  const ozb = join(folder, 'TerrainHeight.OZB');
  const available = [att, map, ozb].every((file) => existsSync(file));
  it.skipIf(!available)(`partitions real World${number} terrain without filling holes`, async () => {
    const flags = await parseTerrainAttribute(readFileSync(att), recipe.world);
    const height = await parseTerrainHeight(readFileSync(ozb));
    const { layer1, layer2, alpha } = await parseTerrainMapping(readFileSync(map));
    // Neutral lighting and colour keep this a geometry test without a GPU or JPEG decoder.
    const g = buildGroundArrays(height, flags, layer1, layer2, alpha, new Float32Array(), 1);
    for (let i = 2; i < g.positions.length; i += 3) {
      g.positions[i] *= -1;
      g.normals[i] *= -1;
    }
    const moor = packMoor(g.textures, g.colors);
    const paving = { moor, uvs: g.uvs, width: side, height: side };
    const rgba = new Uint8Array(side * side * 4).fill(96);
    const result = partitionGround({ ...g, paving }, rgba, recipe);
    if (!result) throw Error('Expected distinct detail and atlas regions');
    const { floor, land } = result;
    expect(floor.indices.length).toBeGreaterThan(0);
    expect(land.indices.length).toBeGreaterThan(0);
    expect(floor.indices.length + land.indices.length).toBe(g.indices.length);

    const allowed = new Set<number>(recipe.layers);
    const sample = forestFloor(g.positions);
    const seen = new Uint8Array(side * side);
    for (const mesh of [land, floor]) {
      for (let k = 0; k < mesh.indices.length / 6; k++) {
        const x = mesh.positions[k * 12];
        const z = -mesh.positions[k * 12 + 2];
        const cell = z * side + x;
        if (seen[cell] !== 0) throw Error(`Invalid or duplicate cell ${cell}`);
        seen[cell] = 1;
        const hole = (flags[cell] & TWFlags.NoGround) !== 0;
        const base = g.textures[cell * 8];
        const mix = g.textures[cell * 8 + 1];
        const detail = !hole && allowed.has(base) && (mix === -1 || mix === 255 || allowed.has(mix));
        if (detail !== (mesh === floor)) throw Error(`Unexpected material at ${cell}`);
        const y = sample(x + 0.5, -z - 0.5);
        const mid = (g.positions[cell * 12 + 1] + g.positions[cell * 12 + 7]) / 2;
        if (y !== (hole ? undefined : mid)) throw Error(`Wrong ground height at ${cell}`);
        for (let j = 0; j < 6; j++) {
          if (mesh.indices[k * 6 + j] - k * 4 !== g.indices[cell * 6 + j] - cell * 4)
            throw Error(`Changed terrain triangle at ${cell}`);
        }
        for (let j = 0; j < 12; j++) {
          const dst = k * 12 + j;
          const src = cell * 12 + j;
          if (mesh.positions[dst] !== g.positions[src] || mesh.normals[dst] !== g.normals[src])
            throw Error(`Changed terrain vertex at ${cell}`);
        }
        const u = detail ? Math.fround((x + 1) / recipe.span) : g.uvs[cell * 8 + 2];
        if (mesh.uvs[k * 8 + 2] !== u) throw Error(`Wrong texture scale at ${cell}`);
      }
    }
    expect(seen.every((v) => v === 1)).toBe(true);
  });
}
