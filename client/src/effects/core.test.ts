import { expect, it, vi } from 'vitest';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine';
import type { Particle } from '@babylonjs/core/Particles/particle';
import { Matrix, Scene, Vector3 } from '../libs/babylon/exports';
import { loadEffectTexture } from '../common/effectTexture';
import { LiveList, darkRibbonSheet, clearTimers, stepClock, delay, emitBurst, particleSystemFor, disposePools, setCardCell, type Card, type ParticleRecipe } from './core';

vi.mock('../common/effectTexture', () => ({ loadEffectTexture: vi.fn(() => new Promise(() => {})) }));
vi.mock('../common/lightModel', () => ({ linearBufferActive: () => false }));
vi.mock('../lighting/director', () => ({ lookDirector: () => undefined }));
vi.mock('../libs/babylon/spriteLinear', () => ({ installSpriteLinearDecode() {} }));
vi.mock('./glow', () => ({disposeEffectGlow() {}}));
vi.mock('./groundFade', () => ({}));

it('uploads only changed UVs, including a new grid and a pooled card reset', () => {
  const size = { width: 128, height: 64 };
  const texture = { isReady: () => true, getBaseSize: () => size };
  const send = vi.fn();
  const card = { material: { diffuseTexture: texture }, metadata: {}, updateVerticesData: send } as unknown as Card;
  const cells = {w:32,h:16,count:8};
  for (let i = 0; i < 10; i++) expect(setCardCell(card, cells, 0)).toBe(true);
  expect(send).toHaveBeenCalledTimes(1);
  size.width = 256;
  setCardCell(card, cells, 0);
  setCardCell(card, cells, 1);
  card.metadata.cellUvs = false;
  setCardCell(card, cells, 1);
  expect(send).toHaveBeenCalledTimes(4);
});

it('coalesces adjacent launches without sharing a direction between particle systems', () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  try {
    const v = Vector3.Zero(), m = Matrix.Identity(), particle = {} as Particle;
    const a: ParticleRecipe = {texture: 'a', colour: [1,1,1], size: 1, life: 2, aimed: true,
      dir1: [0,0,0], dir2: [0,0,0], box: [0,0,0]};
    const b = {...a,texture:'b'};
    const first = particleSystemFor(scene, a), second = particleSystemFor(scene,b);
    const x = new Vector3(3,0,0), z = new Vector3(0,0,4);
    for (let i = 0; i < 3; i++) emitBurst(scene,a,x,2,z);
    emitBurst(scene,a,z,1,x);
    emitBurst(scene,b,z,1,x);
    expect(first.manualEmitCount).toBe(7);
    for (let i = 0; i < 7; i++) {
      first.startPositionFunction(m,v,particle,false);
      expect(v.equals(i < 6 ? x : z)).toBe(true);
      if (!i) second.startPositionFunction(m,v,particle,false);
      first.startDirectionFunction(m,v,particle,false);
      expect(v.equals(i < 6 ? z : x)).toBe(true);
    }
    first.manualEmitCount = 0;
    emitBurst(scene,a,z,1);
    first.startPositionFunction(m,v,particle,false);
    first.startDirectionFunction(m,v,particle,false);
    expect(v.asArray()).toEqual([0,0,0]);
  } finally {
    disposePools();
    scene.dispose();
    engine.dispose();
  }
});

it('keeps same-tick scheduling, cancellation and reset ordering', () => {
  const events: number[] = [];
  const gone = delay(.125, () => events.push(0));
  gone.stop();
  delay(.125, () => events.push(1));
  delay(.125, () => { events.push(2); delay(0, () => events.push(3)); });
  stepClock(.125);
  expect(events).toEqual([2,1]);
  expect(gone.alive).toBe(false);
  stepClock(0);
  expect(events).toEqual([2,1,3]);
  const future = delay(1, () => events.push(4));
  clearTimers();
  expect(future.alive).toBe(false);
});

it('defers new timers when a callback resets the old clock queue', () => {
  const events: string[] = [];
  const stale = delay(0, () => events.push('stale'));
  delay(0, () => {
    clearTimers();
    delay(0, () => events.push('fresh'));
  });
  stepClock(0);
  expect(stale.alive).toBe(false);
  expect(events).toEqual([]);
  stepClock(0);
  expect(events).toEqual(['fresh']);
});

it('stops iteration if release resets the layer', () => {
  const list = new LiveList();
  const release = vi.fn();
  list.push({ update: () => true, release });
  list.push({ update: () => false, release: () => list.clear() });
  list.update(0);
  expect(release).toHaveBeenCalledTimes(1);
  expect(list.size).toBe(0);
});

it('retries failed ribbon sheets and isolates pending loads across scenes', async () => {
  const engine = new NullEngine();
  const a = new Scene(engine), b = new Scene(engine);
  try {
    vi.mocked(loadEffectTexture).mockRejectedValueOnce(new Error('unavailable'));
    const failed = darkRibbonSheet(a, 'sheet');
    await expect(failed).rejects.toThrow('unavailable');
    const next = darkRibbonSheet(a, 'sheet');
    expect(next).not.toBe(failed);
    expect(darkRibbonSheet(a, 'sheet')).toBe(next);
    expect(darkRibbonSheet(b, 'sheet')).not.toBe(next);
  } finally {
    disposePools();
    a.dispose();
    b.dispose();
    engine.dispose();
  }
});
