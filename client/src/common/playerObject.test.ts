import { beforeEach, expect, it, vi } from 'vitest';
import type { Item } from '../ecs/world';
import type { ItemVisualTier } from './itemVisualTier';
import type { LoadedModel } from './modelLoader';
import { PlayerObject } from './playerObject';

const { load, release, glow, lava } = vi.hoisted(() => ({
  load: vi.fn(), release: vi.fn(), glow: vi.fn(), lava: vi.fn(),
}));
vi.mock('./modelLoader', () => ({ loadGLTF: load }));
vi.mock('./modelObject', () => ({ ModelObject: class { async init() {} }, disposeGltf: release }));
vi.mock('./darkSoulGear', () => ({ wearDarkSoulLava: lava, syncDarkSoulPlume: vi.fn() }));
vi.mock('../scenes/sceneLook', () => ({ requestGlowProbe: glow }));
vi.mock('../store', () => ({ Store: { world: {} } }));
vi.mock('./pets', () => ({
  IMP_BONE: 34, petSpec: (pet: unknown) => pet && { kind: 'imp', model: 'Player/Helper02.glb' },
}));
vi.mock('./boneLink', () => ({ angleLinkMatrix: () => null }));
vi.mock('../libs/babylon/exports', () => ({}));
vi.mock('./types', () => ({}));
vi.mock('./objects/enum', () => ({}));
vi.mock('../ecs/world', () => ({}));
vi.mock('./wingObject', () => ({}));
vi.mock('./wings', () => ({}));
vi.mock('./itemsDatabase', () => ({}));
vi.mock('./itemVisualTier', () => ({}));
vi.mock('./weaponAttachment', () => ({}));
vi.mock('./dropModelProxy', () => ({}));
vi.mock('./weaponClass', () => ({}));
vi.mock('./characterStats', () => ({}));
vi.mock('./mapPlayerNetClassToModelClass', () => ({}));
vi.mock('./playSpeed', () => ({}));

function clone() {
  return { mesh: { isDisposed: () => false }, skeleton: {}, animationGroups: [] };
}

beforeEach(() => {
  load.mockReset().mockImplementation(async () => clone());
  release.mockClear();
  glow.mockClear();
  lava.mockReset().mockReturnValue(false);
});

function fixture() {
  const player = Object.create(PlayerObject.prototype) as PlayerObject;
  const socket = (linked = true) => ({
    Parent: player, LinkParent: linked, ParentBoneLink: linked ? -1 : 34,
    loadSeq: 0, Ready: false, gltf: null as LoadedModel | null,
    setBoneLink() {},
    load(model: LoadedModel) { this.gltf = model; this.Ready = true; },
    Unload() { this.gltf = null; this.Ready = false; this.loadSeq++; },
    getMeshes() { return [this.gltf!.mesh]; },
  });
  Object.assign(player, {
    PartsPending: 0, gltf: clone(), IsInteractable: true,
    HelmMask: socket(), Armor: socket(), Pants: socket(), Gloves: socket(), Boots: socket(),
    Weapon1: socket(false), Wings: socket(false), Pet: socket(false),
  });
  return player;
}

it('reapplies effects and picking without cloning unchanged armour', async () => {
  const p = fixture();
  const slots = [p.HelmMask, p.Armor, p.Pants, p.Gloves, p.Boots];
  const wear = (tier?: ItemVisualTier) => Promise.all(slots.map((slot, i) =>
    p.loadPartAsync('Player/', slot, i + '.glb', tier ? 13 : 0, !!tier, tier)));
  await wear();
  const first = p.Armor.gltf!;
  p.IsInteractable = false;
  const tier = { active: true } as ItemVisualTier;
  await wear(tier);
  expect(p.Armor.gltf).toBe(first);
  expect(first.mesh.isPickable).toBe(false);
  expect(first.mesh.metadata).toEqual({ itemLvl: 13, isExcellent: true, itemTier: tier, timeOffset: 0 });
  expect(glow).toHaveBeenCalledTimes(5);
  await wear();
  expect(first.mesh.metadata.itemTier).toBeNull();
  expect(load).toHaveBeenCalledTimes(5);
  expect(release).not.toHaveBeenCalled();
});

it('marks only an installed armour clone and probes its glow at +0', async () => {
  const p = fixture();
  lava.mockReturnValueOnce(true);
  await p.loadPartAsync('Player/', p.Armor, 'ArmorMale23.glb', 0);
  const first = p.Armor.gltf!;
  expect(lava).toHaveBeenCalledWith(first.mesh, 'Player/ArmorMale23.glb');
  expect(glow).toHaveBeenCalledTimes(1);
  await p.loadPartAsync('Player/', p.Armor, 'ArmorMale23.glb', 1);
  await p.loadPartAsync('Item/', p.Weapon1, 'other.glb');
  expect(lava).toHaveBeenCalledTimes(1);
  expect(p.Armor.gltf).toBe(first);
});

it('reloads after unload, rig or path changes and keeps attachments independent', async () => {
  const p = fixture();
  const wear = (dir = 'Player/') => p.loadPartAsync(dir, p.Armor, 'a.glb');
  await wear();
  p.Armor.Unload();
  await wear();
  Object.assign(p, { gltf: clone() });
  await wear();
  await wear('Item/');
  expect(load).toHaveBeenCalledTimes(4);
  for (const part of [p.Weapon1, p.Wings]) {
    await p.loadPartAsync('Item/', part, 'a.glb');
    await p.loadPartAsync('Item/', part, 'a.glb');
  }
  expect(load).toHaveBeenCalledTimes(8);
  expect(p.Weapon1.gltf).not.toBe(p.Wings.gltf);
});

it('a cache hit supersedes an in-flight change and releases only its late clone', async () => {
  const p = fixture();
  const wear = (file: string) => p.loadPartAsync('Player/', p.Armor, file);
  await wear('a.glb');
  const first = p.Armor.gltf, late = clone();
  let finish!: (model: unknown) => void;
  load.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  const pending = wear('b.glb');
  await wear('a.glb');
  expect(p.PartsPending).toBe(1);
  finish(late);
  await pending;
  expect(p.Armor.gltf).toBe(first);
  expect(p.PartsPending).toBe(0);
  expect(release).toHaveBeenCalledTimes(1);
  expect(release.mock.calls[0]![0]).toBe(late);
  expect(lava).toHaveBeenCalledTimes(1);
});

it('releases an imp removed during load and balances failed armour loads', async () => {
  const p = fixture();
  const late = clone();
  load.mockResolvedValueOnce(late);
  const pending = p.setBodyPetAsync({} as Item);
  await p.setBodyPetAsync(null);
  await pending;
  expect(p.Pet.gltf).toBeNull();
  expect(release).toHaveBeenCalledTimes(1);
  expect(release.mock.calls[0]![0]).toBe(late);
  load.mockRejectedValueOnce(new Error('offline'));
  await expect(p.loadPartAsync('Player/', p.Gloves, 'b.glb')).rejects.toThrow('offline');
  expect(p.PartsPending).toBe(0);
});

it('tracks the actual auto-started rest clip even on a player rig reload', async () => {
  const seen: number[] = [];
  const player = Object.create(PlayerObject.prototype) as PlayerObject;
  Object.assign(player, {
    CurrentAction: 99,
    load() { seen.push(player.CurrentAction); },
    async updateBodyPartClassesAsync() {},
  });
  await player.init({} as never, {} as never);
  expect(seen).toEqual([0]);
  expect(player.Ready).toBe(true);
});
