
import { expect, it } from 'vitest';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine';
import { Mesh, Scene } from '../libs/babylon/exports';
import { mergedShadowGeometry } from './shadowBatch';

it('keeps prototype streams and indices independent when merging', () => {
  const engine = new NullEngine(), scene = new Scene(engine);
  try {
    const parts = [0,1].map(i => {
      const m = new Mesh('part', scene);
      m.setVerticesData('position', new Float32Array([i,0,0, i+1,0,0, i,1,0]));
      m.setIndices([0,1,2]);
      return m;
    });
    const g = mergedShadowGeometry(parts);
    expect(Array.from(g.getIndices() ?? [])).toEqual([0,1,2,3,4,5]);
    const pos = g.getVerticesData('position');
    if (!pos) throw Error('missing stream');
    pos[0] = 100;
    expect(parts[0].getVerticesData('position')?.[0]).toBe(0);
    expect(parts[0].getTotalIndices()).toBe(3);
    g.dispose();
    expect(parts[1].getTotalVertices()).toBe(3);
  } finally { scene.dispose(); engine.dispose(); }
});
