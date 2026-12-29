import { expect, it, vi } from 'vitest';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine';
import { Scene, Vector3 } from '../libs/babylon/exports';
import { blurLayer } from './blur';

vi.mock('./core', () => ({
  additiveMaterial: () => ({ diffuseTexture: {} }),
  LiveList: class {
    entry?: { update(dt: number): void; release(): void };
    push(entry: typeof this.entry) { this.entry = entry; }
    layer(_: string, spawn: unknown) {
      return {
        spawn, update: (_: number, dt: number) => this.entry?.update(dt),
        reset: () => this.entry?.release(),
      };
    }
  },
}));

it('sends only newly sampled blade data and skips degenerate triangles', () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const writes = vi.spyOn(engine, 'updateDynamicVertexBuffer');
  try {
    let x = 0;
    blurLayer.spawn(scene, Vector3.Zero(), { follow: out => out.set(++x, 1, 2), tickHistory: true });
    const mesh = scene.meshes[0];
    writes.mockClear();
    blurLayer.update!(0, 0.008);
    expect(mesh.subMeshes[0].indexCount).toBe(12);
    expect(mesh.subMeshes[0].getBoundingInfo()).toBe(mesh.getBoundingInfo());
    expect(writes.mock.calls.map(c => c[3])).toEqual([72, 48, 96]);
    blurLayer.update!(0, 0.001);
    expect(writes).toHaveBeenCalledTimes(3);
    blurLayer.update!(0, 0.141);
    expect(mesh.subMeshes[0].indexCount).toBe(25 * 6);
    expect(mesh.getVerticesData('position')?.[0]).toBeCloseTo(3 + 0.139 / 0.141);
  } finally {
    blurLayer.reset!();
    writes.mockRestore();
    scene.dispose();
    engine.dispose();
  }
});
