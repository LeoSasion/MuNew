import { expect, it, vi } from 'vitest';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine';
import { Scene, Vector3 } from '../libs/babylon/exports';
import { tickedLayer, type TailStrip, type Ribbon } from './ticked';

vi.mock('../store', () => ({}));
vi.mock('../common/moveTargetEffect', () => ({}));
vi.mock('./glow', () => ({ addEffectGlow() {}, releaseEffectGlow() {} }));
vi.mock('./core', () => ({
  WHITE: [1,1,1], EFFECT_RENDERING_GROUP: 1, TICK: 0.04,
  additiveMaterial: () => ({ diffuseTexture: {} }), keepDepthForEffects() {},
  LiveList: class {
    entry?: { update(dt: number): void; release(): void };
    push(entry: typeof this.entry) { this.entry = entry; }
    layer(_: string, spawn: unknown, clear: () => void) {
      return {
        spawn, update: (_: number, dt: number) => this.entry?.update(dt),
        reset: () => { this.entry?.release(); clear(); },
      };
    }
  },
}));

it('packs only live tail faces and trims both draw and upload when ribbons shrink', () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const writes = vi.spyOn(engine, 'updateDynamicVertexBuffer');
  const opts = { texture: 'test', maxTails: 6, batch: 4 };
  let a: TailStrip, b: TailStrip, ribbon: Ribbon;
  try {
    tickedLayer.spawn(scene, Vector3.Zero(), {
      tick(fx, i) {
        if (!i) {
          a = fx.strip(opts);
          b = fx.strip(opts);
          ribbon = fx.ribbon({ texture: 'test', maxSamples: 8 });
          for (let k = 0; k < 3; k++) {
            a.push(k, 0, 0, 1, 0, 0);
            b.push(k + 20, 0, 0, 1, 0, 0);
            ribbon.add(k, 0, 0, k, 1, 0);
          }
        } else if (i === 1) {
          fx.drop(a);
          ribbon.age();
        } else {
          b.numTails = 0;
          ribbon.age();
        }
        return true;
      },
    });
    const [strip, blur] = scene.meshes;
    expect([strip.subMeshes[0].indexCount, blur.subMeshes[0].indexCount]).toEqual([48, 12]);
    for (const mesh of [strip, blur]) {
      expect(mesh.subMeshes[0].getBoundingInfo()).toBe(mesh.getBoundingInfo());
    }
    writes.mockClear();
    tickedLayer.update!(0, 0.04);
    expect([strip.subMeshes[0].indexCount, blur.subMeshes[0].indexCount]).toEqual([24, 6]);
    expect(strip.getVerticesData('position')?.[0]).toBe(22);
    expect(strip.getVerticesData('position')).toHaveLength(4 * 5 * 2 * 4 * 3);
    expect(writes.mock.calls.map(c => c[3])).toEqual([192,128,256, 48,32,64]);
    tickedLayer.update!(0, 0.04);
    expect([strip.isVisible, blur.isVisible]).toEqual([false, false]);
    expect(writes).toHaveBeenCalledTimes(6);
  } finally {
    tickedLayer.reset!();
    writes.mockRestore();
    scene.dispose();
    engine.dispose();
  }
});
