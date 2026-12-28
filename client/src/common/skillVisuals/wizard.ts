import { combat } from '../../combat';
import { novaStageOf } from '../../combat/novaCharge';
import type { Entity } from '../../ecs/world';
import { effects, type EffectHandle } from '../../effects';
import type { AuraOptions, SpearJoints, BoneGlow } from '../../effects/aura';
import {
  followEntity, fxNow, delay, entityGone, entityPos, entityYaw, lerp, bonePos, emitBurst, type PointSource,
  type ParticleRecipe, type RGB,
} from '../../effects/core';
import { spawnModel, type ModelHandle } from '../../effects/model';
import type { ParticlesOptions } from '../../effects/particles';
import type { ProjectileHead } from '../../effects/projectile';
import {
  RGBS, TEX, ENERGY_CHIPS, MODEL, FIRE_SPARKS, POISON_SMOKE, FIRE_BALL_TRAIL, ICE_SMOKE, ICE_SHARD_SMOKE,
  EXPLOSION_CELLS, POISON_MIST, POISON_BUBBLES, FIRE_BALL_EMBERS, METEOR_BLAST, METEOR_DUST, FIRE_PUFF, ICE_MIST,
  FROST_GLINTS, POWER_WAVE_SMOKE, ENERGY_BALL_POP, ENERGY_BALL_STAR, ENERGY_BALL_CORE, LANCE_PUFF,
  POWER_WAVE_SKIM, POWER_WAVE_GLINTS, ENERGY_BALL_GLOW, ENERGY_BALL_WAKE, ENERGY_BALL_BURST, LANCE_SPARKS,
  LANCE_STRIKE, DUST, HIT_SPARKS, BODY_SMOKE, SMOKE, SOUL_MOTES,
} from '../../effects/recipes';
import type { RingOptions } from '../../effects/ring';
import type { SwarmSpirit } from '../../effects/spiritSwarm';
import { Vector3, type Scene } from '../../libs/babylon/exports';
import { lighting } from '../../lighting';
import { playSfx, COMBAT_BUS } from '../../sound';
import { playCombat, stopCombat } from '../../sound/combat';
import type { Sounds } from '../../sound/recipes';
import { PlayerAction } from '../objects/enum';
import { storeRef } from '../storeRef';
import { TW_NOMOVE, TW_NOGROUND, TW_WATER } from '../terrain/consts';
import { critPulse } from './darkLord';
import { coldIce } from './knight';
import {
  weaponBone, IMPACT_HEIGHT, ticks, cm, arcHit, seq, firePillars, scorch, burn, atCaster, SPIRIT_WAVE, facing,
  SPIRIT_COUNT, SPIRIT_REACH, SPIRIT_ORBIT_MIN, SPIRIT_ORBIT_MAX, SPIRIT_ORBIT_TURN, SPIRIT_ORBIT_SPEED,
  SPIRIT_SPEED, SPIRIT_SMOKE, SPIRIT_SWARM, SPIRIT_WAVE_GAP, SHROUD_OWN, SHROUD_OTHERS, bodyFire,
  HELLFIRE_TOUCHDOWN, after, model, stones, particles, TICK, perTick, FIRE_BLEND_MESH, explosion, toward, sprite,
  ring, hitSparks, forwardOf, rad, deg, humTurn, groundAt, lightFollow, repeat, lightAt, CAST_HEIGHT,
  type SkillVisual, type Step, type SkillContext,
} from './shared';

// ---- dw1 steps --------------------------------------------------------------------

/**
 * A spell's impact runs when `AttackTime`, set to 1 by its packet, reaches `g_iLimitAttackTime` 15
 * (ZzzCharacter.cpp:4132-4145, WSclient.cpp:4276-4304): 14 ticks later, for the hero too.
 */
const DW1_RELEASE = ticks(14);

/** `step` at the release, on the target's feet as they are then (`to->Position`); nothing if the caster has gone. */
const atRelease = (step: Step): Step => (at, c) => {
  const feet = at.clone();
  feet.y -= IMPACT_HEIGHT;
  delay(DW1_RELEASE, () => {
    if (entityGone(c.caster)) return;
    if (c.target && !entityGone(c.target)) entityPos(c.target, 0, feet);
    step(feet, c);
  });
};

/** The skill's `PlayBuffer` at its release, heard from the caster. */
const releaseSound = (key: Sounds): Step => (_at, c) => {
  if (c.caster.transform) playCombat(key, c.caster.transform.pos);
};

/** A value re-rolled once a tick, `min + k * step` for k in 0..steps-1 (`(rand() % 4 + 4) * 0.1`). */
function perTickRoll(min: number, steps: number, step: number): (t: number) => number {
  let tick = -1;
  let v = min;
  return t => {
    const n = Math.floor(t / TICK);
    if (n !== tick) {
      tick = n;
      v = min + Math.floor(Math.random() * steps) * step;
    }
    return v;
  };
}

/**
 * 1 Poison (ZzzCharacter.cpp:4992-5005): MODEL_POISON at the target's feet, facing as the caster does, only
 * when a player casts it (LT 40, BlendMesh 1, both meshes fading over the last 10 ticks through
 * `BlendMeshLight = Alpha = LT/10`, MoveHandlers.cpp:2742-2752); 10 BITMAP_SMOKE sub1 for anyone; SOUND_HEART.
 * The model is terrain-lit in the original (its Light is the caster's offset); white stands in.
 */
const poisonCloud = (extra?: Step): Step =>
  atRelease((feet, c) => {
    if (c.caster.charAppearance) {
      effects.spawn('model', c.scene, feet, { model: MODEL.poison, seconds: ticks(40), scale: 1, colour: RGBS.white, blendMesh: 1, yaw: entityYaw(c.caster), loop: false, fadeTail: 0.25 });
    }
    particles({ recipe: POISON_SMOKE, count: 10, height: 0.64 })(feet, c);
    releaseSound('Sound/pHeartBeat')(feet, c);
    lighting.skillLand(c.scene, 1, feet);
    extra?.(feet, c);
  });

/** MODEL_STONE1 / 2, rolled per chip: opaque fire02 lava thrown out and bouncing (debris.ts; MuOnlineClient ZzzEffect.cpp:10956-11060). */
const lavaChips = (n: number): Step => (at, c) => {
  for (let i = 0; i < n; i++) effects.spawn('debris', c.scene, at, { model: Math.random() < 0.5 ? MODEL.stone : MODEL.stone2, count: 1, colour: RGBS.white, blendMesh: -1 });
};

/** What the graded tiers add to a MODEL_FIRE in flight: a glow card on the ball and embers shed along the path. */
interface FireBallLook {
  glow?: ProjectileHead;
  embers?: ParticleRecipe;
}

/** Embers a second off a flying ball (FIRE_BALL_EMBERS). */
const FIRE_BALL_EMBER_RATE = 40;

/**
 * MODEL_FIRE in flight: the lava core, its fire01 tail at `BlendMeshLight` `tail`, a BITMAP_FIRE sub5 a tick
 * and the red light riding it (ZzzEffect.cpp:7931-7959). The light dies with the ball. `hitTest` ends the
 * flight early (CheckTargetRange); `done` gets where the ball died.
 */
function fireBallFlight(
  c: SkillContext,
  skill: number,
  from: Vector3,
  to: Vector3,
  o: { scale: number; tail: number | ((t: number) => number); alongPath: boolean } & FireBallLook,
  done: (at: Vector3) => void,
  hitTest?: (p: Vector3) => boolean
): void {
  const head = from.clone();
  const light = lighting.skillLand(c.scene, skill, from, out => {
    out.x = head.x;
    out.y = head.y;
    out.z = head.z;
  });
  let hit = false;
  let flying = true;
  let handle: EffectHandle | null = null;
  handle = effects.spawn('projectile', c.scene, from, {
    to,
    speed: perTick(50),
    head: o.glow,
    model: { model: MODEL.fire, colour: RGBS.white, scale: o.scale, blendMesh: FIRE_BLEND_MESH, blendLight: o.tail, alongPath: o.alongPath },
    trail: { recipe: FIRE_BALL_TRAIL, rate: 25 },
    trace: p => {
      head.copyFrom(p);
      if (!hit && handle && hitTest?.(p)) {
        hit = true;
        handle.stop();
      }
    },
    onArrive: p => {
      flying = false;
      light?.dispose();
      if (!hitTest) done(p);
    },
    onLost: () => {
      flying = false;
      light?.dispose();
      if (hit) done(head.clone());
    },
  });
  if (o.embers) {
    effects.spawn('particles', c.scene, from, { recipe: o.embers, rate: FIRE_BALL_EMBER_RATE, seconds: ticks(60), follow: out => out.copyFrom(head), until: () => !flying });
  }
}

/**
 * 2 Meteorite (ZzzCharacter.cpp:5007-5010): MODEL_FIRE sub0 from 130-161 cm along +x and 400 cm over the
 * target's feet, Scale 1.0-1.7, falling 50 cm a tick tilted 20 deg back onto them (ZzzEffect.cpp:2546-2556),
 * the tail flickering at 0.4-0.7. On the ground (:7808-7858) `landing` runs at the feet.
 */
const meteor = (landing: Step, look?: FireBallLook): Step =>
  atRelease((feet, c) => {
    releaseSound('Sound/eMeteorite')(feet, c);
    const from = new Vector3(feet.x + cm(130 + Math.random() * 32), feet.y + cm(400), feet.z);
    fireBallFlight(c, 2, from, feet, { scale: 1 + Math.random() * 0.7, tail: perTickRoll(0.4, 4, 0.1), alongPath: true, ...look }, p => landing(p, c));
  });

/** The meteor's landing: 6 chips and one untinted BITMAP_EXPLOTION 80 cm up, which plays SOUND_EXPLOTION01 (ZzzEffectParticle.cpp:2466-2485). */
const meteorLanding = (tint: RGB = RGBS.white): Step => (p, c) => {
  explosion(tint)(new Vector3(p.x, p.y + cm(80), p.z), c);
  lavaChips(6)(p, c);
  playCombat('Sound/eExplosion', p);
};

/**
 * 4 Fire Ball (ZzzCharacter.cpp:5031-5034): MODEL_FIRE sub1 from the caster's feet +120 cm along the bearing
 * to the target at the release, 50 cm a tick for LT 60, no homing, Scale 0.8-1.1, the tail at
 * BlendMeshLight 0 (ZzzEffect.cpp:2640-2645, :7931-7936). Within 100 cm (2D) of the live target it dies and
 * `arrive` runs at the ball (CheckTargetRange, ZzzEffect.cpp:244-282); a ball whose target is gone flies on.
 */
const fireBall = (arrive: Step, look?: FireBallLook & { tailRoll?: readonly [number, number, number] }): Step => (at, c) => {
  delay(DW1_RELEASE, () => {
    if (entityGone(c.caster)) return;
    releaseSound('Sound/eMeteorite')(at, c);
    const from = entityPos(c.caster, cm(120), new Vector3());
    const target = c.target && !entityGone(c.target) ? c.target : null;
    const dir = target ? toward(from, entityPos(target, 0, new Vector3())) : facing(c);
    const to = from.add(dir.scale(ticks(60) * perTick(50)));
    const probe = new Vector3();
    const near = (p: Vector3): boolean => {
      if (!target || entityGone(target)) return false;
      entityPos(target, 0, probe);
      return (p.x - probe.x) ** 2 + (p.z - probe.z) ** 2 <= 1;
    };
    const tail = look?.tailRoll ? perTickRoll(...look.tailRoll) : 0;
    fireBallFlight(c, 4, from, to, { scale: 0.8 + Math.random() * 0.3, tail, alongPath: tail !== 0, glow: look?.glow, embers: look?.embers }, p => arrive(p, c), near);
  });
};

/**
 * 7 Ice (ZzzCharacter.cpp:4955-4969): MODEL_ICE at the target's feet, Scale 0.8, Light (1, 1, 1), its only
 * mesh the additive blend mesh, clip at 1 key a tick held at key 5; from then a BITMAP_SMOKE one tick in two,
 * and it pops out when `Alpha -= 0.05` crosses 0, about 25 ticks in (ZzzEffect.cpp:2187-2195, :7637-7661).
 * 5 MODEL_ICE_SMALL thrown from 50 cm up at BlendMeshLight 0.3 (ZzzEffect.cpp:2719-2790). SOUND_ICE.
 */
const iceCrystal = (extra?: Step): Step =>
  atRelease((feet, c) => {
    effects.spawn('model', c.scene, feet, { model: MODEL.ice, seconds: ticks(25), scale: 0.8, colour: RGBS.white, yaw: entityYaw(c.caster), keysPerTick: 1, playTo: 5, fadeTail: 0.04 });
    const smokeAt = feet.clone();
    delay(ticks(5), () => effects.spawn('particles', c.scene, smokeAt, { recipe: ICE_SMOKE, rate: 12.5, seconds: ticks(20), height: 0.955 }));
    effects.spawn('debris', c.scene, feet, { model: MODEL.ice2, count: 5, colour: [0.3, 0.3, 0.3], liftCm: 50, puff: ICE_SHARD_SMOKE });
    releaseSound('Sound/sIce')(feet, c);
    lighting.skillLand(c.scene, 7, feet);
    extra?.(feet, c);
  });

/** Explotion01 through its cells, faded inside each cell (effects/softEdge.ts): its grey ground showed as a square on the graded tiers. */
const softExplosion = (colour: RGB, scale = 1): Step =>
  sprite({ texture: TEX.explosion, colour, size: cm(256) * scale, seconds: ticks(20), cells: EXPLOSION_CELLS, fadeTail: 0.25, soft: true });

/** A soft glow laid on the ground under an effect, its contact with the ground (ring layer, flare01). */
const groundFlare = (colour: RGB, scale: number, seconds: number): Step =>
  ring({ texture: TEX.flare, colour, scale, seconds, growFrom: 0.6, fadeTail: 0.6 });

/** One of the row's `bodies` lights (lighting/skills.ts), standing at `at`. */
const placeBodyLight = (skill: number, body: string): Step => (at, c) => {
  const x = at.x;
  const y = at.y;
  const z = at.z;
  lighting.skillBody(c.scene, skill, body, out => {
    out.x = x;
    out.y = y;
    out.z = z;
  });
};

/** Poison on the graded tiers: the same cloud over a venom glow on the ground, a low green haze and bubbles rising through it. */
const poisonImproved: Step = seq(
  groundFlare([0.2, 0.75, 0.4], 2.4, ticks(40)),
  particles({ recipe: POISON_MIST, count: 8, height: 0.1 }),
  particles({ recipe: POISON_BUBBLES, rate: 14, seconds: ticks(34), height: 0.3 })
);

/** The meteor's glow card and embers in flight. */
const METEOR_LOOK: FireBallLook = { glow: { texture: TEX.flare, colour: [1, 0.45, 0.12], size: 1.5, spin: 3 }, embers: FIRE_BALL_EMBERS };

/**
 * The meteor landing on the graded tiers: the same explosion 80 cm up (warm, soft-edged) and 6 chips, over a
 * white-hot flash, a shock ring and a glowing crater, a flat roll of fire, sparks and the dust it throws up.
 */
const meteorImpact: Step = (p, c) => {
  const up = new Vector3(p.x, p.y + cm(80), p.z);
  softExplosion([0.95, 0.55, 0.25])(up, c);
  sprite({ texture: TEX.flare, colour: [1, 0.72, 0.45], size: 1.4, seconds: 0.25, growFrom: 0.5, grow: 1.4, fadeTail: 0.7 })(up, c);
  ring({ texture: TEX.shockwave, colour: [1, 0.5, 0.15], scale: 1.2, grow: 2.4, growFrom: 0.4, seconds: 0.45, fadeTail: 0.7 })(p, c);
  groundFlare([1, 0.32, 0.06], 2.2, 1.4)(p, c);
  particles({ recipe: METEOR_BLAST, count: 10, height: 0.15 })(p, c);
  particles({ recipe: FIRE_SPARKS, count: 18, height: 0.3 })(p, c);
  particles({ recipe: METEOR_DUST, count: 8, height: 0.1 })(p, c);
  lavaChips(6)(p, c);
  playCombat('Sound/eExplosion', p);
  placeBodyLight(2, 'impact')(p, c);
  placeBodyLight(2, 'crater')(p, c);
  scorch(1.2)(p, c);
  burn(1.2)(p, c);
};

/** Fire Ball on the graded tiers: the lava core under a glow card, its tail flickering low, shedding embers. */
const FIRE_BALL_LOOK = {
  glow: { texture: TEX.flare, colour: [1, 0.4, 0.1] as RGB, size: 0.9, spin: 3 },
  embers: FIRE_BALL_EMBERS,
  tailRoll: [0.3, 3, 0.1] as const,
};

/** Fire Ball's hit on the graded tiers: the same 2 chips from the ball, with a small burst, sparks and a flame puff. */
const fireBallImpact: Step = seq(
  softExplosion([1, 0.55, 0.2], 0.45),
  hitSparks(FIRE_SPARKS, 12),
  particles({ recipe: FIRE_PUFF, count: 4 }),
  lavaChips(2),
  placeBodyLight(4, 'hit'),
  scorch(0.6),
  burn(0.6)
);

/** Ice on the graded tiers: the same crystal over a frost ring and glow on the ground, cold mist rolling out and glints. */
const iceImproved: Step = seq(
  ring({ texture: TEX.shockwave, colour: [0.45, 0.7, 1], scale: 0.8, grow: 2.6, growFrom: 0.4, seconds: 0.4, fadeTail: 0.7 }),
  groundFlare([0.35, 0.6, 1], 2, ticks(25)),
  particles({ recipe: ICE_MIST, count: 8, height: 0.08 }),
  after(ticks(3), particles({ recipe: FROST_GLINTS, rate: 20, seconds: ticks(20), height: 0.6 }))
);

/** The caster's bearing to the target at the release (`CreateAngle2D`, ZzzCharacter.cpp:4888-4890), else its facing. */
function bearing(c: SkillContext, from: Vector3): number {
  if (!c.target || entityGone(c.target)) return entityYaw(c.caster);
  const to = entityPos(c.target, 0, new Vector3());
  const dx = to.x - from.x;
  const dz = to.z - from.z;
  return dx * dx + dz * dz > 1e-6 ? Math.atan2(dx, -dz) : entityYaw(c.caster);
}

/** A monster caster's number, or -1 for a character. */
const monsterOf = (e: Entity): number => (e.charAppearance ? -1 : (e.npcType ?? -1));

/** MODEL_ICE_QUEEN throws two more Power Waves at +-10 deg (ZzzCharacter.cpp:5045-5052). */
const ICE_QUEEN = 25;
const POWER_WAVE_TICKS = 20;

/** MODEL_MAGIC2's `BlendMeshLight = LifeTime * 0.1` (MoveHandlers.cpp:3351): 2.0 falling, drawn clamped at 1. */
const powerWaveLight = (t: number): number => Math.min(1, (POWER_WAVE_TICKS - Math.floor(t / TICK)) * 0.1);

/**
 * One MODEL_MAGIC2 (ZzzEffect.cpp:1991-1998): from the caster's feet along `yaw` at 60 cm a tick for its
 * 20 ticks at a constant height, through the target and past it, Scale 0.9. Its one mesh is the blend mesh,
 * the magic_g sheet scrolling +0.2 U a tick; 4 BITMAP_SMOKE sub3 a tick and the light at its foot
 * (MoveHandlers.cpp:3346-3361). Terrain-lit in the original; white stands in.
 */
function powerWaveSheet(c: SkillContext, feet: Vector3, yaw: number, look?: WaveLook): void {
  const f = forwardOf(yaw);
  const speed = perTick(60);
  const t0 = fxNow();
  const reach = (): number => Math.min(fxNow() - t0, ticks(POWER_WAVE_TICKS)) * speed;
  const path: PointSource = out => {
    const d = reach();
    return out.set(feet.x + f.x * d, feet.y, feet.z + f.z * d);
  };
  effects.spawn('model', c.scene, feet, { model: MODEL.magic2, follow: path, yaw, scale: 0.9, colour: look?.colour ?? RGBS.white, seconds: ticks(POWER_WAVE_TICKS), blendMesh: 0, blendLight: powerWaveLight, fadeTail: 0, uvScroll: 0.2 });
  effects.spawn('particles', c.scene, feet, { recipe: POWER_WAVE_SMOKE, rate: 100, seconds: ticks(POWER_WAVE_TICKS), follow: path });
  look?.extra(c, feet, path);
  lighting.skillLand(c.scene, 11, feet, out => {
    const d = reach();
    out.x = feet.x + f.x * d;
    out.y = feet.y;
    out.z = feet.z + f.z * d;
  });
}

/** What the graded tiers change on one MODEL_MAGIC2: its tint, and what they add given its start and its moving foot. */
interface WaveLook {
  colour: RGB;
  extra: (c: SkillContext, feet: Vector3, path: PointSource) => void;
}

/** 11 Power Wave (ZzzCharacter.cpp:5044-5055): at the release, MODEL_MAGIC2 from the caster's feet toward the target; SOUND_MAGIC. */
const powerWave = (look?: WaveLook): Step => (_at, c) => {
  delay(DW1_RELEASE, () => {
    if (entityGone(c.caster)) return;
    const feet = entityPos(c.caster, 0, new Vector3());
    const yaw = bearing(c, feet);
    if (monsterOf(c.caster) === ICE_QUEEN) {
      powerWaveSheet(c, feet, yaw + rad(10), look);
      powerWaveSheet(c, feet, yaw - rad(10), look);
    }
    powerWaveSheet(c, feet, yaw, look);
    releaseSound('Sound/sMagic')(feet, c);
  });
};

/** Monsters whose Energy Ball the original draws nothing for, and plays no sound (ZzzCharacter.cpp:5089-5122). */
const ENERGY_BALL_UNDRAWN = new Set([37, 46, 61, 66, 69, 70, 73, 75, 77, 87, 89, 93, 95, 99, 112, 116, 118, 122, 124, 128, 130, 141, 143, 163, 165, 167, 169, 171, 173, 293, 303, 427]);
const ENERGY_BALL_TICKS = 20;

/** What the graded tiers add to the Energy Ball: streams riding the ball, and a step run at the ball where it pops. */
interface EnergyBallLook {
  streams: readonly { recipe: ParticleRecipe; rate: number }[];
  pop: Step;
}

/**
 * 17 Energy Ball (ZzzCharacter.cpp:5087-5143): at the release, the invisible BITMAP_ENERGY mover leaves the
 * caster's feet +100 cm along the bearing to the target, 60 cm a tick for LT 20 (ZzzEffect.cpp:829-835).
 * Each tick a Thunder01 card and a Spark03 star at the ball, each drawn one tick, and the blue light
 * (:6874-6885). CheckTargetRange: within 100 cm (2D) of the live target it dies in one BITMAP_SPARK+1 sub1,
 * flung 50 cm in a random direction (:244-285). A ball whose target is gone flies on. SOUND_MAGIC.
 */
const energyBall = (look?: EnergyBallLook): Step => (_at, c) => {
  delay(DW1_RELEASE, () => {
    if (entityGone(c.caster) || ENERGY_BALL_UNDRAWN.has(monsterOf(c.caster))) return;
    const from = entityPos(c.caster, cm(100), new Vector3());
    const f = forwardOf(bearing(c, from));
    const speed = perTick(60);
    const target = c.target && !entityGone(c.target) ? c.target : null;
    const t0 = fxNow();
    const flight: PointSource = out => {
      const d = Math.min(fxNow() - t0, ticks(ENERGY_BALL_TICKS)) * speed;
      return out.set(from.x + f.x * d, from.y, from.z + f.z * d);
    };
    const head = from.clone();
    const light = lighting.skillLand(c.scene, 17, from, out => {
      flight(head);
      out.x = head.x;
      out.y = head.y;
      out.z = head.z;
    });
    const feet = new Vector3();
    let seen = -1;
    let over = false;
    // CheckTargetRange once a tick, on the tick's own position.
    const done = (): boolean => {
      const n = Math.floor((fxNow() - t0) / TICK);
      while (!over && seen < n) {
        seen++;
        if (seen >= ENERGY_BALL_TICKS) over = true;
        else if (target && !entityGone(target)) {
          entityPos(target, 0, feet);
          const d = seen * cm(60);
          const x = from.x + f.x * d;
          const z = from.z + f.z * d;
          if ((x - feet.x) ** 2 + (z - feet.z) ** 2 <= 1) {
            over = true;
            const yaw = Math.random() * Math.PI * 2;
            const up = Math.asin(Math.random() * 2 - 1);
            const pop = new Vector3(x + Math.cos(up) * Math.sin(yaw) * cm(50), from.y + Math.sin(up) * cm(50), z + Math.cos(up) * Math.cos(yaw) * cm(50));
            effects.spawn('particles', c.scene, pop, { recipe: ENERGY_BALL_POP, count: 1 });
            look?.pop(new Vector3(x, from.y, z), c);
          }
        }
        if (over) light?.dispose();
      }
      return over;
    };
    effects.spawn('particles', c.scene, from, { recipe: ENERGY_BALL_STAR, rate: 25, seconds: ticks(ENERGY_BALL_TICKS), follow: flight, until: done });
    effects.spawn('particles', c.scene, from, { recipe: ENERGY_BALL_CORE, rate: 25, seconds: ticks(ENERGY_BALL_TICKS), follow: flight, until: done });
    if (look) for (const o of look.streams) effects.spawn('particles', c.scene, from, { ...o, seconds: ticks(ENERGY_BALL_TICKS), follow: flight, until: done });
    releaseSound('Sound/sMagic')(from, c);
  });
};

const LANCE_TICKS = 35;
const LANCE_TINT: RGB = [1, 0.6, 0.3];
const LANCE_PUFF_ONE: ParticlesOptions = { recipe: LANCE_PUFF, count: 1 };

/** What the graded tiers add to a Lance star: sparks shed in flight, and a step run where it first strikes home. */
interface LanceLook {
  sparks: ParticleRecipe;
  strike: Step;
}
const LANCE_SPARK_RATE = 40;

/** MODEL_SKILL_JAVELIN's `BlendMeshLight = LifeTime / 10` (MoveHandlers.cpp:7108), on its pyochang_R glow. */
const lanceBlend = (t: number): number => (LANCE_TICKS - Math.floor(t / TICK)) / 10;

/** One Lance star's drawn state at a tick. */
interface LanceFrame {
  p: Vector3;
  angle: number;
  scale: number;
}

/**
 * One MODEL_SKILL_JAVELIN, sub 0/1/2 (ZzzEffect.cpp:4232-4247; Move_MODEL_SKILL_JAVELIN, MoveHandlers.cpp:7053-7124):
 * from the caster +150 cm heading its facing -Ang / 0 / +Ang (Ang 10-89 deg per star), LT 35, Scale 1.2 +0.015 a
 * tick. For 10 ticks it drifts 5 cm a tick while its spin speeds up by 10 deg a tick; then the speed ramps 8 cm a
 * tick to 53, the spin is re-rolled 30-59 deg a tick and the turn rate grows 1.5 deg a tick from 10. From LT 20 it
 * homes in yaw and pitch on the target +150 cm (MoveHumming, ZzzAI.cpp:135-146); within 100 cm it snaps there and
 * swells (+0.04), shedding a BITMAP_POUNDING_BALL each tick in flight and every third stuck, and still steps off
 * each tick. Sub 1 / 2 ride the goal's height +-30 sin(LT * 0.1) from the first tick. The body is the tinted
 * (1, 0.6, 0.3) textured pass with an additive Chrome01 pass over mesh 0 (ZzzObject.cpp:1571-1576), all fading
 * over the last 10 ticks (`Alpha = LT/10`), and it carries the orange range-2 light.
 */
function lanceStar(c: SkillContext, target: Entity, sub: number, look?: LanceLook): void {
  // Heading and pitch in degrees, as humTurn steps them.
  const spread = 10 + Math.floor(Math.random() * 80);
  let head = deg(entityYaw(c.caster)) + (sub - 1) * spread;
  let pitch = 0;
  let speed = 5;
  let turn = 10;
  let spin = 2;
  let lt = LANCE_TICKS;
  let angle = entityYaw(c.caster);
  let scale = 1.2;
  let struck = false;
  const goal = entityPos(target, 1.5, new Vector3());
  const pos = entityPos(c.caster, 1.5, new Vector3());
  const move = (): void => {
    const d = cm(speed);
    const h = rad(head);
    const v = rad(pitch);
    pos.x += Math.sin(h) * Math.cos(v) * d;
    pos.y += Math.sin(v) * d;
    pos.z -= Math.cos(h) * Math.cos(v) * d;
  };
  const step = (into: LanceFrame): void => {
    if (!entityGone(target)) entityPos(target, 1.5, goal);
    scale += 0.015;
    if (lt < 25) {
      if (lt < 20) {
        const dx = goal.x - pos.x;
        const dy = goal.y - pos.y;
        const dz = goal.z - pos.z;
        const flat = Math.hypot(dx, dz);
        head = humTurn(head, flat > 1e-6 ? deg(Math.atan2(dx, -dz)) : 0, turn);
        pitch = humTurn(pitch, deg(Math.atan2(dy, flat)), turn);
        if (Math.hypot(flat, dy) < 1) {
          pos.copyFrom(goal);
          scale += 0.04;
          if (look && !struck) {
            struck = true;
            // Computed a tick before it is drawn.
            const at = goal.clone();
            delay(TICK, () => look.strike(at, c));
          }
          if (lt % 3 === 0) effects.spawn('particles', c.scene, pos, LANCE_PUFF_ONE);
        } else effects.spawn('particles', c.scene, pos, LANCE_PUFF_ONE);
      }
      turn += 1.5;
      move();
      spin = 30 + Math.floor(Math.random() * 30);
      if (speed < 50) speed += 8;
    } else {
      spin += 10;
      move();
    }
    angle += rad(spin);
    const bob = 0.3 * Math.sin(lt * 0.1);
    if (sub === 1) pos.y = goal.y + bob;
    else if (sub === 2) pos.y = goal.y - bob;
    lt--;
    into.p.copyFrom(pos);
    into.angle = angle;
    into.scale = scale;
  };

  // Drawn between tick n and tick n + 1.
  const a: LanceFrame = { p: new Vector3(), angle: 0, scale: 0 };
  const b: LanceFrame = { p: new Vector3(), angle: 0, scale: 0 };
  step(a);
  step(b);
  let n = 0;
  const t0 = fxNow();
  const facingDir = new Vector3();
  let handle: ModelHandle | null = null;
  const source: PointSource = out => {
    const k = (fxNow() - t0) / TICK;
    while (n + 1 <= k && lt > 0) {
      a.p.copyFrom(b.p);
      a.angle = b.angle;
      a.scale = b.scale;
      step(b);
      n++;
    }
    const w = Math.min(1, k - n);
    Vector3.LerpToRef(a.p, b.p, w, out);
    const yaw = a.angle + (b.angle - a.angle) * w;
    handle?.yawTo(facingDir.set(Math.sin(yaw), 0, Math.cos(yaw)));
    handle?.scaleTo(a.scale + (b.scale - a.scale) * w);
    return out;
  };
  handle = spawnModel(c.scene, a.p, {
    model: MODEL.javelin,
    follow: source,
    seconds: ticks(LANCE_TICKS),
    scale: 1.2,
    colour: LANCE_TINT,
    blendMesh: 1,
    blendLight: lanceBlend,
    blendClamp: true,
    solidFade: true,
    fadeTail: 10 / LANCE_TICKS,
    shine: { mesh: 0, colour: LANCE_TINT },
  });
  if (look) effects.spawn('particles', c.scene, a.p, { recipe: look.sparks, rate: LANCE_SPARK_RATE, seconds: ticks(LANCE_TICKS - 10), follow: source });
  const lit = new Vector3();
  lighting.skillLand(c.scene, 45, a.p, out => {
    source(lit);
    out.x = lit.x;
    out.y = lit.y;
    out.z = lit.z;
  });
}

/**
 * 45 Lance (ZzzCharacter.cpp:5011-5017): at the release, three MODEL_SKILL_JAVELIN at the target and
 * SOUND_BCS_JAVELIN. The original loads that sound only in Battle Castle (MapManager.cpp:251-278), so it is
 * silent elsewhere; it plays on every map here.
 */
const lance = (look?: LanceLook): Step => (_at, c) => {
  delay(DW1_RELEASE, () => {
    if (entityGone(c.caster) || !c.target || entityGone(c.target)) return;
    for (let sub = 0; sub < 3; sub++) lanceStar(c, c.target, sub, look);
    releaseSound('Sound/battlecastle/sCShockWave')(_at, c);
  });
};

/**
 * Power Wave on the graded tiers, around the same sheet (tinted, POWER_WAVE_LOOK): a launch ring at the caster's feet, a blue glow on the
 * ground riding under the sheet, a low haze it drags along and cold glints thrown off it, all fading with it.
 */
const powerWaveExtra: WaveLook['extra'] = (c, feet, path) => {
  const life = ticks(POWER_WAVE_TICKS);
  effects.spawn('ring', c.scene, feet, { texture: TEX.shockwave, colour: [0.4, 0.65, 1], scale: 0.8, grow: 2.2, growFrom: 0.5, seconds: 0.35, fadeTail: 0.7 });
  effects.spawn('ring', c.scene, feet, { texture: TEX.flare, colour: [0.4, 0.7, 1], scale: 2.2, growFrom: 0.7, seconds: life, fadeTail: 0.5, follow: path });
  effects.spawn('particles', c.scene, feet, { recipe: POWER_WAVE_SKIM, rate: 30, seconds: life, follow: path, height: 0.05 });
  effects.spawn('particles', c.scene, feet, { recipe: POWER_WAVE_GLINTS, rate: 45, seconds: life * 0.8, follow: path, height: 0.45 });
};

/** The sheet a shade under white, so its body keeps the magic_g streaks under the tone curve instead of clipping flat. */
const POWER_WAVE_LOOK: WaveLook = { colour: [0.55, 0.75, 1], extra: powerWaveExtra };

/** Energy Ball on the graded tiers: a held blue glow and a spark wake on the ball; its pop throws sparks, a flash and a light. */
const ENERGY_BALL_LOOK: EnergyBallLook = {
  // The glow is laid with the tick's cards, at their rate, so it sits on them rather than on the moving ball.
  streams: [
    { recipe: ENERGY_BALL_GLOW, rate: 25 },
    { recipe: ENERGY_BALL_WAKE, rate: 40 },
  ],
  pop: seq(
    particles({ recipe: ENERGY_BALL_BURST, count: 14 }),
    sprite({ texture: TEX.flare, colour: [0.5, 0.75, 1], size: 1.3, seconds: 0.22, growFrom: 0.5, grow: 1.3, fadeTail: 0.7 }),
    placeBodyLight(17, 'pop')
  ),
};

/** Lance on the graded tiers: each star sheds sparks in flight and strikes home in a spray, a flash and a light. */
const LANCE_LOOK: LanceLook = {
  sparks: LANCE_SPARKS,
  strike: seq(
    particles({ recipe: LANCE_STRIKE, count: 12 }),
    sprite({ texture: TEX.flare, colour: [1, 0.62, 0.3], size: 1.1, seconds: 0.2, growFrom: 0.5, grow: 1.3, fadeTail: 0.7 }),
    placeBodyLight(45, 'strike')
  ),
};

// ---- dw2 steps

/** AttackTime runs from 1 at the echo to g_iLimitAttackTime 15 before the skill switch fires (ZzzCharacter.cpp:4132-4145). */
const DW2_ATTACK_TIME = ticks(14);

/** `step` at AttackTime 15, with the caster's facing as it is then; nothing if the caster left meanwhile. */
const dw2AtAttackTime = (step: Step): Step => (at, c) => {
  const p = at.clone();
  delay(DW2_ATTACK_TIME, () => {
    if (entityGone(c.caster)) return;
    step(p, { ...c, yaw: entityYaw(c.caster) });
  });
};

const dw2Sfx = (key: Sounds, at: Vector3): void => {
  playSfx(key, at, { bus: COMBAT_BUS });
};

/** MODEL_STORM sub0: LT 59, Direction (0,-10,0) by the caster's Angle, re-seated on the terrain every tick (ZzzEffect.cpp:2000-2009, MoveHandlers.cpp:3412). */
const TWISTER_TICKS = 59;
const TWISTER_SPEED = perTick(10);
/** Default `Scale` 0.9 (ZzzEffect.cpp:361-364); `BlendMeshLight = LifeTime * 0.1` fades the last 10 ticks. */
const TWISTER_SCALE = 0.9;
/** `BlendMeshTexCoordU = -LifeTime * 0.1`: +0.1 U a tick. */
const TWISTER_UV = 0.1 * 25;
/** JOINT_THUNDER sub0 from +-200 cm world X, 700 up, onto the storm + 80 (MoveHandlers.cpp:3397-3406, ZzzEffectJoint.cpp:4786). */
const TWISTER_BOLT_SIDE = cm(200);
const TWISTER_BOLT_UP = cm(700);
const TWISTER_BOLT_AIM = cm(80);
/** The bolt's `Scale` 10 is its width in cm. */
const TWISTER_BOLT_WIDTH = cm(10);

/**
 * BITMAP_SMOKE sub3, one a tick at the storm's base: LT 10, Scale 0.8-1.11 of the 64 px smoke01, +0.1 a tick,
 * thrown 40-47 cm a tick at a random yaw and +-45 deg pitch and braked x0.4 a tick (about 70 cm in all),
 * Light (0.8, 0.8, 1) x LifeTime / 8 (ZzzEffectParticle.cpp:1250-1256, :5330-5335).
 */
const TWISTER_SMOKE: ParticleRecipe = {
  texture: TEX.smoke,
  colour: [0.8, 0.8, 1],
  colourEnd: [0, 0, 0],
  size: 0.61,
  sizeJitter: 0.1,
  life: ticks(10),
  dir1: [-1, -0.7, -1],
  dir2: [1, 0.7, 1],
  power: 1.75,
  gravity: 0,
  endScale: 2,
  spin: 1,
  blend: 'add',
};

/** The storm's path: its start and facing fixed when it is made, its height the terrain's under it. */
function twisterPath(c: SkillContext): PointSource {
  const start = entityPos(c.caster, 0, new Vector3());
  const dir = facing(c);
  const t0 = fxNow();
  return out => {
    const t = fxNow() - t0;
    out.set(start.x + dir.x * TWISTER_SPEED * t, 0, start.z + dir.z * TWISTER_SPEED * t);
    out.y = groundAt(out.x, out.z, start.y);
    return out;
  };
}

/** What the graded tiers lay over the storm: at its moving base once, and on each tick a bolt strikes it. */
interface TwisterExtra {
  base: (storm: PointSource, c: SkillContext) => void;
  bolt: (top: PointSource, c: SkillContext) => void;
}

/**
 * Twister at AttackTime 15 (ZzzCharacter.cpp:4494-4497, MoveHandlers.cpp:3384-3428): MODEL_STORM at the caster's
 * feet walking its facing, and every tick one smoke puff, a 50 % chance of a bolt from each side and a 25 %
 * chance of a thrown stone. SOUND_STORM with it; the ground under it darkens (SKILL_LIGHTS 8).
 */
const twisterWith = (extra?: TwisterExtra): Step => (_at, c) => {
  const storm = twisterPath(c);
  const at = storm(new Vector3());
  const top: PointSource = out => {
    storm(out);
    out.y += TWISTER_BOLT_AIM;
    return out;
  };
  effects.spawn('model', c.scene, at, {
    model: MODEL.storm,
    seconds: ticks(TWISTER_TICKS),
    scale: TWISTER_SCALE,
    colour: RGBS.white,
    follow: storm,
    yaw: entityYaw(c.caster),
    fadeTail: 10 / TWISTER_TICKS,
    scrollU: TWISTER_UV,
  });
  effects.spawn('particles', c.scene, at, { recipe: TWISTER_SMOKE, rate: 25, seconds: ticks(TWISTER_TICKS), follow: storm });
  lighting.skillSpot(c.scene, 8, 'storm', lightFollow(storm));
  dw2Sfx('Sound/sTornado', at);
  extra?.base(storm, c);
  const p = new Vector3();
  repeat(TWISTER_TICKS, TICK, () => {
    storm(p);
    let struck = false;
    for (const side of [-TWISTER_BOLT_SIDE, TWISTER_BOLT_SIDE]) {
      if (Math.random() >= 0.5) continue;
      struck = true;
      const from = new Vector3(p.x + side, p.y + TWISTER_BOLT_UP, p.z);
      effects.spawn('joint', c.scene, from, { to: top, colour: RGBS.white, seconds: ticks(2), width: TWISTER_BOLT_WIDTH, jitter: 0.1, fadeTail: 0.01, texture: TEX.jointThunder, textureRepeats: 2, textureScroll: 1 });
    }
    if (struck) extra?.bolt(top, c);
    if (Math.random() < 0.25) effects.spawn('debris', c.scene, p, { model: Math.random() < 0.5 ? MODEL.stone : MODEL.stone2, colour: RGBS.white });
  })(at, c);
};
const twister = twisterWith();

/** BITMAP_BOSS_LASER sub0: LT 20, Light (0.5, 0.7, 1), 20 Spark03 cards of Scale 16 (32 px -> 5.12 m) 50 cm apart (ZzzEffect.cpp:978-1031, :8967-9004). */
const AQUA_CARDS = 20;
const AQUA_STEP = cm(50);
const AQUA_CARD_SIZE = cm(32 * 16);
const AQUA_TINT: RGB = [0.5, 0.7, 1];
/** Where the five lane lights sit along the beam, in cards from its start. */
const AQUA_LIGHT_CARDS = [2, 6, 10, 14, 18];

/**
 * Aqua Beam at AttackTime 15 (ZzzCharacter.cpp:4550-4554): the beam starts at CalcAddPosition(-20, -90, 100),
 * 0.9 tiles ahead, 0.2 to the side and 1 up, and runs 9.5 tiles along the facing, fixed in the world, at
 * one brightness for its 20 ticks. SOUND_FLASH with it.
 */
const aquaBeamWith = (tint: RGB, lightCards: readonly number[], extra?: (from: Vector3, dir: Vector3, c: SkillContext) => void): Step => (_at, c) => {
  const dir = facing(c);
  const from = entityPos(c.caster, 1, new Vector3());
  from.x += dir.x * 0.9 - dir.z * 0.2;
  from.z += dir.z * 0.9 + dir.x * 0.2;
  const card = sprite({ texture: TEX.spark3, colour: tint, size: AQUA_CARD_SIZE, seconds: ticks(20), fadeTail: 0.01 });
  for (let i = 0; i < AQUA_CARDS; i++) card(new Vector3(from.x + dir.x * AQUA_STEP * i, from.y, from.z + dir.z * AQUA_STEP * i), c);
  extra?.(from, dir, c);
  for (const i of lightCards) {
    const x = from.x + dir.x * AQUA_STEP * i;
    const z = from.z + dir.z * AQUA_STEP * i;
    lighting.skillSpot(c.scene, 12, 'lane', out => {
      out.x = x;
      out.y = from.y;
      out.z = z;
    });
  }
  dw2Sfx('Sound/sAquaFlash', from);
};
const aquaBeam = aquaBeamWith(AQUA_TINT, AQUA_LIGHT_CARDS);

/** MODEL_SKILL_BLAST: LT 30, Scale 1.0-1.7, from the point + (200..299, -50..49, 300..799) cm, falling 50-99 cm a tick along Angle (0,20,0) (ZzzEffect.cpp:1355-1367, :6231-6240). */
const COMET_TILT = (20 * Math.PI) / 180;
/** JOINT_ENERGY sub5: MaxTails 10, width 100 cm, Light (0.5, 0.1, 1) (ZzzEffectJoint.cpp:268-289, :453). */
const COMET_TRAIL_TINT: RGB = [0.5, 0.1, 1];
/** BITMAP_SHINY+4 sub0 (ring.jpg, 64 px): Scale sin(LifeTime * 10 deg) * 3 + 2, LT 20 (ZzzEffectParticle.cpp:2694-2705, :7326-7332). */
const COMET_RING_SIZE = cm(64);
const cometRingScale = (p: number): number => Math.sin(((20 - 20 * p) * 10 * Math.PI) / 180) * 3 + 2;

/** Where a comet lands: on the ground, 6 MODEL_STONE1/2, and the ring and the explosion 80 cm up (MoveHandlers.cpp:2562-2575). */
const cometLanding = (p: Vector3, c: SkillContext): void => {
  for (let i = 0; i < 6; i++) effects.spawn('debris', c.scene, p, { model: Math.random() < 0.5 ? MODEL.stone : MODEL.stone2, colour: RGBS.white });
  const up = new Vector3(p.x, p.y + cm(80), p.z);
  sprite({ texture: TEX.ring, colour: RGBS.white, size: COMET_RING_SIZE, seconds: ticks(20), fadeTail: 0.25, sizeAt: cometRingScale })(up, c);
  explosion(RGBS.white)(up, c);
  // BITMAP_EXPLOTION plays SOUND_EXPLOTION01 as it is made (ZzzEffectParticle.cpp:2476-2481).
  dw2Sfx('Sound/eExplosion', up);
  lighting.skillSpot(c.scene, 13, 'blast', out => {
    out.x = p.x;
    out.y = p.y;
    out.z = p.z;
  });
};

/** What the graded tiers add to a comet: over its flight (its head and how long it falls), and where it lands. */
interface CometExtra {
  flight: (head: PointSource, seconds: number, c: SkillContext) => void;
  land: Step;
}

/** One MODEL_SKILL_BLAST: the blue ring2 comet with its JOINT_ENERGY tail and blue light, falling on its tilt to the ground. */
const cometWith = (extra?: CometExtra): Step => (at, c) => {
  const up = cm(300 + Math.floor(Math.random() * 500));
  const start = new Vector3(at.x + cm(200 + Math.floor(Math.random() * 100)), at.y + up, at.z + cm(Math.floor(Math.random() * 100) - 50));
  // Its path leans toward -x; it lands where the lean meets the ground.
  const land = new Vector3(start.x - up * Math.tan(COMET_TILT), 0, start.z);
  land.y = groundAt(land.x, land.z, at.y);
  const head = start.clone();
  const headAt: PointSource = out => out.copyFrom(head);
  let landed = false;
  const light = lighting.skillSpot(c.scene, 13, 'comet', lightFollow(headAt));
  effects.spawn('joint', c.scene, start, { head: headAt, maxTails: 10, width: 1, colour: COMET_TRAIL_TINT, texture: TEX.jointLaser, seconds: ticks(30), fadeTail: 0.01, until: () => landed });
  const speed = perTick(50 + Math.floor(Math.random() * 50));
  extra?.flight(headAt, Vector3.Distance(start, land) / speed, c);
  effects.spawn('projectile', c.scene, start, {
    to: land,
    speed,
    model: { model: MODEL.blast, colour: RGBS.white, scale: 1 + Math.floor(Math.random() * 8) * 0.1, blendMesh: 0, alongPath: true },
    trace: p => head.copyFrom(p),
    onArrive: p => {
      landed = true;
      light?.stop();
      cometLanding(p, c);
      extra?.land(p, c);
    },
    onLost: () => {
      landed = true;
      light?.stop();
    },
  });
};

const comet = cometWith();

/** Cometfall at AttackTime 15 on the cast point: two comets made the same tick (ZzzCharacter.cpp:4556-4572). No cast sound. */
const cometfall: Step = seq(comet, comet);

// dw2 on the graded tiers: the same effects, with ground contact, sparks and glow that read after the tone curve.

/** Sand the storm drags off the ground, rolling out of its base and rising a little. Additive: alpha dust read as a dark stain after the tone curve. */
const TWISTER_DUST: ParticleRecipe = {
  texture: TEX.smoke,
  colour: [0.3, 0.27, 0.22],
  colourEnd: [0.12, 0.1, 0.08],
  size: 0.8,
  sizeJitter: 0.3,
  life: 0.9,
  lifeJitter: 0.3,
  box: [0.3, 0.05, 0.3],
  dir1: [-1, 0.15, -1],
  dir2: [1, 0.6, 1],
  power: 1.6,
  gravity: 0.4,
  endScale: 2.2,
  spin: 2,
  blend: 'add',
  capacity: 128,
};
/** Where a bolt meets the storm: a short blue-white flare at the aim point. */
const TWISTER_STRIKE: RGB = [0.75, 0.82, 1];

/**
 * Enhanced Twister: a second, slightly narrower funnel inside the first (one sheet reads faint on the graded buffer, and
 * Babylon clamps the tint at 1), a dust skirt and a turning shock ring dragged along under it, a flare where the bolts strike.
 */
const twisterGraded = twisterWith({
  base: (storm, c) => {
    const at = storm(new Vector3());
    effects.spawn('model', c.scene, at, { model: MODEL.storm, seconds: ticks(TWISTER_TICKS), scale: TWISTER_SCALE * 0.88, colour: RGBS.white, follow: storm, yaw: entityYaw(c.caster) + 1, fadeTail: 10 / TWISTER_TICKS, scrollU: TWISTER_UV });
    effects.spawn('particles', c.scene, at, { recipe: TWISTER_DUST, rate: 20, seconds: ticks(TWISTER_TICKS - 10), follow: storm });
    effects.spawn('ring', c.scene, at, { texture: TEX.shockwave, colour: [0.95, 0.85, 0.7], scale: 2.6, growFrom: 0.6, grow: 1, spin: 300, seconds: ticks(TWISTER_TICKS), fadeTail: 10 / TWISTER_TICKS, follow: storm });
  },
  bolt: (top, c) => {
    effects.spawn('sprite', c.scene, top(new Vector3()), { texture: TEX.flare, colour: TWISTER_STRIKE, size: 1.2, seconds: ticks(3), follow: top, fadeTail: 1 });
  },
});

/** Aqua Beam's cards a little deeper blue, so twenty overlaps hold a blue body round the white core on the graded buffer. */
const AQUA_TINT_GRADED: RGB = [0.35, 0.58, 1];
/** Three lane lights, 3.5 tiles apart, each sized to the cards' 2.5-tile reach. */
const AQUA_LIGHT_CARDS_GRADED = [3, 10, 17];
/** Spray shed along the beam: blue drops falling off it. */
const AQUA_SPRAY: ParticleRecipe = {
  texture: TEX.flare,
  colour: [0.75, 0.9, 1],
  colourEnd: [0.3, 0.55, 1],
  size: 0.3,
  sizeJitter: 0.35,
  life: 0.55,
  box: [0.3, 0.2, 0.3],
  dir1: [-0.8, -0.2, -0.8],
  dir2: [0.8, 1, 0.8],
  power: 2.2,
  gravity: -4,
  capacity: 256,
};
/** The splash where the beam ends: drops thrown up and out. */
const AQUA_SPLASH: ParticleRecipe = { ...AQUA_SPRAY, size: 0.2, life: 0.7, power: 3, dir1: [-1, 0.4, -1], dir2: [1, 1.6, 1] };

/** Enhanced Aqua Beam: a scrolling blue core with a white heart through the cards, spray along it, a flare at the staff and a splash at the end. */
const aquaBeamGraded = aquaBeamWith(AQUA_TINT_GRADED, AQUA_LIGHT_CARDS_GRADED, (from, dir, c) => {
  const len = AQUA_STEP * (AQUA_CARDS - 1);
  const end = new Vector3(from.x + dir.x * len, from.y, from.z + dir.z * len);
  const core = { to: end, seconds: ticks(20), segments: 4, jitter: 0, fadeTail: 0.25, texture: TEX.jointLaser, textureRepeats: 4, textureScroll: -3 };
  effects.spawn('joint', c.scene, from, { ...core, colour: [0.3, 0.55, 1], width: 0.7 });
  effects.spawn('joint', c.scene, from, { ...core, colour: [0.75, 0.88, 1], width: 0.22 });
  for (let i = 1; i <= 4; i++) {
    const k = (len * i) / 4;
    effects.spawn('particles', c.scene, new Vector3(from.x + dir.x * k, from.y, from.z + dir.z * k), { recipe: AQUA_SPRAY, rate: 20, seconds: ticks(18) });
  }
  effects.spawn('sprite', c.scene, from, { texture: TEX.flare, colour: [0.5, 0.75, 1], size: 2.2, seconds: ticks(10), growFrom: 0.5, grow: 1.2, fadeTail: 0.8 });
  effects.spawn('sprite', c.scene, end, { texture: TEX.flare, colour: [0.5, 0.75, 1], size: 1.8, seconds: ticks(20), growFrom: 0.6, fadeTail: 0.5 });
  effects.spawn('particles', c.scene, end, { recipe: AQUA_SPLASH, count: 16 });
});

/** The comet's glow as it reads: the light's blue leaning to the trail's violet. flare01, not flareBlue: its streaks reach the quad's edge. */
const COMET_GLOW: RGB = [0.4, 0.48, 1];
/** Sparks the comet sheds as it falls: violet-blue, dropping behind it. */
const COMET_SPARKS: ParticleRecipe = {
  texture: TEX.flare,
  colour: [0.6, 0.5, 1],
  colourEnd: [0.3, 0.1, 0.9],
  size: 0.2,
  sizeJitter: 0.35,
  life: 0.5,
  box: [0.12, 0.12, 0.12],
  power: 0.8,
  gravity: -1.5,
  capacity: 256,
};
/** Chips of light the landing throws up: white going blue. */
const COMET_IMPACT_SPARKS: ParticleRecipe = {
  texture: TEX.flare,
  colour: [0.85, 0.9, 1],
  colourEnd: [0.35, 0.4, 1],
  size: 0.26,
  sizeJitter: 0.35,
  life: 0.8,
  box: [0.2, 0.05, 0.2],
  dir1: [-1.4, 0.8, -1.4],
  dir2: [1.4, 2, 1.4],
  power: 3.2,
  gravity: -5,
  capacity: 256,
};

/** Enhanced Cometfall: a blue head glow and shed sparks on each comet; the landing adds a shock ring, dust and a spray of sparks. */
const cometGraded = cometWith({
  flight: (head, seconds, c) => {
    effects.spawn('sprite', c.scene, head(new Vector3()), { texture: TEX.flare, colour: COMET_GLOW, size: 1.8, seconds, follow: head, fadeTail: 0.05 });
    effects.spawn('particles', c.scene, head(new Vector3()), { recipe: COMET_SPARKS, rate: 60, seconds, follow: head });
  },
  land: (p, c) => {
    effects.spawn('ring', c.scene, p, { texture: TEX.shockwave, colour: [0.9, 1, 1.6], scale: 2.6, growFrom: 0.4, grow: 1.6, seconds: 0.7, fadeTail: 0.4 });
    effects.spawn('particles', c.scene, p, { recipe: DUST, count: 8 });
    effects.spawn('particles', c.scene, p, { recipe: COMET_IMPACT_SPARKS, count: 28 });
  },
});
const cometfallGraded: Step = seq(cometGraded, cometGraded);

// dw2 batch 2: Inferno, Decay, Ice Storm.

/** CreateInferno: 8 CreateBomb 220 cm round the caster, (0, -220) turned j * 45 deg (ZzzEffect.cpp:6435-6476). */
const INFERNO_BOMBS = 8;
const INFERNO_RADIUS = cm(220);
/** MODEL_SKILL_INFERNO sub0: LT 15, Scale 0.9, Light 0.8, clip Velocity 0.5, BlendMeshLight LT/20 (ZzzEffect.cpp:1378-1389, MoveHandlers.cpp:2675-2678). */
const INFERNO_TICKS = 15;
/** CreateBomb 80 cm up: 20 BITMAP_SPARK sub2 and a BITMAP_EXPLOTION at (0.7, 0.7, 0.7) (ZzzEffect.cpp:6275-6347). */
const BOMB_LIFT = cm(80);
const BOMB_TINT: RGB = [0.7, 0.7, 0.7];
/** BITMAP_SPARK sub2: the sub0 Spark02 grain at Scale x2, thrown 3x as far sideways (ZzzEffectParticle.cpp:2016-2031). */
const BOMB_GRAINS: ParticleRecipe = { ...HIT_SPARKS, size: 0.044, dir1: [-3, 1.5, -3], dir2: [3, 5.5, 3] };

/** One MODEL_STONE1 or MODEL_STONE2, picked per piece (ZzzEffect.cpp:6471-6472). */
const dw2Stone = (): string => (Math.random() < 0.5 ? MODEL.stone : MODEL.stone2);

/** What the graded tiers add to Inferno: at each bomb (its ground point), and once at the caster. */
interface InfernoExtra {
  bomb: Step;
  centre: Step;
}

/**
 * Inferno at AttackTime 15 (ZzzCharacter.cpp:4573-4577): the eight bombs, each with a stone going straight up
 * (SubType 1) and one thrown (SubType 0), then Inferno01 at the caster. No cast sound: the eight explosions play
 * SOUND_EXPLOTION01 on its one channel, one burst.
 */
const infernoWith = (tint: RGB, extra?: InfernoExtra): Step => (_at, c) => {
  const centre = entityPos(c.caster, 0, new Vector3());
  for (let j = 0; j < INFERNO_BOMBS; j++) {
    const a = (j * Math.PI * 2) / INFERNO_BOMBS;
    // At the caster's height, as the original: CreateBomb never reads the terrain.
    const p = new Vector3(centre.x + Math.sin(a) * INFERNO_RADIUS, centre.y, centre.z - Math.cos(a) * INFERNO_RADIUS);
    const up = new Vector3(p.x, p.y + BOMB_LIFT, p.z);
    particles({ recipe: BOMB_GRAINS, count: 20 })(up, c);
    explosion(tint)(up, c);
    effects.spawn('debris', c.scene, p, { model: dw2Stone(), colour: RGBS.white, still: true });
    effects.spawn('debris', c.scene, p, { model: dw2Stone(), colour: RGBS.white });
    lighting.skillSpot(c.scene, 14, 'blast', lightAt(p));
    extra?.bomb(p, c);
  }
  effects.spawn('model', c.scene, centre, {
    model: MODEL.inferno,
    seconds: ticks(INFERNO_TICKS),
    scale: 0.9,
    colour: [0.8, 0.8, 0.8],
    yaw: entityYaw(c.caster),
    keysPerTick: 0.5,
    life: p => (INFERNO_TICKS * (1 - p)) / 20,
  });
  lighting.skillSpot(c.scene, 14, 'inferno', lightAt(centre));
  dw2Sfx('Sound/eExplosion', centre);
  extra?.centre(centre, c);
};
const inferno = infernoWith(BOMB_TINT);

/**
 * BITMAP_FIRE sub5, two a tick +-25 cm in x at (0.1, 1, 0) x Luminosity: Fire01 cells at Scale 1.28-1.91 (64 cm a
 * cell), LT 24, Scale -0.04 and +5 deg a tick, drifting 3.2-4.7 cm a tick (ZzzEffectParticle.cpp:407-415, :4553-4562, :9145-9151).
 */
const DECAY_FLAMES: ParticleRecipe = {
  texture: TEX.fire,
  cells: { w: 64, h: 64, count: 4 },
  colour: [0.085, 0.85, 0],
  colourEnd: [0, 0, 0],
  size: 1.02,
  sizeJitter: 0.2,
  life: ticks(24),
  box: [0.25, 0, 0],
  dir1: [0, 0, -1.2],
  dir2: [0, 0.1, -0.8],
  power: 1,
  gravity: 0,
  spin: 2.2,
  endScale: 0.4,
  blend: 'add',
  capacity: 256,
};

/**
 * BITMAP_SMOKE sub11 tinted `colour`: smoke01 at Scale 2.0-2.78 (1.28-1.78 tiles) growing 0.05 a tick over LT 50,
 * its own +-32 / +-32 / +32..95 cm start jitter, fading LT/50, sinking 1 cm a tick (ZzzEffectParticle.cpp:1257-1267,
 * :5336-5342). Its 40-47 cm a tick burst braked x0.4 is spread over the life: the recipe has no drag.
 */
const landingSmoke = (colour: RGB): ParticleRecipe => ({
  texture: TEX.smoke,
  colour,
  colourEnd: [0, 0, 0],
  size: 1.53,
  sizeJitter: 0.16,
  life: ticks(50),
  box: [0.32, 0.315, 0.32],
  dir1: [-1, -1.4, -1],
  dir2: [1, 0, 1],
  power: 0.35,
  gravity: 0,
  endScale: 2.05,
  blend: 'add',
  capacity: 128,
});
/** The centre of the smoke's own +32..95 cm lift. */
const LANDING_SMOKE_LIFT = cm(63.5);
/** Decay's landing tint, `Light` (0.1, 0.5, 0.1) for the smoke, the stones and the explosion (ZzzEffect.cpp:7829-7849). */
const DECAY_TINT: RGB = [0.1, 0.5, 0.1];
const DECAY_SMOKE = landingSmoke(DECAY_TINT);
const DECAY_SMOKE_COUNT = 15;
/** MODEL_SKILL_INFERNO sub2: LT 12, Scale PKKey/100 = 0.3 growing 0.04 a tick, mesh 0 hidden, Light (0, 0.5, 0) (ZzzEffect.cpp:1390-1398, MoveHandlers.cpp:2632-2635). */
const DECAY_RING_TICKS = 12;
const DECAY_RING_SCALE = 0.3;

/** Where a Decay comet lands (ZzzEffect.cpp:7811-7851). */
const decayLanding = (p: Vector3, c: SkillContext, smoke: ParticleRecipe, lift: number): void => {
  effects.spawn('model', c.scene, p, {
    model: MODEL.inferno,
    seconds: ticks(DECAY_RING_TICKS),
    scale: DECAY_RING_SCALE,
    grow: (DECAY_RING_SCALE + 0.04 * DECAY_RING_TICKS) / DECAY_RING_SCALE,
    colour: [0, 0.5, 0],
    hideMesh: 0,
    keysPerTick: 0.5,
    life: q => (DECAY_RING_TICKS * (1 - q)) / 20,
  });
  const puff = new Vector3();
  for (let i = 0; i < DECAY_SMOKE_COUNT; i++) {
    puff.set(p.x + cm(Math.floor(Math.random() * 160) - 80), p.y + cm(50), p.z + cm(Math.floor(Math.random() * 160) - 100));
    particles({ recipe: smoke, count: 1, height: lift })(puff, c);
  }
  for (let j = 0; j < 6; j++) effects.spawn('debris', c.scene, p, { model: dw2Stone(), colour: DECAY_TINT });
  // The explosion takes `Position`, which the smoke loop left on the last puff (ZzzEffect.cpp:7849).
  explosion(DECAY_TINT)(puff, c);
  lighting.skillSpot(c.scene, 38, 'blast', lightAt(puff));
  dw2Sfx('Sound/eBlastPoison_2', p);
  dw2Sfx('Sound/eExplosion', puff);
};

/**
 * One MODEL_FIRE sub6 (ZzzEffect.cpp:2586-2600): LT 40, from the point + (200..299, -50..49, 500..799) cm, falling
 * 50-99 cm a tick along HeadAngle (0, 20, 0), the mesh itself hidden (HiddenMesh -2). What shows is drawn on it each
 * tick (:7786-7793, :7933-7956): a blue flare, a dark and an orange Shiny02 turned at random, two green flames and a
 * green light, with a white Flare.jpg ribbon riding it.
 */
const decayCometWith = (extra?: CometExtra, smoke = DECAY_SMOKE, lift = LANDING_SMOKE_LIFT): Step => (at, c) => {
  const up = cm(500 + Math.floor(Math.random() * 300));
  const start = new Vector3(at.x + cm(200 + Math.floor(Math.random() * 100)), at.y + up, at.z + cm(Math.floor(Math.random() * 100) - 50));
  const land = new Vector3(start.x - up * Math.tan(COMET_TILT), 0, start.z);
  land.y = groundAt(land.x, land.z, at.y);
  const speed = perTick(50 + Math.floor(Math.random() * 50));
  const seconds = Vector3.Distance(start, land) / speed;
  const head = start.clone();
  const headAt: PointSource = out => out.copyFrom(head);
  const light = lighting.skillSpot(c.scene, 38, 'comet', lightFollow(headAt));
  const rider = { seconds, follow: headAt, fadeTail: 0.01 };
  effects.spawn('sprite', c.scene, start, { ...rider, texture: TEX.flare, colour: [0.5, 0.5, 1], size: cm(64 * 3) });
  effects.spawn('sprite', c.scene, start, { ...rider, texture: TEX.shiny2, colour: RGBS.white, size: cm(32 * 3), aspect: 2, blend: 'subtract', reroll: { every: TICK } });
  effects.spawn('sprite', c.scene, start, { ...rider, texture: TEX.shiny2, colour: [0.8, 0.5, 0.1], size: cm(32 * 4), aspect: 2, reroll: { every: TICK } });
  // BITMAP_SMOKE joint sub0: Flare.jpg, 100 cm wide, 20 tails, LT 20, following the comet while it lives (ZzzEffectJoint.cpp:998-1006, :4618-4623).
  effects.spawn('joint', c.scene, start, { head: headAt, maxTails: 20, width: 1, colour: RGBS.white, texture: TEX.flareBig, seconds: ticks(20), fadeTail: 0.05 });
  extra?.flight(headAt, seconds, c);
  effects.spawn('projectile', c.scene, start, {
    to: land,
    speed,
    trail: { recipe: DECAY_FLAMES, rate: 50 },
    trace: p => head.copyFrom(p),
    onArrive: p => {
      head.copyFrom(p);
      light?.stop();
      decayLanding(p, c, smoke, lift);
      extra?.land(p, c);
    },
    onLost: () => light?.stop(),
  });
};

/** Decay at AttackTime 15 on the cast point: two comets made the same tick, and SOUND_DEATH_POISON1 (ZzzCharacter.cpp:4440-4450). */
const decayOf = (comet: Step): Step => (at, c) => {
  comet(at, c);
  comet(at, c);
  dw2Sfx('Sound/eBlastPoison_1', at);
};
const decay = decayOf(decayCometWith());

/** MODEL_BLIZZARD sub0 (ZzzEffect.cpp:3098-3121): ten shards, Scale 0.5, LT 15-29, Gravity -30..-59 cm a tick. */
const ICE_SHARDS = 10;
/** Every tick: `o->Light += 0.1` from 0, the brightness of the shard and its two sprites (MoveHandlers.cpp:5157-5162). */
const ICE_RAMP_TICKS = 10;
/** Landing: MODEL_BLIZZARD sub1, LT 20, Scale 0.9, BlendMeshLight / 1.1 a tick (ZzzEffect.cpp:3123-3128, MoveHandlers.cpp:5178-5186). */
const ICE_REST_TICKS = 20;
/** BITMAP_ENERGY sub1 at Scale 0.5: Thunder01 at 0.3-0.65 (64 px), LT 10, Light LT/15, +20 deg and +0.1 Scale a tick (ZzzEffectParticle.cpp:723-731, :4939-4946). */
const ICE_CHIPS: ParticleRecipe = {
  texture: TEX.thunder,
  colour: [0.67, 0.67, 0.67],
  colourEnd: [0, 0, 0],
  size: 0.3,
  sizeJitter: 0.35,
  life: ticks(10),
  power: 0,
  gravity: 0,
  spin: 8.7,
  endScale: 3.1,
  blend: 'add',
  capacity: 128,
};
/** BITMAP_FIRE+2 sub7 at the shard's Scale: Fire03 cells of 0.97-1.3 tiles, LT 24, Scale -0.04 a tick, white fading LT/24 (ZzzEffectParticle.cpp:416-422, :4563-4571). */
const ICE_FLAME: ParticleRecipe = {
  texture: TEX.fire3,
  cells: { w: 64, h: 64, count: 4 },
  colour: RGBS.white,
  colourEnd: [0, 0, 0],
  size: 1.13,
  sizeJitter: 0.15,
  life: ticks(24),
  power: 0,
  gravity: 0.1,
  endScale: 0.46,
  blend: 'add',
  capacity: 128,
};
/** The blue landing cloud: BITMAP_SMOKE sub11 at (0.24, 0.28, 0.8) (MoveHandlers.cpp:5167-5171). */
const ICE_STORM_MIST = landingSmoke([0.24, 0.28, 0.8]);

/** What the graded tiers add to Ice Storm: on each shard's flight, where each lands, and once on the cast point. */
interface IceExtra {
  flight: (shard: PointSource, seconds: number, fadeIn: number, c: SkillContext) => void;
  land: Step;
  storm: Step;
  /** The landing cloud in place of ICE_STORM_MIST, and its lift. */
  mist: { recipe: ParticleRecipe; height: number };
}

/**
 * Shard `i` of Ice Storm (MoveHandlers.cpp:5140-5176). Its flight is rolled tick by tick up front as the original
 * moves it: +-10 cm shake round a start that drifts -10 cm a tick in x, falling by a Gravity that grows 0-4 cm a
 * tick. It lands when it passes below the terrain, or dies in the air when its LT runs out first.
 */
const iceShard = (i: number, extra?: IceExtra): Step => (at, c) => {
  const lifeTicks = 15 + Math.floor(Math.random() * 15);
  let sx = at.x + cm(Math.floor(Math.random() * 300) - 150 + 100);
  const sz = at.z + cm(Math.floor(Math.random() * 300) - 150);
  let y = at.y + cm(600 + Math.floor(Math.random() * 50) * i);
  let gravity = -20 - (Math.floor(Math.random() * 30) + 10);
  const path = new Float32Array((lifeTicks + 1) * 3);
  path[0] = sx;
  path[1] = y;
  path[2] = sz;
  let n = 0;
  let landed = false;
  while (n < lifeTicks && !landed) {
    n++;
    const x = sx + Math.sin(Math.floor(Math.random() * 1000) * 0.01) * cm(10);
    const z = sz + Math.sin(Math.floor(Math.random() * 1000) * 0.01) * cm(10);
    y += cm(gravity);
    gravity -= Math.floor(Math.random() * 5);
    sx -= cm(10);
    path[n * 3] = x;
    path[n * 3 + 1] = y;
    path[n * 3 + 2] = z;
    landed = y < groundAt(x, z, at.y);
  }
  const last = n;
  const seconds = last * TICK;
  const t0 = fxNow();
  const shard: PointSource = out => {
    const k = Math.min(last, (fxNow() - t0) / TICK);
    const a = Math.floor(k);
    const b = Math.min(last, a + 1);
    const f = k - a;
    return out.set(lerp(path[a * 3], path[b * 3], f), lerp(path[a * 3 + 1], path[b * 3 + 1], f), lerp(path[a * 3 + 2], path[b * 3 + 2], f));
  };
  const from = new Vector3(path[0], path[1], path[2]);
  const yaw = entityYaw(c.caster);
  const fadeIn = Math.min(1, ICE_RAMP_TICKS / last);
  effects.spawn('model', c.scene, from, { model: MODEL.blizzard, seconds, scale: 0.5, colour: RGBS.white, yaw, follow: shard, life: q => Math.min(1, (q * last) / ICE_RAMP_TICKS) });
  // Each tick a white SMOKE sub0 puff, and at even odds an ENERGY sub1 chip or a FIRE+2 sub7 flame (MoveHandlers.cpp:5148-5156).
  effects.spawn('particles', c.scene, from, { recipe: BODY_SMOKE, rate: 25, seconds, follow: shard });
  effects.spawn('particles', c.scene, from, { recipe: ICE_CHIPS, rate: 12.5, seconds, follow: shard });
  effects.spawn('particles', c.scene, from, { recipe: ICE_FLAME, rate: 12.5, seconds, follow: shard });
  // SHINY+1 at Scale 0.8-1.4 and BITMAP_LIGHT at 1, both at the shard's climbing Light and a random turn each tick.
  effects.spawn('sprite', c.scene, from, { texture: TEX.shiny2, size: cm(32), aspect: 2, seconds, follow: shard, fadeIn, fadeTail: 0.01, reroll: { every: TICK, size: [0.8, 1.4] } });
  effects.spawn('sprite', c.scene, from, { texture: TEX.flare, size: cm(64), seconds, follow: shard, fadeIn, fadeTail: 0.01, reroll: { every: TICK } });
  extra?.flight(shard, seconds, fadeIn, c);
  if (!landed) return;
  delay(seconds, () => {
    const p = new Vector3(path[last * 3], path[last * 3 + 1] + cm(50), path[last * 3 + 2]);
    particles({ recipe: extra?.mist.recipe ?? ICE_STORM_MIST, count: 1, height: extra?.mist.height ?? LANDING_SMOKE_LIFT })(p, c);
    if (Math.random() < 0.2) effects.spawn('debris', c.scene, p, { model: MODEL.ice2, colour: RGBS.white, liftCm: 50 });
    effects.spawn('model', c.scene, p, { model: MODEL.blizzard, seconds: ticks(ICE_REST_TICKS), scale: 0.9, colour: RGBS.white, yaw, life: q => Math.pow(1.1, -ICE_REST_TICKS * q) });
    // SOUND_SUDDEN_ICE2 when shard 0's (PKKey 1) resting blizzard reaches LT 18.
    if (i === 0) delay(ticks(2), () => dw2Sfx('Sound/eSuddenIce_2', p));
    extra?.land(p, c);
  });
};

/** Ice Storm at AttackTime 15 on the cast point: ten shards and SOUND_SUDDEN_ICE1 (ZzzCharacter.cpp:4456-4477). No light. */
const iceStormWith = (extra?: IceExtra): Step => (at, c) => {
  for (let i = 0; i < ICE_SHARDS; i++) iceShard(i, extra)(at, c);
  dw2Sfx('Sound/eSuddenIce_1', at);
  extra?.storm(at, c);
};
const iceStorm = iceStormWith();

// dw2 batch 2 on the graded tiers: the same effects, with fire, poison and frost detail and ground contact that read after the tone curve.

/** Eight grey (0.7) explosions summed to a cream-white blob on the graded buffer; leaning the tint to the sheet's own orange keeps each one a fireball. */
const BOMB_TINT_GRADED: RGB = [0.55, 0.4, 0.25];
/** Fire tongues licking up out of each bomb. */
const INFERNO_TONGUES: ParticleRecipe = {
  texture: TEX.fire,
  cells: { w: 64, h: 64, count: 4 },
  colour: [1, 0.55, 0.2],
  colourEnd: [0.35, 0.08, 0],
  size: 0.85,
  sizeJitter: 0.3,
  life: 0.55,
  lifeJitter: 0.2,
  box: [0.35, 0.1, 0.35],
  dir1: [-0.3, 1, -0.3],
  dir2: [0.3, 1.6, 0.3],
  power: 1.8,
  gravity: 1.2,
  endScale: 1.8,
  spin: 2,
  blend: 'add',
  capacity: 256,
};
/** Embers drifting up off the bombs after the blast. */
const INFERNO_EMBERS: ParticleRecipe = {
  texture: TEX.flare,
  colour: [1, 0.6, 0.2],
  colourEnd: [0.6, 0.12, 0],
  size: 0.12,
  sizeJitter: 0.4,
  life: 1.2,
  lifeJitter: 0.4,
  box: [0.4, 0.2, 0.4],
  dir1: [-1, 1.2, -1],
  dir2: [1, 3, 1],
  power: 1.5,
  gravity: 0.4,
  capacity: 256,
};

/** Enhanced Inferno: each bomb adds fire tongues, embers and the grass fire; a shock ring runs out from the caster through the eight. */
const infernoGraded = infernoWith(BOMB_TINT_GRADED, {
  bomb: seq(particles({ recipe: INFERNO_TONGUES, rate: 14, seconds: 0.9 }), particles({ recipe: INFERNO_EMBERS, count: 14 }), scorch(1.2), burn(1.2)),
  centre: ring({ texture: TEX.shockwave, colour: [1, 0.6, 0.3], scale: 5.6, growFrom: 0.3, grow: 1, seconds: 0.55, fadeTail: 0.6 }),
});

/**
 * The landing smoke's cards reach up to 3.6 tiles and the ground cut them off in a straight edge; on the graded tiers
 * they are a third smaller and lifted 0.4 tiles more, so they clear it.
 */
const smallerSmoke = (r: ParticleRecipe): ParticleRecipe => ({ ...r, size: r.size * 0.7, endScale: 1.7 });
const LANDING_SMOKE_LIFT_GRADED = LANDING_SMOKE_LIFT + 0.4;
const DECAY_SMOKE_GRADED = smallerSmoke(DECAY_SMOKE);
const ICE_STORM_MIST_GRADED = smallerSmoke(ICE_STORM_MIST);

/** Decay's poison green, the comet's flames and the landing's tint. */
const DECAY_GREEN: RGB = [0.3, 1, 0.2];
/** Green sparks the comet sheds as it falls. */
const DECAY_SHED: ParticleRecipe = {
  texture: TEX.flare,
  colour: [0.5, 1, 0.3],
  colourEnd: [0.05, 0.4, 0],
  size: 0.18,
  sizeJitter: 0.4,
  life: 0.6,
  box: [0.15, 0.15, 0.15],
  power: 0.6,
  gravity: -1.5,
  capacity: 256,
};
/** The poison cloud left lying low where a comet lands; lifted so its cards clear the ground, which cut them square. */
const DECAY_MIST_LIFT = 0.9;
const DECAY_MIST: ParticleRecipe = {
  texture: TEX.smoke,
  colour: [0.12, 0.4, 0.08],
  colourEnd: [0, 0.1, 0],
  size: 0.8,
  sizeJitter: 0.3,
  life: 1.8,
  lifeJitter: 0.4,
  box: [0.7, 0.1, 0.7],
  dir1: [-0.5, 0.05, -0.5],
  dir2: [0.5, 0.3, 0.5],
  power: 0.4,
  gravity: 0.1,
  endScale: 1.6,
  spin: 0.5,
  blend: 'add',
  capacity: 128,
};
/** Green drops the landing splashes up. */
const DECAY_SPLASH: ParticleRecipe = {
  texture: TEX.flare,
  colour: [0.6, 1, 0.35],
  colourEnd: [0.1, 0.45, 0],
  size: 0.22,
  sizeJitter: 0.4,
  life: 0.8,
  box: [0.2, 0.05, 0.2],
  dir1: [-1.3, 0.8, -1.3],
  dir2: [1.3, 2.2, 1.3],
  power: 3,
  gravity: -5,
  capacity: 256,
};

/** Enhanced Decay: a green glow and shed sparks on each comet; the landing adds a green shock ring, a lingering poison cloud and a splash. */
const decayGraded = decayOf(
  decayCometWith({
    flight: (head, seconds, c) => {
      effects.spawn('sprite', c.scene, head(new Vector3()), { texture: TEX.flare, colour: DECAY_GREEN, size: 1.4, seconds, follow: head, fadeTail: 0.05 });
      effects.spawn('particles', c.scene, head(new Vector3()), { recipe: DECAY_SHED, rate: 50, seconds, follow: head });
    },
    land: seq(
      ring({ texture: TEX.shockwave, colour: [0.4, 1, 0.3], scale: 3.6, growFrom: 0.3, grow: 1, seconds: 0.6, fadeTail: 0.5 }),
      particles({ recipe: DECAY_MIST, count: 8, height: DECAY_MIST_LIFT }),
      particles({ recipe: DECAY_SPLASH, count: 24 })
    ),
  }, DECAY_SMOKE_GRADED, LANDING_SMOKE_LIFT_GRADED)
);

/** Frost glints shed by each falling shard. */
const ICE_GLINTS: ParticleRecipe = {
  texture: TEX.flare,
  colour: [0.75, 0.9, 1],
  colourEnd: [0.2, 0.4, 1],
  size: 0.12,
  sizeJitter: 0.4,
  life: 0.5,
  box: [0.15, 0.15, 0.15],
  power: 0.3,
  gravity: -0.5,
  capacity: 512,
};
/** Ice chips a landing shard shatters into. */
const ICE_SHATTER: ParticleRecipe = {
  texture: TEX.flare,
  colour: [0.85, 0.95, 1],
  colourEnd: [0.3, 0.5, 1],
  size: 0.16,
  sizeJitter: 0.4,
  life: 0.7,
  box: [0.15, 0.05, 0.15],
  dir1: [-1.2, 1, -1.2],
  dir2: [1.2, 2.4, 1.2],
  power: 2.6,
  gravity: -6,
  capacity: 256,
};

/** Enhanced Ice Storm: a frost glow and glints on each shard, a frost ring and shatter where each lands, and the storm's light. */
const iceStormGraded = iceStormWith({
  flight: (shard, seconds, fadeIn, c) => {
    effects.spawn('sprite', c.scene, shard(new Vector3()), { texture: TEX.flare, colour: [0.35, 0.6, 1], size: 1, seconds, follow: shard, fadeIn, fadeTail: 0.05 });
    effects.spawn('particles', c.scene, shard(new Vector3()), { recipe: ICE_GLINTS, rate: 30, seconds, follow: shard });
  },
  land: seq(ring({ texture: TEX.shockwave, colour: [0.55, 0.75, 1], scale: 1.8, growFrom: 0.3, grow: 1, seconds: 0.5, fadeTail: 0.5 }), particles({ recipe: ICE_SHATTER, count: 12 })),
  storm: (at, c) => {
    lighting.skillSpot(c.scene, 39, 'storm', lightAt(at));
  },
  mist: { recipe: ICE_STORM_MIST_GRADED, height: LANDING_SMOKE_LIFT_GRADED },
});

// ---- dw3 steps -------------------------------------------------------------------

/** eBuff_WizDefense and eBuff_Cloaking (_enum.h:3899, :3913); OpenMU's effect ids are the same. */
const SOUL_BARRIER_EFFECT = 4;
const CLOAK_EFFECT = 18;
/** The 0x19 sets AttackTime 1 and the impact fires at 15 (WSclient.cpp:4273, ZzzCharacter.cpp:4135-4139). */
const SOUL_BARRIER_IMPACT = ticks(14);
/** The impact recreates the five joints at width 20 (ZzzCharacter.cpp:4985-4989); the buff packet's are 50. */
const SOUL_KNOT_IMPACT_WIDTH = cm(20);
/** A knot that the seen impact has rebuilt thin, until the buff next arrives or ends. */
const soulKnotWidth = new WeakMap<Entity, number>();

/** Rebuild the Soul Barrier knot on `e` at `width` (DeleteJoint + 5x CreateJoint); null is the packet's width. */
function rebuildSoulKnot(scene: Scene, e: Entity, width: number | null): void {
  if (width === null) soulKnotWidth.delete(e);
  else soulKnotWidth.set(e, width);
  keepLook(scene, e, SOUL_BARRIER_EFFECT, null);
  keepLook(scene, e, SOUL_BARRIER_EFFECT, BUFF_VISUALS[SOUL_BARRIER_EFFECT] ?? null);
}

/**
 * Soul Barrier's impact on the target, 14 ticks after the packet (ZzzCharacter.cpp:4972-4990): nothing on
 * a cloaked body, else SOUND_SOULBARRIER again and, with `thin`, the knot rebuilt at width 20.
 */
const soulBarrierImpact = (thin: boolean): Step =>
  after(SOUL_BARRIER_IMPACT, (_at, c) => {
    const to = c.target ?? c.caster;
    if (!to.transform || entityGone(to) || to.buffs?.has(CLOAK_EFFECT)) return;
    playCombat('Sound/eSoulBarrier', to.transform.pos);
    if (thin) rebuildSoulKnot(c.scene, to, SOUL_KNOT_IMPACT_WIDTH);
  });

const SHELL_FACING = (10 * Math.PI) / 180;

/**
 * MODEL_MAGIC_CAPSULE2 on the hero when a blow lands while Soul Barrier holds and the last attacker
 * (the original's AttackPlayer) faces him within 10 degrees (WSclient.cpp:3282-3291). Protect02 at the
 * default Scale 0.9, facing the attacker, LT 20, BlendMesh 0, fading over the last 10 ticks
 * (EffectRegistry.cpp:56, EffectBehaviors.cpp:73-84). The original compares raw angles with no wrap;
 * this wraps, so a bearing across 0/360 still counts.
 */
export function playSoulBarrierShell(scene: Scene, hero: Entity, attacker: Entity | null): void {
  if (!attacker?.transform || !hero.transform || attacker === hero || !hero.buffs?.has(SOUL_BARRIER_EFFECT)) return;
  const bearing = Math.atan2(hero.transform.pos.z - attacker.transform.pos.z, hero.transform.pos.x - attacker.transform.pos.x) + Math.PI / 2;
  const off = bearing - attacker.transform.rot.y;
  if (Math.abs(Math.atan2(Math.sin(off), Math.cos(off))) >= SHELL_FACING) return;
  effects.spawn('model', scene, entityPos(hero, 0, new Vector3()), {
    model: MODEL.protect2,
    seconds: ticks(20),
    scale: 0.9,
    colour: RGBS.white,
    yaw: bearing + Math.PI,
    follow: followEntity(hero, 0),
    blendMesh: 0,
    fadeTail: 0.5,
  });
}

/** SOUND_SOULBARRIER as the buff lands on a player (InsertBuffPhysicalEffect, WSclient.cpp:15484-15494). */
function soulBarrierArrives(e: Entity): void {
  if (e.playerAnimation && e.transform) playCombat('Sound/eSoulBarrier', e.transform.pos);
}

/** MODEL_ARROWSRE06 sub1's Light (0.2, 0.2, 0.9) (ZzzEffect.cpp:8191, :8309). */
const RUNE_LIGHT: RGB = [0.2, 0.2, 0.9];
const RUNE_TICKS = 40;
/** Scale 0.9 (the CreateEffect default, ZzzEffect.cpp:361-364) x1.05 a tick while LT >= 15, then x0.95 (:8226-8236). */
const RUNE_PEAK = 0.9 * Math.pow(1.05, 26);
const runeScale = (t: number): number => {
  const n = t / TICK;
  return n <= 26 ? 0.9 * Math.pow(1.05, n) : RUNE_PEAK * Math.pow(0.95, n - 26);
};
/** The last 10 ticks: Alpha x0.95 (ZzzEffect.cpp:8241) and BlendMeshLight x0.8 (ZzzObject.cpp:1903) a tick. */
const runeLight = (t: number): number => {
  const n = t / TICK;
  return n < RUNE_TICKS - 10 ? 1 : Math.pow(0.95 * 0.8, n - (RUNE_TICKS - 10));
};

/**
 * One MODEL_ARROWSRE06 sub1 on each hand, bones 28 and 37: the rune grows 0.9 -> 3.2 -> 1.56 and carries
 * two BITMAP_LIGHT cards, Scale and 0.8 Scale x 64 cm, every tick of its life (ZzzEffect.cpp:8226-8243).
 */
function handRunes(scene: Scene, e: Entity): void {
  for (const bone of HAND_BONES) {
    const at: PointSource = out => bonePos(e, bone, out, CAST_HEIGHT);
    const p = at(new Vector3());
    effects.spawn('model', scene, p, { model: MODEL.arrowsRe06, seconds: ticks(RUNE_TICKS), colour: RUNE_LIGHT, follow: at, loop: false, yaw: entityYaw(e), scaleAt: runeScale, intensity: runeLight, fadeTail: 0 });
    for (const k of [1, 0.8]) {
      effects.spawn('sprite', scene, p, { texture: TEX.flare, colour: RUNE_LIGHT, size: cm(64) * k, sizeAt: p => runeScale(p * ticks(RUNE_TICKS)), seconds: ticks(RUNE_TICKS), follow: at, fadeTail: 0 });
    }
  }
}

/** MODEL_SWELL_OF_MAGICPOWER's LifeTime (ZzzEffect.cpp:673-679). */
const SWELL_TICKS = 45;
/** Its BlendMeshLight x0.86 a tick over the last 20 (ZzzObject.cpp:1893-1896). */
const swellLight = (t: number): number => {
  const n = t / TICK;
  return n < SWELL_TICKS - 20 ? 1 : Math.pow(0.86, n - (SWELL_TICKS - 21));
};
/** The ground decals' Light (0.4, 0.3, 0.9), ramped to x1.1 by PKKey (MoveHandlers.cpp:5736-5752). */
const SWELL_DECAL: RGB = [0.44, 0.33, 0.99];
/** 2line_gost ribbons: Light (0.3, 0.2, 0.9) (ZzzEffect.cpp:8200). */
const SWELL_GHOST: RGB = [0.3, 0.2, 0.9];
/** BITMAP_LIGHT on every bone over the last 20 ticks, Scale 1.5, (0.7, 0.3, 0.9) x LT x 0.05 (ZzzEffect.cpp:8176-8187). */
const SWELL_BONE_LIGHT: RGB = [0.7, 0.3, 0.9];

/**
 * BITMAP_SHOCK_WAVE sub14 twice and BITMAP_TWLIGHT sub3 on the ground under the caster (ZzzEffect.cpp:8167-8172):
 * 5 -> 0.5 and 6 -> 1.5 tiles across over 30 ticks, the twilight turning 10 degrees a tick, light ramping in
 * over the first 10 ticks and out over the last 10 (MoveHandlers.cpp:5716-5760, 5838-5854).
 */
const swellDecals: Step = (_at, c) => {
  const follow = followEntity(c.caster, 0);
  const at = entityPos(c.caster, 0, new Vector3());
  const shock: RingOptions = { texture: TEX.shockwave, colour: SWELL_DECAL, scale: 5, grow: 0.1, seconds: ticks(30), fadeIn: 1 / 3, fadeTail: 1 / 3, follow };
  effects.spawn('ring', c.scene, at, shock);
  effects.spawn('ring', c.scene, at, shock);
  effects.spawn('ring', c.scene, at, { texture: TEX.twilight, colour: SWELL_DECAL, scale: 6, grow: 0.25, spin: 250, seconds: ticks(30), fadeIn: 1 / 3, fadeTail: 1 / 3, follow });
};

const GHOST_CLOSE = cm(60);
const GHOST_SWERVE = (65 * Math.PI) / 180;
const GHOST_PITCH_RATE = (3 * Math.PI) / 180 / TICK;

/**
 * One BITMAP_2LINE_GHOST sub1 (ZzzEffectJoint.cpp:624-645, 3721-3740): starts 300 cm out at a random angle,
 * aims at the caster's spot at its own height +/- 1..100 cm, flies 20-29 cm a tick on a heading 65 degrees
 * off the bearing (an inward spiral), pitch easing 3 degrees a tick, circling within 60 cm. The original
 * starts at absolute z 200-299; here that is 2-3 tiles over the caster's feet, so it reads on any ground.
 */
const swellGhost: Step = (_at, c) => {
  const centre = entityPos(c.caster, 0, new Vector3());
  const a = Math.random() * Math.PI * 2;
  const pos = new Vector3(centre.x + Math.cos(a) * cm(300), centre.y + cm(200 + Math.floor(Math.random() * 100)), centre.z + Math.sin(a) * cm(300));
  const targetY = pos.y + cm(1 + Math.floor(Math.random() * 100)) * (Math.random() < 0.5 ? 1 : -1);
  const speed = cm(20 + Math.floor(Math.random() * 10)) / TICK;
  let pitch = 0;
  let last = fxNow();
  const head: PointSource = out => {
    const now = fxNow();
    const dt = now - last;
    last = now;
    if (dt > 0) {
      const dx = centre.x - pos.x;
      const dz = centre.z - pos.z;
      const dist = Math.hypot(dx, dz);
      const heading = Math.atan2(dz, dx) - (dist > GHOST_CLOSE ? GHOST_SWERVE : Math.PI / 2);
      if (dist > GHOST_CLOSE) {
        const step = GHOST_PITCH_RATE * dt;
        pitch += Math.max(-step, Math.min(step, Math.atan2(targetY - pos.y, dist) - pitch));
      }
      const d = speed * dt;
      pos.x += Math.cos(heading) * Math.cos(pitch) * d;
      pos.z += Math.sin(heading) * Math.cos(pitch) * d;
      pos.y += Math.sin(pitch) * d;
    }
    return out.copyFrom(pos);
  };
  effects.spawn('joint', c.scene, pos, {
    head,
    maxTails: 15,
    width: cm(20 + Math.floor(Math.random() * 10)),
    colour: SWELL_GHOST,
    seconds: ticks(25 + Math.floor(Math.random() * 10)),
    texture: TEX.twoLineGhost,
    fadeTail: 0,
  });
};

/** The violet flare on every bone from tick 25, LT x 0.05 going 1 -> 0.05 (ZzzEffect.cpp:8176-8187). */
const swellBoneLights = (colour: RGB): Step => (_at, c) => {
  const bones = Math.max(0, (c.caster.modelObject?.gltf?.skeleton?.bones.length ?? 0) - 1);
  for (let i = 0; i < bones; i++) {
    const at: PointSource = out => bonePos(c.caster, i, out);
    effects.spawn('sprite', c.scene, at(new Vector3()), { texture: TEX.flare, colour, size: cm(64) * 1.5, seconds: ticks(20), follow: at, fadeTail: 1 });
  }
};

/**
 * Expansion of Wizardry, any caster (WSclient.cpp:4950-4964, ZzzEffect.cpp:8157-8205): MODEL_SWELL_OF_MAGICPOWER
 * on him for 45 ticks - Scale 0.9, BodyLight (0.7, 0.4, 0.9) (the render overrides the create Light,
 * ZzzObject.cpp:1888-1897) - which at ticks 0, 10, 20 lays the ground decals, on tick 0 puts a rune on each
 * hand, over ticks 0-15 sheds two ghost ribbons a tick and from tick 25 lights every bone.
 */
const swellWith = (body: RGB, boneLight: RGB): Step => (at, c) => {
  effects.spawn('model', c.scene, entityPos(c.caster, 0, new Vector3()), {
    model: MODEL.magicPowerUp,
    seconds: ticks(SWELL_TICKS),
    scale: 0.9,
    colour: body,
    follow: followEntity(c.caster, 0),
    yaw: entityYaw(c.caster),
    fadeTail: 0,
    intensity: swellLight,
  });
  repeat(3, ticks(10), swellDecals)(at, c);
  handRunes(c.scene, c.caster);
  repeat(16, TICK, seq(swellGhost, swellGhost))(at, c);
  after(ticks(SWELL_TICKS - 20), swellBoneLights(boneLight))(at, c);
};
const swellOfMagic = swellWith([0.7, 0.4, 0.9], SWELL_BONE_LIGHT);

/** JOINT_SPIRIT sub6 / sub7 and the charge's BITMAP_LIGHT, Skill 0 (ZzzEffectJoint.cpp:760-762, ZzzCharacter.cpp:5729). */
const NOVA_BLUE: RGB = [0.3, 0.3, 1];
/** Enhanced: the same blue with the red pulled out, so 72 stacked cards read blue instead of lavender-white. */
const NOVA_GRADED: RGB = [0.2, 0.35, 1];
/** `m_bySkillCount` tops out at the server's 12 stages. */
const NOVA_MAX_STAGE = 12;
/** The release fires when AttackTime reaches 15, 14 ticks after the 40 (WSclient.cpp:4847, ZzzCharacter.cpp:4139). */
const NOVA_BURST = ticks(14);
/** Heads per wave, and where MODEL_CIRCLE sub1 emits them: its fixed spot + 100 (MoveHandlers.cpp:3767-3776). */
const NOVA_HEADS = 36;
const NOVA_ORIGIN = cm(100);
/**
 * Waves drawn, spread over the charge's count+1 ticks. The original's 13 at a full charge (468 heads, ~94
 * ribbons) took the 5070 from 60 to 26 fps and white-washed the screen; 4 keep the burst's length and reach.
 */
const NOVA_DRAWN_WAVES = 4;
/** Angle[0] = -10: the heads leave 10 degrees above level. */
const NOVA_PITCH = (10 * Math.PI) / 180;
const NOVA_HEAD_TICKS = 20;
/** Velocity 50 (sub6) or 10 (sub7) cm a tick, +5 after every move (ZzzEffectJoint.cpp:3946): tiles out after t seconds. */
const novaReach = (v0: number, t: number): number => ((v0 - 2.5) / 4) * t + 15.625 * t * t;
/** The head's BITMAP_LIGHT, Scale 4 + (20 - LifeTime) / 5 of 64 cm (ZzzEffectJoint.cpp:3940). */
const novaCardSize = (t: number): number => 4 + t / TICK / 5;
/** Its Light x1/1.2 a tick below LifeTime 10 (ZzzEffectJoint.cpp:3922-3926). */
const novaCardLight = (t: number): number => {
  const n = t / TICK;
  return n <= 10 ? 1 : Math.pow(1 / 1.2, n - 10);
};

/**
 * One JOINT_SPIRIT head from `start` at `yaw`, pitched 10 degrees up: its flare card every tick and, for one
 * sub6 in five (PKKey = rand % 5, ZzzEffectJoint.cpp:747-752), the JointSpirit01 ribbon, width 60, additive,
 * MaxTails 5 (4 quads). sub7 draws no ribbon at all: RenderFace 0 is skipped (:768, :6997).
 */
function novaHead(scene: Scene, start: Vector3, yaw: number, v0: number, ribbon: boolean, colour: RGB = NOVA_BLUE): void {
  const head = novaPath(start, yaw, v0);
  const seconds = ticks(NOVA_HEAD_TICKS);
  effects.spawn('sprite', scene, start, { texture: TEX.flare, colour, size: cm(64), sizeAt: p => novaCardSize(p * seconds), intensity: p => novaCardLight(p * seconds), seconds, follow: head, fadeTail: 0 });
  if (ribbon) effects.spawn('joint', scene, start, { head, maxTails: 4, width: cm(60), colour, texture: TEX.jointSpirit, seconds, fadeTail: 0.5 });
}

/** Where a head leaving `start` at `yaw`, pitched 10 degrees up, is now. */
function novaPath(start: Vector3, yaw: number, v0: number): PointSource {
  const f = forwardOf(yaw);
  const dx = f.x * Math.cos(NOVA_PITCH);
  const dy = Math.sin(NOVA_PITCH);
  const dz = f.z * Math.cos(NOVA_PITCH);
  const t0 = fxNow();
  return out => {
    const d = novaReach(v0, fxNow() - t0);
    return out.set(start.x + dx * d, start.y + dy * d, start.z + dz * d);
  };
}

/**
 * Nova's release, any caster (ZzzCharacter.cpp:4435-4439): 14 ticks after the packet, eHellFire2_1 stops,
 * eHellFire2_2 plays and an invisible MODEL_CIRCLE sub1 (HiddenMesh -2, ZzzEffect.cpp:2145-2150) at the
 * caster's feet emits count+1 waves of 36 sub6 heads a tick apart, at yaw i x (10..19) degrees; the last wave
 * adds 36 slow sub7 heads in an exact 10 degree ring (MoveHandlers.cpp:3764-3785).
 */
const novaBurstWith = (colour: RGB, extra?: (c: SkillContext, start: Vector3) => void): Step =>
  after(NOVA_BURST, (_at, c) => {
    const e = c.caster;
    if (!e.transform || entityGone(e)) return;
    stopCombat('Sound/eHellFire2_1');
    playCombat('Sound/eHellFire2_2', e.transform.pos);
    const start = entityPos(e, NOVA_ORIGIN, new Vector3());
    const count = Math.min(NOVA_MAX_STAGE, e.netId === undefined ? 0 : novaStageOf(e.netId));
    const waves = Math.min(count + 1, NOVA_DRAWN_WAVES);
    for (let k = 0; k < waves; k++) {
      const w = waves === 1 ? 0 : Math.round((k * count) / (waves - 1));
      const last = w === count;
      const wave = () => {
        for (let i = 0; i < NOVA_HEADS; i++) {
          novaHead(c.scene, start, (i * (10 + Math.floor(Math.random() * 10)) * Math.PI) / 180, 50, Math.random() < 0.2, colour);
          if (last) novaHead(c.scene, start, (i * 10 * Math.PI) / 180, 10, false, colour);
        }
      };
      if (w === 0) wave();
      else delay(w * TICK, wave);
    }
    extra?.(c, start);
  });
const novaBurst = novaBurstWith(NOVA_BLUE);

/** The charge runs while the caster is in HELL_BEGIN or HELL_START (ZzzCharacter.cpp:5727). */
function inNovaCharge(e: Entity): boolean {
  if (entityGone(e)) return false;
  const a = e.playerAnimation?.action;
  return a === PlayerAction.PLAYER_SKILL_HELL_BEGIN || a === PlayerAction.PLAYER_SKILL_HELL_START || (!!e.localPlayer && combat.novaCharging);
}

/** Even bones 0..38 carry the charge (ZzzCharacter.cpp:5733). */
const NOVA_CHARGE_BONES = 40;
/**
 * BITMAP_LIGHT sub6 at Scale 1.3 + 0.08 count: 64 cm x U(0.5, 1.0), LT 10-19, rising 2.5 cm a tick, Scale and
 * Light x0.95 a tick (ZzzEffectParticle.cpp:3178-3183, 8016-8034). One recipe per stage, built once.
 */
const novaChargeMotes: ParticleRecipe[] = [];
const novaChargeGraded: ParticleRecipe[] = [];
function novaChargeRecipe(count: number, graded = false): ParticleRecipe {
  const cache = graded ? novaChargeGraded : novaChargeMotes;
  return (cache[count] ??= {
    texture: TEX.flare,
    colour: graded ? NOVA_GRADED : NOVA_BLUE,
    size: cm(64) * 0.75 * (1.3 + count * 0.08),
    sizeJitter: 1 / 3,
    life: ticks(19),
    lifeJitter: 9 / 19,
    box: [0.01, 0.01, 0.01],
    dir1: [0, 1, 0],
    dir2: [0, 1, 0],
    power: perTick(2.5),
    powerJitter: 0,
    gravity: 0,
    endScale: Math.pow(0.95, 14.5),
    capacity: 2048,
  });
}

/** CreateForce's JOINT_HEALING sub8 (ZzzEffect.cpp:90-104, ZzzEffectJoint.cpp:510-518, 3632-3662). */
const FORCE_RADIUS = cm(500);
const FORCE_TICKS = 17;
const FORCE_TURN = (10 * Math.PI) / 180;
/** Its Light x1/1.8 a tick over the last 6 ticks, which also dims the head's card. */
const forceLight = (t: number): number => {
  const n = t / TICK;
  return n <= 11 ? 1 : Math.pow(1 / 1.8, n - 11);
};

/**
 * One sub8 comet: from 5 m out at a random yaw and a 0-89 degree elevation, +120, heading back at the feet;
 * Velocity 0 gaining 4 cm a tick, homing on the feet + 100 by up to 10 degrees a tick while LifeTime > 10.
 * Two quads of JointEnergy01 at width 10 drawn over everything, and a 64 cm flare card at the head.
 */
function forceComet(scene: Scene, feet: Vector3, ribbon: boolean, graded = false): void {
  const yaw = Math.random() * Math.PI * 2;
  const elev = (Math.floor(Math.random() * 90) * Math.PI) / 180;
  const pos = new Vector3(feet.x + Math.cos(yaw) * Math.cos(elev) * FORCE_RADIUS, feet.y + Math.sin(elev) * FORCE_RADIUS + cm(120), feet.z + Math.sin(yaw) * Math.cos(elev) * FORCE_RADIUS);
  const prev = pos.clone();
  const tx = feet.x;
  const ty = feet.y + cm(100);
  const tz = feet.z;
  let heading = yaw + Math.PI;
  let pitch = -elev;
  let vel = 0;
  let n = 0;
  let at = -1;
  const t0 = fxNow();
  const tick = () => {
    prev.copyFrom(pos);
    const d = cm(vel);
    pos.x += Math.cos(heading) * Math.cos(pitch) * d;
    pos.y += Math.sin(pitch) * d;
    pos.z += Math.sin(heading) * Math.cos(pitch) * d;
    vel += 4;
    if (n < FORCE_TICKS - 10) {
      const turn = Math.atan2(tz - pos.z, tx - pos.x) - heading;
      heading += Math.max(-FORCE_TURN, Math.min(FORCE_TURN, Math.atan2(Math.sin(turn), Math.cos(turn))));
      pitch += Math.max(-FORCE_TURN, Math.min(FORCE_TURN, Math.atan2(ty - pos.y, Math.hypot(tx - pos.x, tz - pos.z)) - pitch));
    }
    n++;
  };
  const head: PointSource = out => {
    const now = fxNow();
    if (now !== at) {
      at = now;
      const due = Math.ceil((now - t0) / TICK);
      while (n < due) tick();
    }
    const k = Math.min(1, Math.max(0, (now - t0) / TICK - (n - 1)));
    return Vector3.LerpToRef(prev, pos, k, out);
  };
  const blue = Math.floor(Math.random() * 128) / 255;
  const colour: RGB = graded ? [0.3, 0.45, 0.6 + blue] : [0.5, 0.5, 0.5 + blue];
  const seconds = ticks(FORCE_TICKS);
  if (ribbon) effects.spawn('joint', scene, pos, { head, maxTails: 2, width: cm(10), colour, texture: TEX.jointEnergy, seconds, fadeTail: 6 / FORCE_TICKS, onTop: true });
  effects.spawn('sprite', scene, pos, { texture: TEX.flare, colour, size: cm(64), intensity: p => forceLight(p * seconds), seconds, follow: head, fadeTail: 0 });
}

/** When each caster's charge last ticked: a second 58 while one runs must not double it. */
const novaChargeTicked = new WeakMap<Entity, number>();
const bonePoint = new Vector3();
const feetPoint = new Vector3();

/**
 * Nova's charge, any caster (ZzzCharacter.cpp:5727-5748): every tick in HELL_BEGIN or HELL_START, count + 1
 * motes on each even bone 0..38 and three force comets onto the feet. `count` is the server's stage.
 */
function novaChargeTick(scene: Scene, e: Entity, graded: boolean): void {
  const step = () => {
    if (!inNovaCharge(e)) return;
    novaChargeTicked.set(e, fxNow());
    const count = Math.min(NOVA_MAX_STAGE, e.netId === undefined ? 0 : novaStageOf(e.netId));
    const recipe = novaChargeRecipe(count, graded);
    const bones = Math.min(NOVA_CHARGE_BONES, (e.modelObject?.gltf?.skeleton?.bones.length ?? 1) - 1);
    for (let i = 0; i < bones; i += 2) emitBurst(scene, recipe, bonePos(e, i, bonePoint), count + 1);
    entityPos(e, 0, feetPoint);
    // One ribbon a tick, not three: 51 live greased lines cost 1.7 ms a frame for two 10 cm quads behind each card.
    for (let j = 0; j < 3; j++) forceComet(scene, feetPoint, j === 0, graded);
    delay(TICK, step);
  };
  step();
}

/** The charge starts on the 58 echo for every caster, the hero included, with SOUND_NUKE1 (WSclient.cpp:4833-4837). */
const novaChargeWith = (graded: boolean, extra?: (c: SkillContext) => void): Step => (_at, c) => {
  const e = c.caster;
  // Everyone else's plays with the packet (logic.ts playCastAnimation); the hero's cast path plays none.
  if (e.localPlayer && e.transform) playCombat('Sound/eHellFire2_1', e.transform.pos);
  const last = novaChargeTicked.get(e);
  if (last !== undefined && fxNow() - last < 2 * TICK) return;
  novaChargeTick(c.scene, e, graded);
  extra?.(c);
};
const novaCharge = novaChargeWith(false);

/**
 * Earth Prison has no source: Season 6 only names EFFECT_EARTH_PRISON (_enum.h:4034). It is built from the
 * original's own stone ring, the Dark Horse earthshake's six MODEL_GROUND_STONE / STONE2 at 60 degree steps
 * from a random start (GOBoid.cpp:744-761), round the target instead of the horse.
 */
const EARTH_PRISON_RADIUS = 0.9;
/** BITMAP_SMOKE sub11 in (1, 0.8, 0.6) (MoveHandlers.cpp:5700-5702). */
const STONE_SMOKE: ParticleRecipe = { ...SMOKE, colour: [0.25, 0.18, 0.12], colourEnd: [0.1, 0.08, 0.06] };
const EARTH_BLOCKED = TW_NOMOVE | TW_NOGROUND | TW_WATER;

/**
 * Each stone (ZzzEffect.cpp:3480-3521, MoveHandlers.cpp:5688-5712): skipped on a NOMOVE, NOGROUND or water
 * tile; LT 40, Scale 1.2-1.5 (STONE2 1.0-1.3), random yaw, its clip at 0.3 a tick, opaque; smoke and a stone
 * chip each tick at LT 36-33, 60 cm off it and 50 up; Alpha x1/1.3 a tick over the last 8.
 */
const earthPrisonWith = (onStone?: (p: Vector3, c: SkillContext) => void): Step => (at, c) => {
  const world = storeRef().world;
  const feet = at.clone();
  feet.y -= IMPACT_HEIGHT;
  let a = Math.random() * Math.PI * 2;
  for (let i = 0; i < 6; i++) {
    a += Math.PI / 3;
    const x = feet.x + Math.cos(a) * EARTH_PRISON_RADIUS;
    const z = feet.z + Math.sin(a) * EARTH_PRISON_RADIUS;
    if (world && world.getTerrainFlag(Math.floor(x), Math.floor(z)) & EARTH_BLOCKED) continue;
    const p = new Vector3(x, world ? world.getTerrainHeight(x, z) : feet.y, z);
    const second = Math.random() < 0.5;
    effects.spawn('model', c.scene, p, {
      model: second ? MODEL.groundStone2 : MODEL.groundStone,
      seconds: ticks(40),
      scale: (second ? 1 : 1.2) + Math.floor(Math.random() * 30) / 100,
      yaw: Math.random() * Math.PI * 2,
      colour: RGBS.white,
      blendMesh: -1,
      fadeTail: 8 / 40,
    });
    const chip = new Vector3(x + cm(60), p.y + cm(50), z - cm(60));
    after(ticks(4), repeat(4, TICK, seq(particles({ recipe: STONE_SMOKE, count: 1 }), stones(1, 0.1))))(chip, c);
    onStone?.(p, c);
  }
  particles({ recipe: DUST, count: 20 })(feet, c);
};
const earthPrison = earthPrisonWith();

// ---- dw3 enhanced (the graded tiers) --------------------------------------------

/** The knot's blue as it reads on screen: flareBlue under its white Light. */
const SOUL_SEAL: RGB = [0.35, 0.7, 1];
/** The shell a little deeper than the knot: three Protect02 at once wash to white at the knot's own blue. */
const SOUL_SHELL: RGB = [0.2, 0.55, 1];
const SOUL_SEAL_MOTES: ParticleRecipe = { ...SOUL_MOTES, colour: SOUL_SEAL, size: 0.2, life: 1, power: 0.7, box: [0.45, 0.6, 0.45], endScale: 0.4 };

/**
 * Enhanced: the impact's width-20 rebuild read as the barrier sealing - a blue flare at the chest, the
 * hit shell's Protect02 closing round the body from three sides, a blue pool on the ground and motes lifting off.
 */
const soulBarrierSeal: Step = after(SOUL_BARRIER_IMPACT, (_at, c) => {
  const to = c.target ?? c.caster;
  if (!to.transform || entityGone(to) || to.buffs?.has(CLOAK_EFFECT)) return;
  const chest = followEntity(to, SOUL_KNOT.base);
  const feet = followEntity(to, 0);
  const p = chest(new Vector3());
  effects.spawn('sprite', c.scene, p, { texture: TEX.flareBlue, colour: SOUL_SEAL, size: 2.2, seconds: 0.4, grow: 1.4, growFrom: 0.4, fadeTail: 0.6, follow: chest });
  for (let i = 0; i < 3; i++) {
    const yaw = entityYaw(to) + (i * 2 * Math.PI) / 3;
    effects.spawn('model', c.scene, feet(new Vector3()), { model: MODEL.protect2, seconds: 0.6, scale: 0.8, grow: 0.85, colour: SOUL_SHELL, alpha: 0.7, yaw, follow: feet, blendMesh: 0, fadeIn: 0.3, fadeTail: 0.6 });
  }
  effects.spawn('ring', c.scene, feet(new Vector3()), { texture: TEX.flareBlue, colour: SOUL_SEAL, scale: 2.4, grow: 1.2, seconds: 0.8, fadeIn: 0.15, fadeTail: 0.7, follow: feet });
  effects.spawn('particles', c.scene, p, { recipe: SOUL_SEAL_MOTES, count: 14, follow: chest });
});

/** Swell tints held saturated: the Classic (0.7, 0.4, 0.9) body and bone light wash to pink-white on the graded buffer. */
const SWELL_BODY_GRADED: RGB = [0.5, 0.25, 0.95];
const SWELL_BONE_GRADED: RGB = [0.3, 0.12, 1];
/** Violet sparks lifting off the gathering decals over the ghosts' 16 ticks. */
const SWELL_EMBERS: ParticleRecipe = {
  texture: TEX.flare,
  colour: [0.6, 0.35, 1],
  colourEnd: [0.25, 0.1, 0.6],
  size: 0.28,
  sizeJitter: 0.4,
  life: 0.9,
  lifeJitter: 0.3,
  power: 1.1,
  powerJitter: 0.4,
  gravity: 0.4,
  box: [1.6, 0.05, 1.6],
  dir1: [-0.15, 1, -0.15],
  dir2: [0.15, 1, 0.15],
  endScale: 0.3,
};

/**
 * Enhanced Expansion of Wizardry: the same effect in saturated violet, embers rising off the decals while
 * the ghosts gather, and a flare at the chest as the bone lights take over at tick 25.
 */
const swellEnhanced: Step = (at, c) => {
  swellWith(SWELL_BODY_GRADED, SWELL_BONE_GRADED)(at, c);
  const feet = followEntity(c.caster, 0);
  effects.spawn('particles', c.scene, feet(new Vector3()), { recipe: SWELL_EMBERS, rate: 40, seconds: ticks(20), follow: feet });
  after(ticks(SWELL_TICKS - 20), (_p, k) => {
    const chest = followEntity(k.caster, IMPACT_HEIGHT);
    effects.spawn('sprite', k.scene, chest(new Vector3()), { texture: TEX.flare, colour: [0.55, 0.3, 1], size: 1.8, seconds: 0.5, grow: 1.3, growFrom: 0.4, fadeTail: 0.7, follow: chest });
  })(at, c);
};

/** Nova charge, Enhanced: electric chips crackling over the body, more of them as the stage climbs. */
const NOVA_CRACKLE: ParticleRecipe = {
  ...ENERGY_CHIPS,
  colour: [0.35, 0.6, 1],
  size: 0.32,
  sizeJitter: 0.4,
  life: 0.22,
  lifeJitter: 0.3,
  box: [0.3, 0.75, 0.3],
  power: 0.8,
  capacity: 256,
};
/** Seconds between the charge's ground pools; each lives two of these, so their fades sum to a steady glow. */
const NOVA_POOL_EVERY = 0.25;
const chargeLightAt = new Vector3();

/**
 * Enhanced Nova charge: the Classic charge in the graded blue, plus a blue pool under the caster that widens
 * with the stage, chips crackling over the body and the charge's light, held until the charge ends.
 */
const novaChargeEnhanced: Step = novaChargeWith(true, c => {
  const e = c.caster;
  const done = () => !inNovaCharge(e);
  const stage = () => Math.min(NOVA_MAX_STAGE, e.netId === undefined ? 0 : novaStageOf(e.netId));
  const feet = followEntity(e, 0);
  const chest = followEntity(e, 1);
  effects.spawn('particles', c.scene, chest(new Vector3()), { recipe: NOVA_CRACKLE, rate: 12, seconds: 10, follow: chest, until: done, rateScale: () => 1 + stage() / 2 });
  const light = lighting.skillHold(c.scene, 58, out => {
    chest(chargeLightAt);
    out.x = chargeLightAt.x;
    out.y = chargeLightAt.y;
    out.z = chargeLightAt.z;
  });
  const pool = () => {
    if (done()) {
      light?.stop();
      return;
    }
    const s = stage();
    effects.spawn('ring', c.scene, feet(new Vector3()), { texture: TEX.flareBlue, colour: NOVA_GRADED, scale: 2.2 + s * 0.2, seconds: 2 * NOVA_POOL_EVERY, fadeIn: 0.5, fadeTail: 0.5, follow: feet });
    delay(NOVA_POOL_EVERY, pool);
  };
  pool();
});

/** Nova burst, Enhanced: blue chips thrown flat from the core with the first wave. */
const NOVA_SPARKS: ParticleRecipe = {
  texture: TEX.flare,
  colour: [0.45, 0.65, 1],
  colourEnd: [0.15, 0.3, 1],
  size: 0.22,
  sizeJitter: 0.4,
  life: 0.5,
  lifeJitter: 0.3,
  power: 9,
  powerJitter: 0.5,
  gravity: -3,
  box: [0.1, 0.1, 0.1],
  dir1: [-1, 0.05, -1],
  dir2: [1, 0.35, 1],
  endScale: 0.3,
  capacity: 128,
};
/** Dust blown flat off the ground by the burst, kept grey: warm additive dust reads as sparks next to the blue core. */
const NOVA_DUST: ParticleRecipe = { ...DUST, colour: [0.22, 0.22, 0.25], colourEnd: [0.12, 0.12, 0.14], power: 3, box: [0.6, 0.02, 0.6], dir1: [-1, 0.05, -1], dir2: [1, 0.25, 1] };
/** Heads that carry the burst's light out on Ultra, a quarter turn apart. */
const NOVA_LIT_HEADS = 4;

/**
 * Enhanced Nova burst: the Classic waves in the graded blue, and with the first one a shock ring racing over
 * the ground as far as the heads' first quarter second, a blue flash pooled under the core, chips thrown
 * flat and dust kicked off the ground; on Ultra four heads of the first wave carry the light out.
 */
const novaBurstEnhanced: Step = novaBurstWith(NOVA_GRADED, (c, start) => {
  const feet = entityPos(c.caster, 0, new Vector3());
  effects.spawn('ring', c.scene, feet, { texture: TEX.shockwave, colour: NOVA_GRADED, scale: 8, growFrom: 0.15, grow: 1, seconds: 0.35, fadeTail: 0.6 });
  effects.spawn('ring', c.scene, feet, { texture: TEX.flareBlue, colour: NOVA_GRADED, scale: 5, growFrom: 0.5, grow: 1.1, seconds: 0.5, fadeTail: 0.8 });
  effects.spawn('particles', c.scene, start, { recipe: NOVA_SPARKS, count: 40 });
  effects.spawn('particles', c.scene, feet, { recipe: NOVA_DUST, count: 14 });
  const yaw = entityYaw(c.caster);
  for (let i = 0; i < NOVA_LIT_HEADS; i++) {
    const head = novaPath(start, yaw + (i * 2 * Math.PI) / NOVA_LIT_HEADS, 50);
    const at = new Vector3();
    lighting.skillTrail(c.scene, 40, out => {
      head(at);
      out.x = at.x;
      out.y = at.y;
      out.z = at.z;
    });
  }
});

/** Earth Prison, Enhanced: the ground split under the ring, dust and chips burst from each stone's base. */
const PRISON_CRACK: RGB = [0.45, 0.3, 0.16];
const PRISON_DUST: ParticleRecipe = { ...DUST, colour: [0.4, 0.33, 0.24], size: 0.8, life: 0.9, power: 1.2, box: [0.25, 0.05, 0.25], dir1: [-0.8, 0.4, -0.8], dir2: [0.8, 1, 0.8] };

/**
 * Enhanced Earth Prison: every Classic stone, each breaking out of the ground in a burst of dust and chips,
 * and the ground under the ring split by a crack mark glowing the stones' dust tint.
 */
const earthPrisonEnhanced: Step = seq(
  earthPrisonWith((p, c) => {
    particles({ recipe: PRISON_DUST, count: 6 })(p, c);
    stones(2, 0.25)(p, c);
  }),
  (at, c) => {
    const feet = at.clone();
    feet.y -= IMPACT_HEIGHT;
    model({ model: MODEL.knightPlanCrack, seconds: ticks(40), scale: 1.3, colour: PRISON_CRACK, flat: true, yaw: Math.random() * Math.PI * 2, fadeTail: 0.3 })(feet, c);
  }
);

// ---- persistent buff visuals (MagicEffectStatus) ----------------------------------

/** The parts of a buff's look; `keepLook` adds the wearer (`follow`, `bone`, `boneCount`, `until`). */
type BuffLook = (entity: Entity, scene: Scene) => Partial<AuraOptions>;

/** The knot the five green MODEL_SPEARSKILL sub4 joints run: radius 80, `z = 110 + 120 v.z`, width 20, Light (0.4, 0.8, 0.2) (ZzzEffectJoint.cpp:1553, :4470). */
const GREEN_KNOT: SpearJoints = { count: 5, width: 0.2, colour: [0.4, 0.8, 0.2], radius: 0.8, base: 1.1, lift: 1.2, flare: true };
/** Soul Barrier's five sub0 joints: white, width 50 from the packet path (WSclient.cpp:15491), 20 once a seen impact rebuilds them; `z = target + 10 + 110 + 120 v.z` (ZzzEffectJoint.cpp:4504, :4523). */
const SOUL_KNOT: SpearJoints = { count: 5, width: 0.5, colour: RGBS.white, radius: 0.8, base: 1.2, lift: 1.2, flare: true };
/** A seal's three sub10 joints: radius 60, `z = 50 + 60 v.z`, width 12, Light (1, 0.6, 0.6), the bujuckline sheet (:1559, :4480). */
const SEAL_KNOT: SpearJoints = { count: 3, width: 0.12, colour: [1, 0.6, 0.6], texture: TEX.luckySeal, radius: 0.6, base: 0.5, lift: 0.6 };

/** The weapon link bones (weaponAttachment.ts) and the two above each: `LinkBone`, `LinkBone - 6`, `LinkBone - 7` (ZzzCharacter.cpp:10777). */
const HAND_SHINY_BONES = [33, 27, 26, 42, 36, 35] as const;
/** `g_byUpperBoneLocation` (ZzzEffect.cpp:34). */
const UPPER_BONES = [25, 26, 27, 20, 34, 35, 36] as const;
/** Bip01 R Hand 28, L Hand 37: where the crit flare and the magic rune land. */
const HAND_BONES = [28, 37] as const;
/** The Ourforces glow's 17 bones, in three breathing groups (ZzzEffect.cpp:9602-9636). */
const OURFORCES_BONES = [12, 17, 5, 10, 36, 27, 37, 28, 11, 35, 2, 3, 36, 20, 27, 4, 26] as const;
const OURFORCES_SLOW = new Set([5, 12, 7, 8, 9, 14, 15, 16]);
const ourforcesBreathe = (t: number, i: number): number =>
  i < 3 ? (Math.sin(t * 10) + 1) * 0.25 + 0.2 : OURFORCES_SLOW.has(i) ? (Math.sin(t * 5) + 1) * 0.25 + 0.5 : (Math.sin(t * 10) + 1) * 0.3 + 0.3;
const OURFORCES_GLOW: BoneGlow = { bones: OURFORCES_BONES, texture: TEX.flareRed, colour: RGBS.white, size: 0.96, breathe: ourforcesBreathe };
/** Swell of Magic Power: BITMAP_LIGHT 1.8 on every bone, `(0.7, 0.3, 0.9) * (|sin t| + 0.2) * 0.5` (ZzzEffect.cpp:9316). */
const MAGIC_GLOW: BoneGlow = { bones: 'all', texture: TEX.flare, colour: [0.7, 0.3, 0.9], size: 1.15, breathe: t => (Math.abs(Math.sin(t)) + 0.2) * 0.5 };

/**
 * Swell of Magic Power's buff look: every bone glows, and every 6 s from 6 s after it lands the hand runes
 * (ZzzEffect.cpp:8298-8316, :9307-9328). None on a cloaked body (ZzzCharacter.cpp:10950-10965).
 */
const swellBuff: BuffLook = (e, s) =>
  e.buffs?.has(CLOAK_EFFECT) ? {} : { boneGlow: MAGIC_GLOW, pulse: { every: 6, first: 6, fire: () => handRunes(s, e) } };

/**
 * Keyed by OpenMU MagicEffectNumber, which is the original's `eBuffState`
 * value for value (documentation/buff_visuals): the look the original keeps
 * on a body while the effect holds (WSclient.cpp InsertBuffPhysicalEffect
 * :15466, the per-frame block ZzzCharacter.cpp:10770-10990). The green knot
 * of 1 / 2 / 3 is one shared set (SHARED_LOOKS). An id with no row has no
 * body look in the original either; the mastery ids OpenMU sends on their
 * own (135, 138, 139, 148, 153-155) take their base effect's look.
 */
export const BUFF_VISUALS: Partial<Record<number, BuffLook>> = {
  // 1 Greater Damage, 3 Elf Soldier: BITMAP_SHINY+1 on the hands and forearms, `L * (1, 0.3, 0.2)`, plus the shared knot.
  1: () => ({ handShiny: { bones: HAND_SHINY_BONES, colour: [1, 0.3, 0.2] } }),
  3: () => ({ handShiny: { bones: HAND_SHINY_BONES, colour: [1, 0.3, 0.2] } }),
  // 2 Greater Defense: the shared knot only.
  // 4 Soul Barrier: five white sub0 joints.
  4: e => ({ spearJoints: { ...SOUL_KNOT, width: soulKnotWidth.get(e) ?? SOUL_KNOT.width } }),
  // 5 Critical Damage Increase (148 its mastery): the weapon helices every 1.2 s (critPulse).
  5: (e, s) => ({ pulse: { every: 1.2, fire: () => critPulse(s, e) } }),
  148: (e, s) => ({ pulse: { every: 1.2, fire: () => critPulse(s, e) } }),
  // 7 AG recovery: the orbiting healing rings.
  7: () => ({ healingRings: true }),
  // 8 Greater Fortitude / Swell Life (135 its proficiency): orange motes off the upper body.
  8: () => ({ boneMotes: { bones: UPPER_BONES, colour: [1, 0.5, 0.1] } }),
  135: () => ({ boneMotes: { bones: UPPER_BONES, colour: [1, 0.5, 0.1] } }),
  // 29-31 the seals: three pink ribbons low round the legs.
  29: () => ({ spearJoints: SEAL_KNOT }),
  30: () => ({ spearJoints: SEAL_KNOT }),
  31: () => ({ spearJoints: SEAL_KNOT }),
  // 0x39 Freeze (eDeBuff_Harden): the ice shell.
  57: () => ({ iceShell: true }),
  // 0x3A Defense reduction (Fire Slash): BITMAP_SKULL sub0, hidden under Cloaking (18), and eBloodAttack at the body as
  // the debuff lands (RegisterBuff -> InsertBuffPhysicalEffect, WSclient.cpp:15522-15529).
  58: e => {
    if (e.transform) playCombat('Sound/eBloodAttack', { x: e.transform.pos.x, z: e.transform.pos.z });
    return { skull: { hidden: () => !!e.buffs?.has(18), scale: () => Math.abs(e.modelObject?.node.scaling.x ?? 1) || 1 } };
  },
  // 0x3D Stun: three ribbons climbing off the head, once.
  61: () => ({ stun: true }),
  // 0x47 Reflection (eBuff_Thorns): rising pin lights.
  71: () => ({ pins: { colour: [0.9, 0.6, 0.1] } }),
  // 0x48 Sleep: violet water drops off random bones (the insert path's (0.7,0.1,0.9), WSclient.cpp:15575).
  72: () => ({ sleepDrops: { colour: [0.7, 0.1, 0.9] } }),
  // 0x49 Blind: black cra_04 smoke off random bones.
  73: () => ({ blindSmoke: true }),
  // 74 eDeBuff_NeilDOT (Requiem) and 75 eDeBuff_SahamuttDOT (Explosion) (ZzzCharacter.cpp:10932-10948).
  74: () => ({ neilSparks: true }),
  75: () => ({ smoulder: true }),
  // 0x4C Weakness, 0x4D Innovation: shiny drops (with their flare01 underlay) and falling pin lights off random bones.
  76: () => ({ boneSparks: { colour: [1.4, 0.2, 0.2], underlay: true, pins: true } }),
  77: () => ({ boneSparks: { colour: [0.25, 1, 0.7], underlay: true, pins: true } }),
  // 0x51 Berserker: hand auroras and body marks.
  81: () => ({ berserk: true }),
  // 0x52 Wiz Enhance / Swell of Magic Power (138 / 139 its strengthener and mastery): every bone glows violet, a rune on the hands every 6 s.
  82: swellBuff,
  138: swellBuff,
  139: swellBuff,
  // 0x56 Cold (eDeBuff_BlowOfDestruction, Strike of Destruction and Chain Drive): the ice at the feet, once.
  86: (e, s) => ({ pulse: { every: Infinity, fire: () => coldIce(s, e) } }),
  // 129-131 Ourforces (Rage Fighter): the red glow on 17 bones; 153-155 their power-ups.
  129: () => ({ boneGlow: OURFORCES_GLOW }),
  130: () => ({ boneGlow: OURFORCES_GLOW }),
  131: () => ({ boneGlow: OURFORCES_GLOW }),
  153: () => ({ boneGlow: OURFORCES_GLOW }),
  154: () => ({ boneGlow: OURFORCES_GLOW }),
  155: () => ({ boneGlow: OURFORCES_GLOW }),
};

/**
 * One look kept up while any of its ids holds: the original keeps a single
 * set of five green joints on a body under Attack, Defense or HelpNpc
 * (`ShouldKeepAuraJointAlive`, ZzzEffectJoint.cpp:4440), never a second.
 */
const SHARED_LOOKS: readonly { key: number; ids: readonly number[]; look: BuffLook }[] = [
  { key: -1, ids: [1, 2, 3], look: () => ({ spearJoints: GREEN_KNOT }) },
];

const buffHandles = new Map<Entity, Map<number, EffectHandle>>();

function keepLook(scene: Scene, entity: Entity, key: number, look: BuffLook | null): void {
  let byKey = buffHandles.get(entity);
  const have = byKey?.get(key);
  if (have && (!look || !have.alive)) {
    have.stop();
    byKey!.delete(key);
  }
  if (!look) {
    if (byKey && byKey.size === 0) buffHandles.delete(entity);
    return;
  }
  if (have?.alive || !entity.transform) return;
  if (!byKey) {
    byKey = new Map();
    buffHandles.set(entity, byKey);
  }
  const handle = effects.spawn('aura', scene, entityPos(entity, 0, new Vector3()), {
    ...look(entity, scene),
    follow: out => entityPos(entity, 0, out),
    bone: (mu, out) => bonePos(entity, mu, out),
    boneCount: () => Math.max(0, (entity.modelObject?.gltf?.skeleton?.bones.length ?? 0) - 1),
    until: () => entityGone(entity),
  });
  byKey.set(key, handle);
}

/** Command: keep (or drop) the persistent look of `effectId` on `entity`, whose `buffs` set is already up to date. */
export function setBuffVisual(scene: Scene, entity: Entity, effectId: number, active: boolean): void {
  if (effectId === SOUL_BARRIER_EFFECT) {
    // Every arrival deletes the knot and redraws it at the packet's width 50, with the sound.
    soulKnotWidth.delete(entity);
    if (active) {
      soulBarrierArrives(entity);
      rebuildSoulKnot(scene, entity, null);
      return;
    }
  }
  keepLook(scene, entity, effectId, active ? (BUFF_VISUALS[effectId] ?? null) : null);
  for (const shared of SHARED_LOOKS) {
    if (!shared.ids.includes(effectId)) continue;
    const on = active || shared.ids.some(id => entity.buffs?.has(id));
    keepLook(scene, entity, shared.key, on ? shared.look : null);
  }
}

/** Drop every buff look on an entity that left (despawn, out of scope). */
export function clearBuffVisuals(entity: Entity): void {
  const byEffect = buffHandles.get(entity);
  if (!byEffect) return;
  for (const h of byEffect.values()) h.stop();
  buffHandles.delete(entity);
}

export const wizardSkills: Partial<Record<number, SkillVisual>> = {
  // 1 Poison: at the release, MODEL_POISON + 10 BITMAP_SMOKE sub1 at the target's feet (poisonCloud).
  1: { impact: poisonCloud(), enhanced: { impact: poisonCloud(poisonImproved) } },
  // 2 Meteorite: at the release, MODEL_FIRE sub0 falls on the target's feet; 6 chips and the explosion (meteor).
  // Enhanced: the same fall with a glow and embers, and a fuller landing (meteorImpact).
  2: {
    impact: meteor(meteorLanding()),
    enhanced: { impact: meteor(meteorImpact, METEOR_LOOK) },
  },
  // 3 Lightning: SOUND_THUNDER01 at cast; per frame JOINT_THUNDER weaponBone → target (width 50 + width 10,
  // LT 2, MaxTails 50, Vel 50) + BITMAP_ENERGY particles at the bone. Bolts re-roll every 2 ticks for the clip.
  3: {
    impact: (at, c) => {
      const from = weaponBone(c.caster);
      const to = c.target ? followEntity(c.target, IMPACT_HEIGHT) : at;
      effects.spawn('joint', c.scene, at, { from, to, colour: RGBS.arc, seconds: ticks(10), width: cm(50), segments: 24, forks: 2, jitter: 0.1, texture: TEX.jointThunder, textureRepeats: 2, textureScroll: 1 });
      effects.spawn('joint', c.scene, at, { from, to, colour: RGBS.white, seconds: ticks(10), width: cm(10), segments: 24, jitter: 0.12, texture: TEX.jointThunder, textureRepeats: 2, textureScroll: 1 });
      effects.spawn('particles', c.scene, at, { recipe: ENERGY_CHIPS, rate: 25, seconds: ticks(10), follow: from });
      arcHit(at, c);
    },
  },
  // 4 Fire Ball: at the release, MODEL_FIRE sub1 flies straight from the caster; within 100 cm of the target
  // 2 chips drop from the ball (fireBall). Enhanced: a glow, embers and a low tail in flight, a small burst on the hit.
  4: {
    impact: fireBall(lavaChips(2)),
    enhanced: { impact: fireBall(fireBallImpact, FIRE_BALL_LOOK) },
  },
  // 5 Flame: the renewed look - fire pillars out of molten rock around the point (effects/pillar.ts), in place
  // of the BITMAP_FLAME sub0 LT 40 tongue column the original stacked at SkillXY (ZzzCharacter.cpp:4485).
  5: { area: seq(firePillars(3, 1.4, 0.1), scorch(1.5), burn(1.2)) },
  // 7 Ice: at the release, MODEL_ICE + 5 MODEL_ICE_SMALL at the target's feet (iceCrystal). Enhanced: frost on the ground, mist and glints.
  7: { impact: iceCrystal(), enhanced: { impact: iceCrystal(iceImproved) } },
  // 8 Twister: MODEL_STORM walking the caster's facing at AttackTime 15, with its smoke, bolts and stones (`twister`); Enhanced `twisterGraded`.
  8: { area: dw2AtAttackTime(twister), enhanced: { area: dw2AtAttackTime(twisterGraded) } },
  // 9 Evil Spirit: impact@caster+100z - 4x JOINT_SPIRIT sub0 pairs at Angle(0,0,i*90), width 80 + 20:
  // ALPHA_BLEND_MINUS, Vel 70, LT 49, MaxTails 6, homing the caster+80z (MoveHumming 10 deg/frame)
  // under damped random steering between terrain +100 and +400; each width-80 joint stamps
  // MODEL_LASER (Scale 1.3, RENDER_DARK) at its head every frame - the black spirits
  // (ZzzCharacter.cpp:4468, ZzzEffectJoint.cpp:3698, ZzzEffect.cpp:1890).
  //
  // Eight of them, each the black skull on its dark ribbon, spread over the skill's reach
  // (`SPIRIT_REACH`) instead of looping round the caster. Nothing bright: the spirits are shadow.
  9: {
    area: atCaster((at, c) => {
      const seconds = ticks(49);
      const fadeTail = 10 / 49;
      const centre = followEntity(c.caster, 0);
      const start = fxNow();
      const spirit = (i: number): SwarmSpirit => {
        const wave = Math.floor(i / SPIRIT_WAVE);
        const turn = ((i % SPIRIT_WAVE) * Math.PI * 2) / SPIRIT_WAVE + (wave * Math.PI) / (2 * SPIRIT_WAVE);
        const heading = facing(c, turn);
        // Radii interleaved across waves so every wave reaches both the inside and the rim.
        const slot = (i * 3) % SPIRIT_COUNT;
        const radius = SPIRIT_REACH * (SPIRIT_ORBIT_MIN + (SPIRIT_ORBIT_MAX - SPIRIT_ORBIT_MIN) * Math.sqrt((slot + 0.5) / SPIRIT_COUNT));
        const spin = (i % 2 ? 1 : -1) * Math.min(SPIRIT_ORBIT_TURN, SPIRIT_ORBIT_SPEED / radius);
        const phase = Math.atan2(heading.x, heading.z);
        const lift = 1.2 + Math.random() * 1.6;
        const seek: PointSource = out => {
          centre(out);
          const a = phase + spin * (fxNow() - start);
          out.x += Math.sin(a) * radius;
          out.z += Math.cos(a) * radius;
          out.y += lift;
          return out;
        };
        const head = at.clone();
        const follow: PointSource = out => out.copyFrom(head);
        const velocity = SPIRIT_SPEED * (0.85 + Math.random() * 0.3);
        effects.spawn('particles', c.scene, at, { recipe: SPIRIT_SMOKE, rate: 12, seconds, follow });
        return { velocity, heading, seek, track: h => head.copyFrom(h) };
      };
      // One swarm per wave: its spirits' bodies, spines and skulls share a handful of meshes.
      const launch = (w: number): void => {
        const spirits: SwarmSpirit[] = [];
        for (let i = w * SPIRIT_WAVE; i < Math.min(SPIRIT_COUNT, (w + 1) * SPIRIT_WAVE); i++) spirits.push(spirit(i));
        effects.spawn('spiritSwarm', c.scene, at, { ...SPIRIT_SWARM, spirits, seconds, fadeTail });
      };
      for (let w = 0; w * SPIRIT_WAVE < SPIRIT_COUNT; w++) {
        if (w === 0) launch(w);
        else delay(w * SPIRIT_WAVE_GAP, () => launch(w));
      }
      // The shadow they bring: smoke closing in from the edge of the view, lighter on the caster's
      // own screen than on anyone else's near the cast.
      const mine = c.caster === storeRef().world?.playerEntity;
      effects.spawn('shroud', c.scene, at, {
        seconds,
        fadeTail,
        follow: followEntity(c.caster, 0.9),
        ...(mine ? SHROUD_OWN : SHROUD_OTHERS),
      });
    }, 1),
  },
  /**
   * 10 Hellfire. The skill is a leap: `SetAction(o, PLAYER_SKILL_HELL)` and
   * `c->AttackTime = 1` at the cast (ZzzInterface.cpp:5900-5906), the wizard
   * burning off random bones the whole way up (ZzzCharacter.cpp:5633), and the
   * ground only opens once he is back on it - `MoveCharacter` holds the branch
   * until `c->AttackTime >= g_iLimitAttackTime`, 15 ticks, and only then
   * creates MODEL_CIRCLE (LT 45) + MODEL_CIRCLE_LIGHT (LT 40) at `o->Position`
   * (ZzzCharacter.cpp:4307-4318, g_iLimitAttackTime at :90).
   *
   * The clip carries the jump itself: the root bone of `player_action_154`
   * climbs 0.58 → 3.52 over its first five keys and is back down by key 6, so
   * at the action's own PlaySpeed the wizard touches down around tick 12 and
   * the fire follows him in about three ticks later. Firing the circle at the
   * cast instead - which is what this row did, the `0.05` being `atCaster`'s
   * *height* and not a delay - put the whole ground effect under a wizard who
   * was still in the air, and left nothing at all for the landing.
   */
  10: {
    cast: bodyFire(HELLFIRE_TOUCHDOWN, 4),
    area: after(
      ticks(HELLFIRE_TOUCHDOWN),
      atCaster(
        seq(
          // Not `flat` - despite the name. `Skill/Circle01` is an 8x8 disc with
          // zero thickness in Z, because MU authors ground planes in XY (Z is
          // up there), and `flat` skips the Z-up-to-Y-up basis change that lays
          // it down. It stood the fire ring on its edge like a wall.
          model({ model: MODEL.circle, seconds: ticks(45), colour: RGBS.fire, scale: 1, grow: 1.3 }),
          model({ model: MODEL.circle2, seconds: ticks(40), colour: [1, 0.8, 0.2], scale: 1, spin: 2 }),
          stones(6, 2),
          particles({ recipe: FIRE_SPARKS, count: 30 }),
          // The whole circle the stones are thrown from, not a bolt's footprint.
          scorch(2.6),
          burn(2.6)
        ),
        0.05
      )
    ),
  },
  // 11 Power Wave: at the release, MODEL_MAGIC2 slides from the caster's feet toward the target and on past it (powerWave).
  // Enhanced: a ground glow, haze and glints riding the same sheet.
  11: { impact: powerWave(), enhanced: { impact: powerWave(POWER_WAVE_LOOK) } },
  // 12 Aqua Beam: BITMAP_BOSS_LASER sub0 along the facing at AttackTime 15 (`aquaBeam`); Enhanced `aquaBeamGraded`.
  12: { area: dw2AtAttackTime(aquaBeam), enhanced: { area: dw2AtAttackTime(aquaBeamGraded) } },
  // 13 Cometfall (382 / 484 alias here): 2x MODEL_SKILL_BLAST on the cast point at AttackTime 15 (`cometfall`); Enhanced `cometfallGraded`.
  13: { area: dw2AtAttackTime(cometfall), enhanced: { area: dw2AtAttackTime(cometfallGraded) } },
  // 14 Inferno (381 / 486 alias here): CreateInferno + MODEL_SKILL_INFERNO sub0 at the caster at AttackTime 15 (`inferno`).
  // Enhanced `infernoGraded`.
  14: { area: dw2AtAttackTime(inferno), enhanced: { area: dw2AtAttackTime(infernoGraded) } },
  // 16 Soul Barrier: 5× CreateJoint(MODEL_SPEARSKILL sub0, width 20, white, LT 999999, MaxTails 30) - persistent,
  // so the ribbons live in BUFF_VISUALS[4] and end on MagicEffectStatus. Here only the arrival glimmer.
  // 16 Soul Barrier: nothing at the caster, the knot is the buff's look; 14 ticks on the impact plays the sound
  // again and rebuilds the knot at width 20. Enhanced keeps the packet's width 50 and the old glimmer.
  16: { impact: soulBarrierImpact(true), enhanced: { impact: seq(soulBarrierImpact(true), soulBarrierSeal) } },
  // 17 Energy Ball: at the release, BITMAP_ENERGY flies from the caster 100 cm up; one Spark03 pop within 100 cm of the target (energyBall).
  // Enhanced: a held glow and spark wake on the ball, a spark burst on the pop.
  17: { impact: energyBall(), enhanced: { impact: energyBall(ENERGY_BALL_LOOK) } },
  // 38 Decay (387 aliases here): 2x MODEL_FIRE sub6 on the cast point at AttackTime 15 (`decay`); Enhanced `decayGraded`.
  38: { area: dw2AtAttackTime(decay), enhanced: { area: dw2AtAttackTime(decayGraded) } },
  // 39 Ice Storm (391 / 393 alias here): 10x MODEL_BLIZZARD sub0 on the cast point at AttackTime 15 (`iceStorm`); Enhanced `iceStormGraded`.
  39: { area: dw2AtAttackTime(iceStorm), enhanced: { area: dw2AtAttackTime(iceStormGraded) } },
  // 40 Nova (release): 14 ticks after the packet, count+1 waves of 36 JOINT_SPIRIT sub6 heads from the caster's
  // feet + 100, the last wave with 36 sub7 in a ring (novaBurst). Enhanced: novaBurstEnhanced.
  40: {
    impact: novaBurst,
    enhanced: { impact: novaBurstEnhanced },
  },
  // 45 Lance: at the release, three MODEL_SKILL_JAVELIN fan out, spin up and home on the target 150 cm up (lance).
  // Enhanced: sparks shed in flight and a spray where each star strikes home.
  45: { impact: lance(), enhanced: { impact: lance(LANCE_LOOK) } },
  // 58 Nova (start): the charge on any caster while he is in HELL_BEGIN / HELL_START - (count+1)x BITMAP_LIGHT sub6
  // on the even bones 0..38 and CreateForce's 3 JOINT_HEALING sub8 comets every tick (novaCharge).
  58: { cast: novaCharge, enhanced: { cast: novaChargeEnhanced } },
  // 233 Expansion of Wizardry: MODEL_SWELL_OF_MAGICPOWER at the caster, Light (0.3,0.2,0.9) (WSclient.cpp
  // AT_SKILL_SWELL_OF_MAGICPOWER cast).
  // 233 Expansion of Wizardry (380 / 383 alias): see swellOfMagic. Enhanced adds the old mote burst.
  233: { impact: swellOfMagic, area: swellOfMagic, enhanced: { impact: swellEnhanced, area: swellEnhanced } },
  // 495 Earth Prison (497 its Strengthener through the aliases): no source; the ground stone ring (earthPrison). Enhanced: earthPrisonEnhanced.
  495: { impact: earthPrison, enhanced: { impact: earthPrisonEnhanced } },
};
