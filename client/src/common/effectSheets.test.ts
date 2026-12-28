import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { SpriteManager } from '@babylonjs/core/Sprites/spriteManager';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine';
import { Scene } from '@babylonjs/core/scene';
import { downloadDataFile } from '../libs/mu/dataFolder';
import { glowMonster, monsterGlowLayer } from '../effects/monsterGlow';
import type { Entity } from '../ecs/world';
import { EffectSheets } from './effectSheets';
import { createEffectLight, createMovableFlare, disposeEffectLights } from './effectLights';

vi.mock('../libs/mu/dataFolder', () => ({
  downloadDataFile: vi.fn(async () => new Uint8Array(32)),
  hasDataFile: (file: string) => file !== 'missing',
}));
vi.mock('../effects/core', () => ({
  EFFECT_RENDERING_GROUP: 1,
  keepDepthForEffects: () => {},
  boneLocalPos: () => {},
  entityGone: () => false,
  spriteLevel: (_scene: unknown, color: unknown) => color,
}));
vi.mock('../lighting/director', () => ({ lookDirector: () => null }));

const sheet = { file: 'fixture', size: 64 };
const color = [1, 0.5, 0.25] as const;
const pools = new EffectSheets(8, () => pools.clear());
let scene: Scene;
let engine: NullEngine;

beforeEach(() => {
  engine = new NullEngine();
  scene = new Scene(engine);
  // An empty URL skips image decoding, keeping real Babylon managers and observables.
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('');
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
});

afterEach(() => {
  monsterGlowLayer.reset!();
  pools.clear();
  disposeEffectLights();
  engine.dispose();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

it('shares requests and retires one manager per blend mode', async () => {
  const first = pools.load(scene, 'a', sheet, 'add');
  const same = pools.load(scene, 'a', sheet, 'add');
  const other = pools.load(scene, 'b', sheet, 'subtract');
  expect(await same).toBe(await first);
  expect(await other).not.toBe(await first);
  expect(downloadDataFile).toHaveBeenCalledTimes(1);
  expect(scene.spriteManagers).toHaveLength(2);
  pools.clear();
  pools.clear();
  expect(scene.spriteManagers).toHaveLength(0);
  expect(URL.revokeObjectURL).toHaveBeenCalledTimes(2);
});

it('cannot publish a stale manager after resetting in the same scene', async () => {
  const old = pools.load(scene, 'a', sheet, 'add');
  pools.clear();
  const next = pools.load(scene, 'a', sheet, 'add');
  expect(await old).toBeNull();
  expect(await next).toBe(pools.peek(scene, 'a'));
  expect(scene.spriteManagers).toHaveLength(1);
  scene.dispose();
  expect(pools.peek(scene, 'a')).toBeUndefined();
  expect(URL.revokeObjectURL).toHaveBeenCalledTimes(1);
});

it('retires the old scene and ignores downloads completing after disposal', async () => {
  const other = new Scene(engine);
  await pools.load(scene, 'a', sheet, 'add');
  const pending = pools.load(other, 'a', sheet, 'add');
  expect(scene.spriteManagers).toHaveLength(0);
  other.dispose();
  expect(await pending).toBeNull();
  expect(URL.createObjectURL).toHaveBeenCalledTimes(1);
});

it('skips unavailable files and retries transient failures', async () => {
  expect(await pools.load(scene, 'a', { ...sheet, file: 'missing' }, 'add')).toBeNull();
  expect(downloadDataFile).not.toHaveBeenCalled();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.mocked(downloadDataFile).mockRejectedValueOnce(new Error('offline'));
  expect(await pools.load(scene, 'a', sheet, 'add')).toBeNull();
  expect(await pools.load(scene, 'a', sheet, 'add')).not.toBeNull();
  expect(downloadDataFile).toHaveBeenCalledTimes(2);
});

it('shares a pulse observer, keeps movable flares independent and releases on reset', async () => {
  const pulse = { speed: 0.02, base: 0.2, amount: 0.3 };
  vi.spyOn(engine, 'getDeltaTime').mockReturnValue(20);
  const before = vi.spyOn(scene.onBeforeRenderObservable, 'add');
  const lights = await Promise.all(Array.from({ length: 32 }, () =>
    createEffectLight(scene, { scale: 1, color, pulse }, { x: 1, y: 2, z: 3 }, 2)
  ));
  const flare = await createMovableFlare(scene, 0.5, color);
  flare!.setLuminosity(0.5);
  expect(before).toHaveBeenCalledTimes(1);
  scene.onBeforeRenderObservable.notifyObservers(scene);
  const sprites = scene.spriteManagers![0].sprites;
  expect(sprites).toHaveLength(33);
  expect(sprites[0].color.r).toBeCloseTo((Math.sin(0.4) + 1) * 0.3 + 0.2);
  expect(sprites[0].width).toBe(1.28);
  expect(sprites[32].color.r).toBe(0.5);
  for (const light of lights) light!.dispose();
  expect(sprites).toHaveLength(1);
  disposeEffectLights();
  flare!.dispose();
  expect(scene.spriteManagers).toHaveLength(0);
  expect(URL.revokeObjectURL).toHaveBeenCalledTimes(1);
});

it('keeps the monster glow aspect ratio, fog, blend and group independent', async () => {
  glowMonster(scene, {} as Entity, {
    bones: [1, 2], cards: [{ tex: 'bar', scale: 2, blend: 'subtract' }],
  });
  await vi.waitFor(() => expect(scene.spriteManagers).toHaveLength(1));
  monsterGlowLayer.update!(0, 1 / 60);
  const manager = scene.spriteManagers![0];
  if (!(manager instanceof SpriteManager)) throw new Error('Expected a sprite manager');
  expect([manager.cellWidth, manager.cellHeight]).toEqual([128, 16]);
  expect(manager.renderingGroupId).toBe(0);
  expect(manager.fogEnabled).toBe(false);
  expect(manager.blendMode).toBe(3);
  expect(manager.sprites).toHaveLength(2);
  expect(manager.sprites[0].width).toBe(2.56);
  expect(manager.sprites[0].height).toBe(0.32);
  monsterGlowLayer.reset!();
  expect(scene.spriteManagers).toHaveLength(0);
});
