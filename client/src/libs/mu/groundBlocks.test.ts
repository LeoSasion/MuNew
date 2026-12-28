import { expect, it } from 'vitest';
import { TERRAIN_SIZE as N } from '../../common/terrain/consts';
import { groundBlocks } from './customGroundMesh';

it('preserves every tile, vertex and winding exactly once within its block', () => {
  const indices = Uint32Array.from({length:N*N*6},(_,i)=>i);
  const stream = groundBlocks(indices);
  const seen = new Set<number>();
  for(let i=0;i<stream.length;i+=6) {
    const tile = stream[i] / 6;
    const block = Math.floor(i/(16*16*6));
    const origin = 16 * ((block % (N/16)) + Math.floor(block/(N/16))*N);
    if (tile < origin || tile >= origin+16*N || tile%N < origin%N || tile%N >= origin%N+16) {
      throw new Error('wrong block for tile ' + tile);
    }
    for(let k=0;k<6;k++) if (stream[i+k]!==tile*6+k) throw new Error('changed winding');
    seen.add(tile);
  }
  expect(seen.size).toBe(N*N);
});

it('round-trips all layer IDs and the missing-layer sentinel through SNORM16', () => {
  for (let layer = -1; layer <= 255; layer++) {
    const sampled = Math.fround(layer / 32767);
    expect(Math.floor(Math.fround(sampled * 32767) + 0.5)).toBe(layer);
  }
});
