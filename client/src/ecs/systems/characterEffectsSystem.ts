import type { Entity, ISystemFactory } from '../world';
import { GameOptions } from '../../common/gameOptions';
import { lighting } from '../../lighting';
import { characterLightFor } from '../../lighting/characters';
import type { EffectHandle } from '../../effects';
import { glowMonster, monsterGlowFor } from '../../effects/monsterGlow';
import { monsterVisualFor, visualMonster } from '../../effects/monsterVisuals';

const alive = (h: EffectHandle) => h.alive;

// One post-animation pass. Floor lights, bone glows and body effects have
// independent lifetimes. Dead handles are rebuilt after a map change.
export const CharacterEffectsSystem: ISystemFactory = world => {
  const characters = world.with('npcType', 'modelObject', 'transform');
  const skinned = world.with('skin', 'modelObject', 'transform');
  const glows = new Map<Entity, EffectHandle[]>();
  const bodies = new Map<Entity, EffectHandle>();

  function stopGlow(e: Entity) {
    const parts = glows.get(e);
    if (!parts) return;
    for (const h of parts) h.stop();
    glows.delete(e);
  }

  function stopBody(e: Entity) {
    bodies.get(e)?.stop();
    bodies.delete(e);
  }

  characters.onEntityRemoved.subscribe(e => {
    lighting.snuffCharacter(e);
    stopGlow(e);
    stopBody(e);
  });
  skinned.onEntityRemoved.subscribe(stopBody);

  function body(e: Entity, type: number, on: boolean) {
    const row = monsterVisualFor(type);
    if (!row) return;
    if (!on || e.objOutOfScope) return stopBody(e);
    if (bodies.get(e)?.alive || !e.modelObject?.Ready || !e.modelObject.gltf?.skeleton) return;
    bodies.set(e, visualMonster(world.scene, e, row));
  }

  return {
    update() {
      const on = GameOptions.monsterEffects;
      for (const e of characters) {
        const type = e.npcType;
        if (characterLightFor(type)) {
          if (e.dying) lighting.snuffCharacter(e);
          else if (!lighting.characterIsLit(e) && e.modelObject.Ready) lighting.lightCharacter(world.scene, e);
        }
        const parts = monsterGlowFor(type);
        if (parts) {
          if (e.dying) stopGlow(e);
          else if (!e.objOutOfScope && !glows.get(e)?.some(alive) && e.modelObject.Ready && e.modelObject.gltf?.skeleton) {
            glows.set(e, parts.map(part => glowMonster(world.scene, e, part)));
          }
        }
        body(e, type, on);
      }
      // A skinned NPC has already used its npcType above.
      for (const e of skinned) if (e.npcType === undefined) body(e, e.skin, on);
    },
  };
};
