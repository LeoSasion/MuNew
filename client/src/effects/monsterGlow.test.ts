import { expect, it, vi } from 'vitest';
import { type Color4, type Scene, type Sprite, type Vector3 } from '../libs/babylon/exports';
import type { Entity } from '../ecs/world';
import { glowMonster, monsterGlowLayer } from './monsterGlow';

const { sprites, level, locate } = vi.hoisted(() => ({
  sprites: [] as Sprite[],
  level: vi.fn((_: Scene, colour: Color4) => colour),
  locate: vi.fn((_: Entity, bone: number, local: Vector3, out: Vector3) => out.set(local.x, bone, local.z)),
}));
vi.mock('../common/effectSheets', () => ({
  EffectSheets: class {
    peek(scene: Scene) { return { manager: { scene, sprites } }; }
    clear() {}
  },
}));
vi.mock('./core', () => ({ boneLocalPos: locate, spriteLevel: level, entityGone: () => false }));

it('shares bone reads only among consecutive cards with one offset and samples again on reentry', () => {
  const scene = {getUniqueId: () => sprites.length} as unknown as Scene;
  const modelObject = {OutOfView: false};
  try {
    glowMonster(scene, {modelObject} as unknown as Entity, {
      bones: [3,3,6], locals: [[1,0,0],[2,0,0],[3,0,0]],
      cards: [{tex:'eye',scale:1},{tex:'halo',scale:2}],
    });
    expect(sprites.map(s => s.position.x)).toEqual([1,1,2,2,3,3]);
    expect(locate).toHaveBeenCalledTimes(3);
    expect(level).toHaveBeenCalledOnce();
    modelObject.OutOfView = true;
    monsterGlowLayer.update?.(0,.04);
    expect(locate).toHaveBeenCalledTimes(3);
    modelObject.OutOfView = false;
    monsterGlowLayer.update?.(0,.04);
    expect(locate).toHaveBeenCalledTimes(6);
    expect(level).toHaveBeenCalledTimes(2);
    expect(sprites[0].color).not.toBe(sprites[1].color);
  } finally {
    monsterGlowLayer.reset?.();
  }
});
