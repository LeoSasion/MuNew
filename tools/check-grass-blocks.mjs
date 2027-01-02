// node tools/check-grass-blocks.mjs runtime/client [older-prepared-client]
// Run the installed CPU builder. No browser, Babylon scene or assets required.
import { stripTypeScriptTypes } from 'node:module';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import assert from 'node:assert/strict';

function builder(root) {
  const source = readFileSync(resolve(root, 'src/libs/mu/terrainGrass.ts'), 'utf8');
  const code = [
    'const TERRAIN_SIZE=256, TERRAIN_INDEX=(x,y)=>x+y*256, TWFlags={NoGround:8};',
    'const isFlagInBinaryMask=(a,b)=>!!(a&b);',
    ...source.match(/^const (?:BLOCK_TILES|BLOCKS_PER_SIDE|CLUMP_SPREAD|BLADE_MIN_H|BLADE_MAX_H|CLUMPS_PER_TILE|clamp01) = .*?;$/gm),
    source.slice(source.indexOf('function hash01'), source.indexOf('export type GrassSource')),
    'const blocks = new Map(); let dirty = false;',
    source.slice(source.indexOf('function grassSlot'), source.indexOf('function blockDistance')),
  ].join('\n');
  return Function('src', 'perTile', 'key', stripTypeScriptTypes(code, {mode: 'transform'}) +
    '\nbuildBlock(key);return [blocks.get(key), dirty];');
}

const build = builder(process.argv[2] || 'runtime/client');
const before = process.argv[3] && builder(process.argv[3]);
const src = {
  height: Float32Array.from({length: 65536}, (_, i) => (i % 31) / 32),
  light: Float32Array.from({length: 3 * 65536}, (_, i) => (i % 127) / 128),
  attributes: new Uint8Array(65536), alpha: new Uint8Array(65536),
  layer1: new Uint8Array(65536), cards: {slots: new Set([0, 2])}, cutout: 2,
};
let cases = 0;
for (const kind of ['dense', 'mixed', 'empty']) {
  if (kind === 'mixed') {
    for (let i = 0; i < src.layer1.length; i++) {
      src.layer1[i] = i % 5 === 0 ? 2 : i % 7 === 0 ? 1 : 0;
      src.attributes[i] = i % 9 ? 0 : 8;
      src.alpha[i] = i % 23 ? 0 : 1;
    }
  }
  if (kind === 'empty') src.alpha.fill(255);
  for (const blades of [8, 56, 180]) {
    for (const key of [0, 15, 65, 240, 255]) {
      const [block, dirty] = build(src, blades, key);
      if (before) assert.deepEqual([block, dirty], before(src, blades, key));
      cases++;
      assert.equal(dirty, kind !== 'empty');
      if (kind === 'empty') {
        assert.equal(block, null);
        continue;
      }
      const {roots, tints, tiles} = block;
      assert.equal(roots.length, tiles.length * blades * 4);
      assert.equal(tints.length, roots.length);
      if (kind === 'dense' && key === 255) assert.equal(tiles.length, 225);
      for (const [n, tile] of tiles.entries()) {
        const {start, end, x, z} = tile;
        assert.equal(start, n * blades * 4);
        assert.equal(end, start + blades * 4);
        assert.ok(x < 255 && z < 255);
        const index = z * 256 + x;
        assert.equal(src.attributes[index] | src.layer1[index], 0);
        for (const offset of [0, 1, 256, 257]) assert.equal(src.alpha[index + offset], 0);
        for (const at of [start, end - 4]) {
          assert.ok(roots[at] >= x && roots[at] <= x + 1);
          assert.ok(roots[at + 2] >= z && roots[at + 2] <= z + 1);
          assert.equal(tints[at], src.light[index * 3]);
          assert.ok(tints[at + 3] >= 0.25 && tints[at + 3] <= 0.45);
        }
      }
    }
  }
}
console.log(cases, 'grass block checks passed' + (before ? ', including baseline comparison' : ''));
