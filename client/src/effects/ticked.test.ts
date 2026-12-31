import { expect, it, vi } from 'vitest';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine';
import { Scene, Vector3 } from '../libs/babylon/exports';
import { tickedLayer, type TailStrip, type Ribbon } from './ticked';

vi.mock('../store', () => ({}));
vi.mock('../common/moveTargetEffect', () => ({}));
const glowing = new Set<unknown>();
vi.mock('./glow', () => ({
  addEffectGlow(_: Scene, mesh: unknown) { glowing.add(mesh); },
  dropEffectGlow(mesh: unknown) { glowing.delete(mesh); },
  releaseEffectGlow(mesh: unknown) { glowing.delete(mesh); },
}));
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
    expect(Array.from(strip.getIndices()!.slice(0, 12))).toEqual([0, 1, 2, 0, 2, 3, 4, 5, 6, 4, 6, 7]);
    expect(Array.from(blur.getIndices()!.slice(0, 12))).toEqual([0, 1, 3, 0, 3, 2, 2, 3, 5, 2, 5, 4]);
    expect(writes.mock.calls.slice(-3).map(c => c[3])).toEqual([72, 48, 96]);
    expect(Array.from(blur.getVerticesData('position')!.slice(0, 18))).toEqual([
      2, 0, 0, 2, 1, 0, 1, 0, 0, 1, 1, 0, 0, 0, 0, 0, 1, 0,
    ]);
    expect(Array.from(blur.getVerticesData('uv')!.slice(0, 12))).toEqual([
      0, 1, 0, 0, 1 / 3, 1, 1 / 3, 0, 2 / 3, 1, 2 / 3, 0,
    ].map(Math.fround));
    expect(Array.from(blur.getVerticesData('color')!.slice(0, 24))).toEqual(
      [1, 2 / 3, 1 / 3].flatMap(l => [l, l, l, 1, l, l, l, 1]).map(Math.fround)
    );
    for (const mesh of [strip, blur]) {
      expect(mesh.subMeshes[0].getBoundingInfo()).toBe(mesh.getBoundingInfo());
    }
    writes.mockClear();
    tickedLayer.update!(0, 0.04);
    expect([strip.subMeshes[0].indexCount, blur.subMeshes[0].indexCount]).toEqual([24, 6]);
    expect(strip.getVerticesData('position')?.[0]).toBe(22);
    expect(strip.getVerticesData('position')).toHaveLength(4 * 5 * 2 * 4 * 3);
    // Age doubles the newest pair and trims the oldest samples.
    expect(Array.from(blur.getVerticesData('position')!.slice(0, 12))).toEqual([
      2, 0, 0, 2, 1, 0, 2, 0, 0, 2, 1, 0,
    ]);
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

it('keeps the most recent pairs at the ribbon cap and updates the ramp when they age', () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  let ribbon: Ribbon;
  try {
    tickedLayer.spawn(scene, Vector3.Zero(), {
      tick(fx, i) {
        if (!i) {
          ribbon = fx.ribbon({ texture: 'test', maxSamples: 5 });
          for (let k = 0; k < 7; k++) ribbon.add(k, 1, 2, -k, 3, 4);
        } else {
          ribbon.age();
          ribbon.light = 1.25;
        }
        return true;
      },
    });
    const [blur] = scene.meshes;
    const pairs = (xs: number[]) => xs.flatMap(x => [x, 1, 2, -x, 3, 4]);
    expect(blur.subMeshes[0].indexCount).toBe(18);
    expect(Array.from(blur.getVerticesData('position')!.slice(0, 24))).toEqual(pairs([6, 5, 4, 3]));
    tickedLayer.update!(0, 0.04);
    expect(blur.subMeshes[0].indexCount).toBe(12);
    expect(Array.from(blur.getVerticesData('position')!.slice(0, 18))).toEqual(pairs([6, 6, 5]));
    expect(Array.from(blur.getVerticesData('color')!.slice(0, 24))).toEqual(
      [1, 2.5 / 3, 1.25 / 3].flatMap(l => [l, l, l, 1, l, l, l, 1]).map(Math.fround)
    );
  } finally {
    tickedLayer.reset!();
    scene.dispose();
    engine.dispose();
  }
});

it('removes pooled batches from the glow pass and skips disposed meshes on reuse', () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const opts = { texture: 'short', maxTails: 6, batch: 1 };
  try {
    tickedLayer.spawn(scene, Vector3.Zero(), {
      tick(fx) {
        const strip = fx.strip(opts);
        const mesh = scene.meshes[0];
        expect(glowing.has(mesh)).toBe(true);
        fx.drop(strip);
        expect(glowing.size).toBe(0);
        const again = fx.strip(opts);
        expect(again).toBe(strip);
        expect(glowing.has(mesh)).toBe(true);
        fx.drop(again);
        mesh.dispose();
        expect(fx.strip(opts)).not.toBe(strip);
        expect(glowing.has(mesh)).toBe(false);
        expect(glowing.size).toBe(1);
        return true;
      },
    });
  } finally {
    tickedLayer.reset!();
    scene.dispose();
    engine.dispose();
  }
  expect(glowing.size).toBe(0);
});
