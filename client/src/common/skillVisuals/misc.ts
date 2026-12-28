import type { Entity } from '../../ecs/world';
import { effects } from '../../effects';
import {
  fxNow, entityPos, delay, entityYaw, entityGone, scaleRGB, followEntity, type RGB, type PointSource,
  type ParticleRecipe,
} from '../../effects/core';
import type { TaperShape } from '../../effects/joint';
import type { ModelOptions } from '../../effects/model';
import {
  TEX, DUST, MODEL, RGBS, FIRE_SPARKS, BOMB_SPARKS, SHADE_MOTES, FIRE_PUFF, FIRE_TRAIL, ARC_MOTES,
} from '../../effects/recipes';
import type { SpriteOptions } from '../../effects/sprite';
import { Vector3, type Scene } from '../../libs/babylon/exports';
import { lighting } from '../../lighting';
import type { LightRecipe } from '../../lighting/lightSource';
import { effectLight } from '../../lighting/recipes';
import { SUMMON_ARRIVAL_LIGHT, METEOR_LIGHT, BLAST_LIGHT, HELLFIRE_CIRCLE_LIGHT, BOSS_LASER_LIGHT } from '../../lighting/skills';
import { playCombat } from '../../sound/combat';
import { tierIndex } from '../lightingQuality';
import { MonsterActionType } from '../objects/enum';
import { fenrirVariant } from '../pets';
import { storeRef } from '../storeRef';
import { turnAngle, createAngleDeg } from '../turnAngle';
import {
  ticks, cm, TICK, repeat, ring, after, atCaster, seq, ENHANCED_TIER, DEG, sprite, groundAt, explosion, stones,
  particles, scorch, randInt, FIRE_BLEND_MESH, forwardOf, model, muForward, magicScrew, type SkillVisual,
  type SkillContext, type Step,
} from './shared';

// ---- misc steps -------------------------------------------------------------------

/** BITMAP_MAGIC+1 sub3 and JOINT_HEALING sub3's tint (ZzzEffect.cpp:9860, ZzzEffectJoint.cpp:3677). */
const SUMMON_TINT: RGB = [1, 0.6, 0.4];
/** The circle opens when AttackTime reaches 15, 14 ticks after the 0x19 set it to 1 (ZzzCharacter.cpp:4132-4157). */
const SUMMON_DELAY = ticks(14);
/** JOINT_HEALING: LT 12 and it dies below 0, so 13 moves (ZzzEffectJoint.cpp:481-485, :6954-6957). */
const HEALING_MOVES = 13;
/** Velocity starts at 0 and gains 4 cm a tick, after the move (:2998-3003, :3639). */
const HEALING_ACCEL = cm(4);
/** MoveHumming's 10 degrees a tick on pitch and on yaw (:3664). */
const HEALING_TURN = (10 * Math.PI) / 180;
/** CreateHealing: 3 joints a tick from the upper hemisphere of r 200 cm about the body + 120 cm (ZzzEffect.cpp:67-89). */
const HEALING_PER_TICK = 3;
const HEALING_RADIUS = cm(200);
const HEALING_HEIGHT = cm(120);
/** JOINT_HEALING width 5 (CreateHealing's Scale). */
const HEALING_WIDTH = cm(5);
/** How a streak is drawn: the original's one 5 cm quad on Classic. */
interface StreakLook {
  maxTails: number;
  width: number;
  taper?: TaperShape;
  /** The ribbon sheet, and the fraction of life it ramps up from dark over. */
  texture: string;
  fadeIn: number;
}
const HEALING_LOOK: StreakLook = { maxTails: 1, width: HEALING_WIDTH, texture: TEX.jointEnergy, fadeIn: 1 };
/** MONSTER_ASSASSIN (_enum.h:4402): AppearMonster's one summon that arrives opaque in STOP2. */
const MONSTER_ASSASSIN = 21;

/**
 * One JOINT_HEALING sub1/2/3 streak (ZzzEffectJoint.cpp:3632-3697): it leaves a random point of the
 * hemisphere heading at `centre`, moves by its velocity, speeds up 4 cm a tick and homes 10 degrees
 * a tick on the body + 120 cm. At 312 cm over its life against a 200 cm radius it runs through the
 * chest near its 11th tick and flies on, brightening as `(12 - LT) * 0.1` until it dies. MaxTails 2
 * draws it as one quad from its last tick to its head. At LT 1 a Shiny02 sparkle flashes on the body.
 */
function healingStreak(c: SkillContext, centre: Vector3, colour: RGB, look: StreakLook = HEALING_LOOK): void {
  const el = (Math.floor(Math.random() * 90) * Math.PI) / 180;
  const az = (Math.floor(Math.random() * 360) * Math.PI) / 180;
  const pos = new Vector3(
    centre.x + HEALING_RADIUS * Math.cos(el) * Math.sin(az),
    centre.y + HEALING_RADIUS * Math.sin(el),
    centre.z + HEALING_RADIUS * Math.cos(el) * Math.cos(az)
  );
  let yaw = Math.atan2(centre.x - pos.x, centre.z - pos.z);
  let pitch = -el;
  let v = 0;
  let step = 0;
  const seek = new Vector3();
  const t0 = fxNow();
  const head: PointSource = out => {
    const e = (fxNow() - t0) / TICK;
    for (; step <= Math.min(HEALING_MOVES - 1, Math.floor(e)); step++) {
      const flat = v * Math.cos(pitch);
      pos.x += Math.sin(yaw) * flat;
      pos.z += Math.cos(yaw) * flat;
      pos.y += v * Math.sin(pitch);
      v += HEALING_ACCEL;
      entityPos(c.caster, HEALING_HEIGHT, seek);
      const dx = seek.x - pos.x;
      const dz = seek.z - pos.z;
      const dYaw = Math.atan2(dx, dz) - yaw;
      yaw += Math.max(-HEALING_TURN, Math.min(HEALING_TURN, Math.atan2(Math.sin(dYaw), Math.cos(dYaw))));
      const dPitch = Math.atan2(seek.y - pos.y, Math.hypot(dx, dz) || 1e-3) - pitch;
      pitch += Math.max(-HEALING_TURN, Math.min(HEALING_TURN, dPitch));
    }
    // Between ticks, part of the way along the next move.
    const f = step < HEALING_MOVES ? e - (step - 1) : 0;
    const flat = v * Math.cos(pitch) * f;
    return out.set(pos.x + Math.sin(yaw) * flat, pos.y + v * Math.sin(pitch) * f, pos.z + Math.cos(yaw) * flat);
  };
  effects.spawn('joint', c.scene, pos, {
    head,
    maxTails: look.maxTails,
    width: look.width,
    taper: look.taper,
    texture: look.texture,
    // (12 - LT) * 0.1 over 13 ticks: 0 at birth, 1.2 on the last move.
    colour: [colour[0] * 1.3, colour[1] * 1.3, colour[2] * 1.3],
    seconds: ticks(HEALING_MOVES),
    fadeIn: look.fadeIn,
    fadeTail: 0,
  });
  // CreateSprite(BITMAP_SHINY+1, body + 120, (8..15) * 0.2, Light, ...) on LT 1, for that one tick.
  delay(ticks(HEALING_MOVES - 2), () => {
    const scale = (8 + Math.floor(Math.random() * 8)) * 0.2;
    effects.spawn('sprite', c.scene, entityPos(c.caster, HEALING_HEIGHT, new Vector3()), {
      texture: TEX.shiny2,
      colour: [colour[0] * 1.1, colour[1] * 1.1, colour[2] * 1.1],
      size: cm(32) * scale,
      aspect: 2,
      roll: Math.random() * Math.PI * 2,
      seconds: ticks(1),
      fadeTail: 0,
    });
  });
}

/** CreateHealing, called every tick of a BITMAP_MAGIC+1 sub1/2/3's life: 3 streaks about its spot. */
const createHealing = (colour: RGB, tickCount: number, look?: StreakLook): Step =>
  repeat(tickCount, TICK, (at, c) => {
    const centre = new Vector3(at.x, at.y + HEALING_HEIGHT, at.z);
    for (let i = 0; i < HEALING_PER_TICK; i++) healingStreak(c, centre, colour, look);
  });

/**
 * BITMAP_MAGIC+1 sub3 (ZzzEffect.cpp:9787-9882): Magic_Ground2 at the caster's feet, LT 20, diameter
 * (20 - LT) * 0.15 tiles from 0 to 2.85, still at the caster's facing, dimming 0.2 a tick over its
 * last 5 ticks.
 */
const summonDecal: Step = (at, c) =>
  ring({
    texture: TEX.magicGround2,
    colour: SUMMON_TINT,
    seconds: ticks(20),
    scale: 2.85,
    growFrom: 0,
    grow: 1,
    spinFrom: (entityYaw(c.caster) * 180) / Math.PI,
    fadeTail: 0.25,
  })(at, c);

/** The elf summons' cast, 14 ticks after the 0x19: the orange circle and its 60 streaks, where the caster stands then. */
const elfSummon: Step = after(SUMMON_DELAY, atCaster(seq(summonDecal, createHealing(SUMMON_TINT, 20)), 0));

// Enhanced and Ultra: the same circle and streaks, drawn to read at our camera, with ground glow,
// embers off the circle and the light they throw.

/**
 * The streaks as tapered comets two ticks long, lit from earlier in their life. JointEnergy01
 * is an 8 x 4 blue-grey sheet (max 0.4 red), so (1, 0.6, 0.4) on it is a faint lavender hairline at our camera;
 * the neutral Flare02 capsule takes the original's orange as it is.
 */
const SUMMON_GRACE_STREAK: StreakLook = {
  maxTails: 2,
  width: cm(14),
  taper: { nose: 1, span: 0.1, hold: 0.1, falloff: 1.2 },
  texture: TEX.flare2,
  fadeIn: 0.5,
};
/** The streaks' orange held under 1 at their peak: (1, 0.6, 0.4) x 1.2 clips to cream on the bright sheet. */
const SUMMON_STREAK_TINT: RGB = [0.78, 0.4, 0.2];
/** Embers lifting off the circle while it opens. */
const SUMMON_EMBERS: ParticleRecipe = {
  texture: TEX.flare,
  colour: SUMMON_TINT,
  colourEnd: [0.5, 0.2, 0.08],
  size: 0.16,
  sizeJitter: 0.4,
  life: 0.9,
  lifeJitter: 0.3,
  box: [1.1, 0.05, 1.1],
  dir1: [-0.15, 1, -0.15],
  dir2: [0.15, 1, 0.15],
  power: 1.1,
  powerJitter: 0.4,
  gravity: -0.3,
  endScale: 0.3,
  capacity: 64,
};
/** The arrival's cyan: lightning2 and its terrain light (0.5, 1, 0.8) (ZzzEffectParticle.cpp:4281-4296). */
const ARRIVAL_TINT: RGB = [0.5, 1, 0.8];
/** Sparks thrown off as the lightning2 card opens. */
const ARRIVAL_SPARKS: ParticleRecipe = {
  texture: TEX.flare,
  colour: [0.6, 1, 0.85],
  colourEnd: [0.1, 0.35, 0.3],
  size: 0.14,
  sizeJitter: 0.4,
  life: 0.6,
  lifeJitter: 0.3,
  box: [0.35, 0.5, 0.35],
  dir1: [-1, 0.6, -1],
  dir2: [1, 1.6, 1],
  power: 2.4,
  powerJitter: 0.5,
  gravity: -3,
  endScale: 0.4,
  capacity: 64,
};

/** An `effectLight` at `at`, riding `follow` when given. */
function summonLight(scene: Scene, colour: RGB, extent: number, seconds: number, at: Vector3, follow?: PointSource, extra?: Partial<LightRecipe>): void {
  const scratch = at.clone();
  const ride = follow
    ? (out: { x: number; y: number; z: number }): void => {
        follow(scratch);
        out.x = scratch.x;
        out.y = scratch.y;
        out.z = scratch.z;
      }
    : undefined;
  lighting.flash(scene, effectLight(colour, extent, seconds, extra), { position: { x: at.x, y: at.y, z: at.z }, follow: ride });
}

/**
 * The circle's secondary detail at the caster's feet: a warm pool on the ground that opens with the
 * decal, embers lifting off it, and its light; a second light on the chest where the streaks meet (from
 * their 9th tick to the last one's death, 20 + 13 ticks after the circle opens).
 */
const summonGrace: Step = (feet, c) => {
  if (entityGone(c.caster)) return;
  const chest: PointSource = out => entityPos(c.caster, HEALING_HEIGHT, out);
  effects.spawn('sprite', c.scene, feet, { texture: TEX.flare, colour: scaleRGB(SUMMON_TINT, 0.4), size: 3.4, growFrom: 0.2, seconds: ticks(24), fadeTail: 0.4, flat: true, height: 0.04 });
  effects.spawn('particles', c.scene, feet, { recipe: SUMMON_EMBERS, rate: 40, seconds: ticks(20), height: 0.05 });
  delay(ticks(9), () => {
    if (entityGone(c.caster)) return;
    summonLight(c.scene, SUMMON_TINT, 0.7, ticks(24), chest(new Vector3()), chest, { attack: ticks(4), release: ticks(10), gain: 0.6 });
  });
  // The decal is 2.85 tiles across at its widest: its light grows with it and dims over the last ticks.
  summonLight(c.scene, SUMMON_TINT, 1.45, ticks(20), feet, undefined, { attack: ticks(10), release: ticks(6), heightOffset: 0.4, floorGain: 0.4 });
};

const elfSummonGraded: Step = after(SUMMON_DELAY, atCaster(seq(summonDecal, createHealing(SUMMON_STREAK_TINT, 20, SUMMON_GRACE_STREAK), summonGrace), 0));
const SUMMON_GRADED = { area: elfSummonGraded, impact: elfSummonGraded };

/**
 * The arrival on the graded tiers, on top of the original's circle and lightning2: a cyan pool and a
 * ring running out on the ground, sparks thrown off the flash, a puff of dust where the body lands.
 */
function summonArrivalGrace(scene: Scene, monster: Entity, feet: Vector3): void {
  const ground = followEntity(monster, 0.04);
  effects.spawn('sprite', scene, feet, { texture: TEX.flare, colour: scaleRGB(ARRIVAL_TINT, 0.35), size: 3.2, growFrom: 0.4, seconds: ticks(24), fadeTail: 0.5, flat: true, follow: ground });
  effects.spawn('sprite', scene, feet, { texture: TEX.ring, colour: scaleRGB(ARRIVAL_TINT, 0.9), size: 1, grow: 3.6, growFrom: 1, seconds: ticks(14), fadeTail: 0.7, flat: true, follow: ground });
  effects.spawn('particles', scene, feet, { recipe: ARRIVAL_SPARKS, count: 22, height: 0.8 });
  effects.spawn('particles', scene, feet, { recipe: DUST, count: 5, height: 0.1 });
}

/**
 * A summon arriving with the 0x1F create flag (WSclient.cpp:3113-3117): AppearMonster (:2837-2921),
 * MODEL_MAGIC_CIRCLE1 sub0 and BITMAP_LIGHTNING+1 sub2 on it. The Assassin comes in opaque playing
 * STOP2 with its cry; any other fades in 0.05 a tick (ZzzAI.cpp:172-192).
 */
export function playSummonArrival(scene: Scene, monster: Entity): void {
  if (!monster.transform) return;
  const feet = entityPos(monster, 0, new Vector3());
  // LT 30, Scale 0.7 + 0.01 a tick, every mesh additive, clip at Velocity 0.1, on the monster
  // (ZzzEffect.cpp:1477-1496, MoveHandlers.cpp:2706-2728). Its light is the ground's; white here.
  effects.spawn('model', scene, feet, {
    model: MODEL.magicCircle,
    seconds: ticks(30),
    scale: 0.7,
    grow: 1 / 0.7,
    colour: RGBS.white,
    yaw: entityYaw(monster),
    follow: followEntity(monster, 0),
    fadeTail: 0,
    keysPerTick: 0.1,
  });
  // lightning2 (128 px): LT 20, Scale 1 + 0.1 a tick, (0.5, 1, 0.8) * LT / 10, on the monster + 80 cm
  // (ZzzEffectParticle.cpp:242-244, :4281-4296). 1.28 -> 3.84 tiles, linear.
  effects.spawn('sprite', scene, feet, {
    texture: TEX.lightning2,
    colour: [1, 2, 1.6],
    size: cm(128) * 1.6,
    growFrom: 1 / 1.6,
    grow: 3 / 1.6,
    seconds: ticks(20),
    fadeTail: 1,
    follow: followEntity(monster, cm(80)),
  });
  if (tierIndex() >= ENHANCED_TIER) {
    summonArrivalGrace(scene, monster, feet);
    // lightning2 at its widest is 3.84 tiles across, dimming as LT / 10 over its 20 ticks.
    const chest = followEntity(monster, cm(80));
    summonLight(scene, ARRIVAL_TINT, 1.9, ticks(20), chest(new Vector3()), chest, { release: ticks(18) });
  } else {
    const glow = new Vector3();
    lighting.flash(scene, SUMMON_ARRIVAL_LIGHT, {
      position: entityPos(monster, cm(80), new Vector3()),
      follow: out => {
        entityPos(monster, cm(80), glow);
        out.x = glow.x;
        out.y = glow.y;
        out.z = glow.z;
      },
    });
  }
  if (monster.npcType === MONSTER_ASSASSIN) {
    if (monster.monsterAnimation) monster.monsterAnimation.action = MonsterActionType.Stop2;
    playCombat('Sound/mAssassin1', monster.transform.pos);
    return;
  }
  monster.modelObject?.setAlpha(0);
  for (let k = 1; k <= 20; k++) delay(ticks(k), () => monster.modelObject?.setAlpha(k * 0.05));
}

// AT_SKILL_BOSS (rows 50 / 150): the per-monster branches of AttackEffect.

/** The 0x19 only sets AttackTime 1 (WSclient.cpp:4824-4826); AttackEffect runs on ticks 1..14 (ZzzCharacter.cpp:4132-4141). */
const BOSS_TICKS = 14;
/** MODEL_FIRE sub0 / MODEL_SKILL_BLAST: Angle (0, 20, 0) tips their Dir(0, 0, -v) 20 degrees toward -x (ZzzEffect.cpp:2555, :1363). */
const FALL_TILT = 20 * DEG;
/** MODEL_STAFF_OF_DESTRUCTION = MODEL_STAFF + 8 (_enum.h:1606). */
const STAFF_OF_DESTRUCTION = 'Item/Staff09.glb';
/** BITMAP_BOSS_LASER sub0's Light (ZzzEffect.cpp:985). */
const BOSS_LASER_TINT: RGB = [0.5, 0.7, 1];

/** A light riding `where`, which its effect keeps moving. */
function rideLight(scene: Scene, recipe: LightRecipe, where: Vector3): void {
  lighting.flash(scene, recipe, {
    position: { x: where.x, y: where.y, z: where.z },
    follow: out => {
      out.x = where.x;
      out.y = where.y;
      out.z = where.z;
    },
  });
}

// Enhanced and Ultra: the same bodies, glowing where they fly, throwing sparks and embers where they land,
// and each lit by a light the size and colour of its art.

/** The orange MODEL_FIRE's art shows (METEOR_LIGHT's (1, 0.1, 0) is the original's terrain red). */
const METEOR_TINT: RGB = [1, 0.42, 0.12];
const BLAST_TINT: RGB = [0.35, 0.55, 1];
/** Phantom Knight's BITMAP_LIGHT and Dark Phoenix's spirits. */
const PHANTOM_TINT: RGB = [0.8, 0.4, 1];
const PHOENIX_TINT: RGB = [1, 0.5, 0.1];
/** The phoenix's spirits drawn deeper: (1, 0.5, 0.1) added over lit grass clips red first and reads yellow under the tone curve. */
const PHOENIX_GRADED_TINT: RGB = [0.8, 0.3, 0.04];
/** The fire and energy lights waver like the original's Luminosity roll. */
const FX_FLICKER = { min: 0.75, max: 1, steps: 4 };
const METEOR_GLOW: Omit<SpriteOptions, 'follow' | 'seconds'> = { texture: TEX.flare, colour: [0.9, 0.38, 0.1], size: 1.3, fadeTail: 0.1 };
const BLAST_GLOW: Omit<SpriteOptions, 'follow' | 'seconds'> = { texture: TEX.flareBlue, colour: [0.45, 0.65, 1], size: 1.2, fadeTail: 0.1 };
const STAFF_GLOW: Omit<SpriteOptions, 'follow' | 'seconds'> = { texture: TEX.flareBlue, colour: [0.35, 0.5, 0.9], size: 0.8, fadeTail: 0.1 };
/** Riding lights: the body's glow reaches about a tile; the fall sets `seconds`. */
const METEOR_RIDE_LIGHT = effectLight(METEOR_TINT, 1, 0, { flicker: FX_FLICKER, release: ticks(2) });
const BLAST_RIDE_LIGHT = effectLight(BLAST_TINT, 1, 0, { flicker: FX_FLICKER, release: ticks(2) });
const STAFF_RIDE_LIGHT = effectLight(BLAST_TINT, 0.8, 0, { flicker: FX_FLICKER, release: ticks(2) });
/** The landing: BITMAP_EXPLOTION is 2.56 tiles across and bright for about 12 of its 20 ticks. */
const METEOR_LAND_LIGHT = effectLight(METEOR_TINT, 1.3, ticks(14), { release: ticks(10) });
const BLAST_LAND_LIGHT = effectLight(BLAST_TINT, 1.5, ticks(16), { release: ticks(12) });
const HOT_SPARKS: ParticleRecipe = { ...FIRE_SPARKS, size: 0.14, power: 4, gravity: -5, dir1: [-0.8, 0.6, -0.8], dir2: [0.8, 1.4, 0.8], capacity: 256 };
const BLUE_SPARKS: ParticleRecipe = { ...BOMB_SPARKS, texture: TEX.flare, colour: [0.55, 0.75, 1], colourEnd: [0.1, 0.2, 0.6], size: 0.14, power: 4, capacity: 256 };
const DUST_PUFF: ParticleRecipe = { ...DUST, size: 0.5, life: 0.8, power: 1, capacity: 128 };
/** Embers lifting off a fire on the ground (the inferno, the Balrog's circle). */
const GROUND_EMBERS: ParticleRecipe = {
  texture: TEX.flare,
  colour: [1, 0.5, 0.15],
  colourEnd: [0.5, 0.12, 0.02],
  size: 0.14,
  sizeJitter: 0.4,
  life: 1,
  lifeJitter: 0.3,
  box: [1.6, 0.05, 1.6],
  dir1: [-0.2, 1, -0.2],
  dir2: [0.2, 1, 0.2],
  power: 1.4,
  powerJitter: 0.4,
  gravity: 0.2,
  endScale: 0.3,
  capacity: 128,
};
/** Four of the spirits' heads carry a light as wide as their 2.56-tile flare, for their 49 ticks. */
const PHANTOM_HEAD_LIGHT = effectLight(PHANTOM_TINT, 1.3, ticks(50), { release: ticks(12) });
const PHOENIX_HEAD_LIGHT = effectLight(PHOENIX_TINT, 1.2, ticks(50), { release: ticks(12) });
const PHANTOM_SPARKS: ParticleRecipe = { ...SHADE_MOTES, colour: [0.85, 0.5, 1], colourEnd: [0.3, 0.1, 0.5], size: 0.18, life: 0.7, power: 4, gravity: -1, endScale: 0.4, capacity: 128 };

/** A soft tinted pool on the ground under an effect. */
const groundGlowStep = (colour: RGB, size: number, seconds: number): Step =>
  sprite({ texture: TEX.flare, colour, size, growFrom: 0.5, seconds, fadeTail: 0.6, flat: true, height: 0.04 });
/** A light standing where a step lands. */
const lightHere = (recipe: LightRecipe): Step => (at, c) => {
  lighting.flash(c.scene, recipe, { position: { x: at.x, y: at.y, z: at.z } });
};
/** A light riding a moving point (a spirit's head, a struck body). */
function rideLightFor(c: SkillContext, recipe: LightRecipe, source: PointSource): void {
  const scratch = new Vector3();
  source(scratch);
  lighting.flash(c.scene, recipe, {
    position: { x: scratch.x, y: scratch.y, z: scratch.z },
    follow: out => {
      source(scratch);
      out.x = scratch.x;
      out.y = scratch.y;
      out.z = scratch.z;
    },
  });
}

interface Fall {
  model: Omit<ModelOptions, 'follow' | 'seconds'>;
  trail?: ParticleRecipe;
  light?: LightRecipe;
  /** A card riding the body for its flight (the graded tiers' glow). */
  glow?: Omit<SpriteOptions, 'follow' | 'seconds'>;
  /** Where it meets the ground; not called when its life runs out first. */
  land?: Step;
  /** MODEL_SKILL_BLAST's JOINT_ENERGY sub5 tail, width 100, 10 tails (ZzzEffect.cpp:1364, ZzzEffectJoint.cpp:285). */
  energyTail?: boolean;
}

/** An effect model moving `v` tiles a tick until it is below the ground or `lifeTicks` run out (MoveParticle + its terrain test). */
function fallFrom(c: SkillContext, start: Vector3, v: Vector3, lifeTicks: number, o: Fall): void {
  const end = start.clone();
  let landed = false;
  let n = 0;
  while (n < lifeTicks && !landed) {
    n++;
    end.addInPlace(v);
    const ground = groundAt(end.x, end.z, start.y - 50);
    if (end.y < ground) {
      end.y = ground;
      landed = true;
    }
  }
  const head = start.clone();
  effects.spawn('projectile', c.scene, start, {
    to: end,
    speed: v.length() / TICK,
    model: o.model,
    ...(o.trail ? { trail: { recipe: o.trail, rate: 25 } } : {}),
    trace: p => head.copyFrom(p),
    onArrive: p => {
      if (landed) o.land?.(p, c);
    },
  });
  if (o.light) rideLight(c.scene, { ...o.light, seconds: ticks(n) }, head);
  if (o.glow) effects.spawn('sprite', c.scene, start, { ...o.glow, seconds: ticks(n), follow: out => out.copyFrom(head) });
  if (o.energyTail) {
    effects.spawn('joint', c.scene, start, { head: out => out.copyFrom(head), maxTails: 10, width: 1, colour: RGBS.white, texture: TEX.jointEnergy, seconds: ticks(n), fadeTail: 0 });
  }
}

/** BITMAP_EXPLOTION 80 cm up in white and six MODEL_STONE1/2 (ZzzEffect.cpp:7809-7856, MoveHandlers.cpp:4351-4358). */
const groundBurst: Step = (at, c) => {
  explosion(RGBS.white)(new Vector3(at.x, at.y + cm(80), at.z), c);
  stones(6)(at, c);
};

/** Graded: the burst, hot sparks, a puff of dust, the fire's pool, melted snow and its light (no grass fire: 14 a cast char the whole field). */
const bossMeteorLanding: Step = seq(
  groundBurst,
  particles({ recipe: HOT_SPARKS, count: 10, height: 0.3 }),
  particles({ recipe: FIRE_PUFF, count: 3, height: 0.2 }),
  particles({ recipe: DUST_PUFF, count: 2, height: 0.1 }),
  groundGlowStep(scaleRGB(METEOR_TINT, 0.45), 2.4, ticks(16)),
  scorch(0.8),
  lightHere(METEOR_LAND_LIGHT)
);

const blastLanding: Step = (at, c) => {
  stones(6)(at, c);
  // BITMAP_SHINY+4 sub0: LT 20, Scale sin(LT * 10) * 3 + 2 (1 -> 5 -> 2.5), Light LT / 5 (ZzzEffectParticle.cpp:7326-7331).
  sprite({ texture: TEX.shiny5, colour: RGBS.white, size: cm(64) * 5, growFrom: 0.2, grow: 0.5, seconds: ticks(20), fadeTail: 0.25, height: cm(80) })(at, c);
  explosion(RGBS.white)(new Vector3(at.x, at.y + cm(80), at.z), c);
};
/** Graded: the same, blue sparks and a shock ring running out on the ground, dust, and its light. */
const blastLandingGraded: Step = seq(
  blastLanding,
  particles({ recipe: BLUE_SPARKS, count: 12, height: 0.4 }),
  particles({ recipe: DUST_PUFF, count: 2, height: 0.1 }),
  sprite({ texture: TEX.ring, colour: [0.3, 0.5, 1], size: 0.6, grow: 4, growFrom: 1, seconds: ticks(12), fadeTail: 0.7, flat: true, height: 0.05 }),
  groundGlowStep([0.12, 0.2, 0.45], 2.6, ticks(16)),
  lightHere(BLAST_LAND_LIGHT)
);
/** Graded staff landing: the burst with a few blue sparks; every third one carries the ring's light. */
const staffLanding: Step = seq(groundBurst, particles({ recipe: BLUE_SPARKS, count: 5, height: 0.3 }));
const staffLandingLit: Step = seq(staffLanding, lightHere(BLAST_LAND_LIGHT));

/**
 * MODEL_FIRE sub0 on `spot` (ZzzEffect.cpp:2548-2556, :7732-7856, :7920-7962): LT 40, Scale 1.0-1.7, from
 * +130..161 cm x and +400 cm up, 50 cm a tick along its tilt, a BITMAP_FIRE a frame and a red range-2
 * light; on the ground the burst. SOUND_METEORITE01 as it is made.
 */
function bossMeteor(spot: Vector3, c: SkillContext, graded = false): void {
  const start = new Vector3(spot.x + cm(130 + randInt(32)), spot.y + cm(400), spot.z);
  const v = new Vector3(-Math.sin(FALL_TILT) * cm(50), -Math.cos(FALL_TILT) * cm(50), 0);
  const fall: Fall = {
    model: { model: MODEL.fire, colour: RGBS.white, scale: (randInt(8) + 10) * 0.1, blendMesh: FIRE_BLEND_MESH, alongPath: true },
    trail: FIRE_TRAIL,
    light: METEOR_LIGHT,
    land: groundBurst,
  };
  if (graded) Object.assign(fall, { glow: METEOR_GLOW, light: METEOR_RIDE_LIGHT, land: bossMeteorLanding });
  fallFrom(c, start, v, 40, fall);
  playCombat('Sound/eMeteorite', spot);
}

/** `Position +/- randInt() % 1024 - 512` about the monster, then a meteor there. */
const scatteredMeteor = (feet: Vector3, c: SkillContext, graded = false): void =>
  bossMeteor(new Vector3(feet.x + cm(randInt(1024) - 512), feet.y, feet.z + cm(randInt(1024) - 512)), c, graded);

/**
 * MODEL_SKILL_BLAST (ZzzEffect.cpp:1355-1366, MoveHandlers.cpp:2550-2580): Scale 1.0-1.7, from +200..299 cm x,
 * -50..49 y and +300..799 up, 50-99 cm a tick along its tilt, its energy tail and a blue range-2 light; on the
 * ground 6 stones, BITMAP_SHINY+4 and BITMAP_EXPLOTION.
 */
function blast(spot: Vector3, c: SkillContext, graded = false): void {
  const start = new Vector3(spot.x + cm(200 + randInt(100)), spot.y + cm(300 + randInt(500)), spot.z + cm(randInt(100) - 50));
  const speed = cm(50 + randInt(50));
  const v = new Vector3(-Math.sin(FALL_TILT) * speed, -Math.cos(FALL_TILT) * speed, 0);
  const fall: Fall = {
    model: { model: MODEL.blast, colour: RGBS.white, scale: (randInt(8) + 10) * 0.1, blendMesh: 0, alongPath: true },
    light: BLAST_LIGHT,
    energyTail: true,
    land: blastLanding,
  };
  if (graded) Object.assign(fall, { glow: BLAST_GLOW, light: BLAST_RIDE_LIGHT, land: blastLandingGraded });
  fallFrom(c, start, v, 30, fall);
}

/**
 * 18 MODEL_STAFF_OF_DESTRUCTION at yaw + i * 20 (ZzzCharacter.cpp:1826-1834): Staff09, every mesh additive, LT 30,
 * +280 cm up, Dir(0, -80, -10) turned by Angle (20, 0, yaw), so 72 cm out and 37 cm down a tick
 * (ZzzEffect.cpp:1330-1336); a blue range-2 light, and on the ground the burst (MoveHandlers.cpp:4342-4363).
 */
const staffRing = (feet: Vector3, c: SkillContext, graded = false): void => {
  const out = cm(80) * Math.cos(FALL_TILT) - cm(10) * Math.sin(FALL_TILT);
  const down = cm(80) * Math.sin(FALL_TILT) + cm(10) * Math.cos(FALL_TILT);
  const yaw = entityYaw(c.caster);
  for (let i = 0; i < 18; i++) {
    const a = yaw + i * 20 * DEG;
    const f = forwardOf(a);
    const start = new Vector3(feet.x, feet.y + cm(280), feet.z);
    const fall: Fall = {
      model: { model: STAFF_OF_DESTRUCTION, colour: RGBS.white, scale: 1, yaw: a },
      light: BLAST_LIGHT,
      land: groundBurst,
    };
    // Graded: a light on every other staff and every third landing, so the ring does not fill the light pool.
    if (graded) Object.assign(fall, { glow: STAFF_GLOW, light: i % 2 === 0 ? STAFF_RIDE_LIGHT : undefined, land: i % 3 === 0 ? staffLandingLit : staffLanding });
    fallFrom(c, start, new Vector3(f.x * out, -down, f.z * out), 30, fall);
  }
};

/**
 * MODEL_SKILL_INFERNO sub1 (ZzzEffect.cpp:1378-1394, MoveHandlers.cpp:2628-2680): Inferno01, every mesh additive,
 * Scale 0.9, clip speed 0.5, Light (1, 0.5, 0.2), LT 35, BlendMeshLight LT / 20, which the fixed pipeline
 * clamps at 1: full, then fading over its last 20 ticks.
 */
const bossInferno: Step = model({ model: MODEL.inferno, seconds: ticks(35), colour: [1, 0.5, 0.2], scale: 0.9, keysPerTick: 0.5, fadeTail: 20 / 35 });

/**
 * MODEL_CIRCLE sub0 (LT 45) and MODEL_CIRCLE_LIGHT sub0 (LT 40) (ZzzEffect.cpp:2137-2175, MoveHandlers.cpp:3758-3863):
 * BlendMeshLight LT * 0.1 and (40 - LT) * 0.1 then LT * 0.1, clamped at 1, so each holds full and fades over its
 * last 10 ticks, the second fading in over its first 10. A stone every 4th tick within 3 m, a range-4 light.
 */
const bossHellfireArt: Step = (at, c) => {
  model({ model: MODEL.circle, seconds: ticks(45), colour: RGBS.white, scale: 1, blendMesh: 0, fadeTail: 10 / 45 })(at, c);
  model({ model: MODEL.circle2, seconds: ticks(40), colour: RGBS.white, scale: 1, blendMesh: 0, fadeIn: 10 / 40, fadeTail: 10 / 40 })(at, c);
  repeat(10, ticks(4), stones(1, 3))(at, c);
};
const bossHellfire: Step = seq(bossHellfireArt, lightHere(HELLFIRE_CIRCLE_LIGHT));

/** Graded inferno: a warm pool under the ring, embers lifting off it, and a light as wide as the ring (2 tiles). */
const bossInfernoGraded: Step = seq(
  bossInferno,
  groundGlowStep(scaleRGB(PHOENIX_TINT, 0.4), 4.6, ticks(35)),
  particles({ recipe: GROUND_EMBERS, rate: 45, seconds: ticks(28), height: 0.1 }),
  lightHere(effectLight([1, 0.5, 0.2], 2, ticks(35), { attack: ticks(3), release: ticks(20), flicker: FX_FLICKER, heightOffset: 0.6 }))
);
/** Graded hellfire circle: its pool, embers, and a flickering light the circle's size in place of the range-4 one. */
const bossHellfireGraded: Step = seq(
  bossHellfireArt,
  groundGlowStep([0.4, 0.25, 0.06], 4.4, ticks(45)),
  particles({ recipe: GROUND_EMBERS, rate: 35, seconds: ticks(36), height: 0.1 }),
  lightHere(effectLight([1, 0.75, 0.3], 2.2, ticks(45), { attack: ticks(4), release: ticks(10), flicker: FX_FLICKER, heightOffset: 0.6 }))
);

/**
 * Phantom Knight, tick 14 (ZzzCharacter.cpp:1709-1731): 36 JOINT_SPIRIT sub1 from +100 cm at random angles, each
 * dark (ALPHA_BLEND_MINUS) JointSpirit01, Vel 70, LT 49, MaxTails 6, width 60, with a (0.8, 0.4, 1) BITMAP_LIGHT
 * of Scale 4 on its head every tick and SOUND_BRANDISH_SWORD03 (ZzzEffectJoint.cpp:660-666, :3833-3836).
 */
const phantomKnight = (n: number, feet: Vector3, c: SkillContext, graded = false): void => {
  if (n !== 14) return;
  const from = new Vector3(feet.x, feet.y + 1, feet.z);
  for (let i = 0; i < 36; i++) {
    const head = from.clone();
    const step = muForward([randInt(360), randInt(360), randInt(360)], 1, new Vector3()).scaleInPlace(cm(70));
    const pts: number[] = [];
    const path = (buf: number[]): number => {
      head.addInPlace(step);
      pts.push(head.x, head.y, head.z);
      if (pts.length > 21) dropOldest(pts);
      return writePath(pts, buf);
    };
    effects.spawn('joint', c.scene, from, { polyline: path, seconds: ticks(50), maxTails: 6, width: cm(60), colour: RGBS.white, blend: 'subtract', texture: TEX.jointSpirit, maxCover: 1, fadeTail: 0 });
    effects.spawn('sprite', c.scene, from, { texture: TEX.flare, colour: [0.8, 0.4, 1], size: cm(64) * 4, roll: Math.random() * Math.PI * 2, seconds: ticks(50), fadeTail: 0, follow: out => out.copyFrom(head) });
    if (graded && i < 4) rideLightFor(c, PHANTOM_HEAD_LIGHT, out => out.copyFrom(head));
  }
  if (graded) spiritBurstGraded(feet, c, PHANTOM_TINT, PHANTOM_SPARKS);
  playCombat('Sound/eSwingLightSword', feet);
};

/** Graded: the flash the spirits burst out of, sparks thrown with them, and its light. */
function spiritBurstGraded(feet: Vector3, c: SkillContext, tint: RGB, sparks: ParticleRecipe): void {
  const from = new Vector3(feet.x, feet.y + 1, feet.z);
  effects.spawn('sprite', c.scene, from, { texture: TEX.flare, colour: scaleRGB(tint, 0.8), size: 3, growFrom: 0.3, grow: 1.4, seconds: ticks(10), fadeTail: 0.6 });
  effects.spawn('particles', c.scene, from, { recipe: sparks, count: 24 });
  effects.spawn('sprite', c.scene, feet, { texture: TEX.flare, colour: scaleRGB(tint, 0.2), size: 3, growFrom: 0.4, seconds: ticks(14), fadeTail: 0.6, flat: true, height: 0.04 });
  lighting.flash(c.scene, effectLight(tint, 2.5, ticks(14), { release: ticks(10) }), { position: { x: from.x, y: from.y, z: from.z } });
}

/**
 * Dark Phoenix, ticks 2 and 6 (ZzzCharacter.cpp:1782-1803): 40 JOINT_SPIRIT sub3 from +100 cm at random angles,
 * additive (1, 0.5, 0.1), Vel 140 plus 50 cm a tick along GetMagicScrew, LT 49, MaxTails 10, width 50, a
 * BITMAP_LIGHT (Scale 3) and a BITMAP_SHINY+1 (Scale 1.5) on the head every tick (ZzzEffectJoint.cpp:676-690, :3838-3897).
 */
const darkPhoenix = (n: number, feet: Vector3, c: SkillContext, graded = false): void => {
  if (n !== 2 && n !== 6) return;
  if (graded) spiritBurstGraded(feet, c, PHOENIX_GRADED_TINT, HOT_SPARKS);
  const tint: RGB = graded ? PHOENIX_GRADED_TINT : [1, 0.5, 0.1];
  const from = new Vector3(feet.x, feet.y + 1, feet.z);
  for (let i = 0; i < 40; i++) {
    const dir = muForward([randInt(360), randInt(360), randInt(360)], 1, new Vector3()).scaleInPlace(cm(140));
    const pos = from.clone();
    const screw = new Vector3();
    const slot = randInt(1000);
    const pts: number[] = [];
    // Built a tick at a time, as the original moves it: the head and its 10 tails.
    const path = (buf: number[]): number => {
      pos.addInPlace(dir);
      magicScrew(slot + Math.floor(fxNow() * 25), 1, 0, screw);
      pos.x += screw.x * cm(50);
      pos.y += screw.y * cm(50);
      pos.z += screw.z * cm(50);
      pts.push(pos.x, pos.y, pos.z);
      if (pts.length > 33) dropOldest(pts);
      return writePath(pts, buf);
    };
    const head: PointSource = out => out.copyFrom(pos);
    effects.spawn('joint', c.scene, from, { polyline: path, seconds: ticks(50), maxTails: 10, width: cm(50), colour: tint, texture: TEX.jointSpirit, fadeTail: 0 });
    effects.spawn('sprite', c.scene, from, { texture: TEX.flare, colour: tint, size: cm(64) * 3, roll: Math.random() * Math.PI * 2, seconds: ticks(50), fadeTail: 0, follow: head });
    effects.spawn('sprite', c.scene, from, { texture: TEX.shiny2, colour: tint, size: cm(32) * 1.5, aspect: 2, roll: Math.random() * Math.PI * 2, seconds: ticks(50), fadeTail: 0, follow: head });
    if (graded && i < 3) rideLightFor(c, PHOENIX_HEAD_LIGHT, head);
  }
};

/**
 * Hydra, tick 1 (ZzzCharacter.cpp:1903-1929): 9 BITMAP_BOSS_LASER sub0 from +50 cm at yaw + 60, + 100 ... + 380, a
 * full ring. Each is a row of 20 Spark03 cards of Scale 16 (5.12 tiles) 50 cm apart along its heading, for 20
 * ticks, and lights the ground under every card (ZzzEffect.cpp:978-996, :8967-9003).
 */
const hydra = (n: number, feet: Vector3, c: SkillContext, graded = false): void => {
  if (n !== 1) return;
  if (graded) {
    hydraGraded(feet, c);
    return;
  }
  const yaw = entityYaw(c.caster);
  for (let i = 1; i <= 9; i++) {
    const f = forwardOf(yaw + (20 + 40 * i) * DEG);
    for (let k = 0; k < 20; k++) {
      const p = new Vector3(feet.x + f.x * cm(50) * k, feet.y + cm(50), feet.z + f.z * cm(50) * k);
      effects.spawn('sprite', c.scene, p, { texture: TEX.spark3, colour: BOSS_LASER_TINT, size: cm(32) * 16, seconds: ticks(20), fadeTail: 0 });
    }
    for (const k of [5, 15]) lighting.flash(c.scene, BOSS_LASER_LIGHT, { position: { x: feet.x + f.x * cm(50) * k, y: feet.y, z: feet.z + f.z * cm(50) * k } });
  }
};

/** A laser's light: along the middle of its 9.5 tiles, reaching both ends, for its 20 ticks. */
const HYDRA_BEAM_LIGHT = effectLight(BOSS_LASER_TINT, 3, ticks(20), { release: ticks(6) });

/**
 * Graded Hydra: the same nine lasers of 20 Spark03 cards, but each card 3 tiles and at 0.22 of the tint so the
 * ring reads as nine beams instead of one white disc (180 5-tile cards clip under the bloom), a straight
 * JointLaser core down each, a flash where they leave the body, and one light per beam.
 */
function hydraGraded(feet: Vector3, c: SkillContext): void {
  const yaw = entityYaw(c.caster);
  const halo = scaleRGB(BOSS_LASER_TINT, 0.22);
  for (let i = 1; i <= 9; i++) {
    const f = forwardOf(yaw + (20 + 40 * i) * DEG);
    for (let k = 0; k < 20; k++) {
      const p = new Vector3(feet.x + f.x * cm(50) * k, feet.y + cm(50), feet.z + f.z * cm(50) * k);
      effects.spawn('sprite', c.scene, p, { texture: TEX.spark3, colour: halo, size: 3, seconds: ticks(20), fadeTail: 0.3 });
    }
    const root = new Vector3(feet.x + f.x * cm(40), feet.y + cm(50), feet.z + f.z * cm(40));
    const tip = new Vector3(feet.x + f.x * cm(50) * 19, feet.y + cm(50), feet.z + f.z * cm(50) * 19);
    effects.spawn('joint', c.scene, root, { to: tip, jitter: 0, segments: 2, width: 0.7, colour: [0.6, 0.8, 1], texture: TEX.jointLaser, seconds: ticks(20), fadeTail: 0.3 });
    effects.spawn('sprite', c.scene, tip, { texture: TEX.flareBlue, colour: [0.4, 0.6, 1], size: 1.4, seconds: ticks(20), fadeTail: 0.3 });
    lightHere(HYDRA_BEAM_LIGHT)(new Vector3(feet.x + f.x * cm(50) * 10, feet.y, feet.z + f.z * cm(50) * 10), c);
  }
  const core = new Vector3(feet.x, feet.y + cm(50), feet.z);
  effects.spawn('sprite', c.scene, core, { texture: TEX.flareBlue, colour: [0.45, 0.65, 1], size: 2.2, growFrom: 0.4, seconds: ticks(20), fadeTail: 0.5 });
  effects.spawn('particles', c.scene, core, { recipe: BLUE_SPARKS, count: 20 });
}

/**
 * Death Gorgon, tick 1 (ZzzCharacter.cpp:1956-1970): 18 MODEL_FIRE sub1 at Angle (0, 0, i * 20) and SOUND_METEORITE01.
 * The Gorgon owns them, so on their first move each is inside CheckTargetRange's 100 cm of it and ends there with
 * its two stones (ZzzEffect.cpp:245-285, :7976-7979): a one-tick ring of fire at +120 cm and 36 stones.
 */
const deathGorgon = (n: number, feet: Vector3, c: SkillContext, graded = false): void => {
  if (n !== 1) return;
  for (let i = 0; i < 18; i++) {
    const a = i * 20 * DEG;
    const f = forwardOf(a);
    const p = new Vector3(feet.x + f.x * cm(50), feet.y + cm(120), feet.z + f.z * cm(50));
    // Graded: each fireball held 6 ticks and burning out, since one tick never reaches the screen.
    const life = graded ? { seconds: ticks(6), fadeTail: 0.6 } : { seconds: ticks(1), fadeTail: 0 };
    effects.spawn('model', c.scene, p, { model: MODEL.fire, ...life, scale: (randInt(4) + 8) * 0.1, colour: RGBS.white, yaw: a, blendMesh: FIRE_BLEND_MESH });
    stones(2, 0.2)(p, c);
  }
  if (graded) {
    const ring = new Vector3(feet.x, feet.y + cm(120), feet.z);
    effects.spawn('sprite', c.scene, ring, { texture: TEX.flare, colour: [0.9, 0.4, 0.1], size: 2.6, growFrom: 0.4, grow: 1.3, seconds: ticks(10), fadeTail: 0.6 });
    effects.spawn('particles', c.scene, ring, { recipe: HOT_SPARKS, count: 24 });
    effects.spawn('particles', c.scene, ring, { recipe: FIRE_PUFF, count: 8 });
    groundGlowStep(scaleRGB(METEOR_TINT, 0.4), 3, ticks(14))(feet, c);
    lightHere(GORGON_LIGHT)(ring, c);
  }
  playCombat('Sound/eMeteorite', feet);
};
/** The ring of fire is 1 m across plus the fireballs' reach: about 1.2 tiles, bright for its 6 ticks. */
const GORGON_LIGHT = effectLight(METEOR_TINT, 1.4, ticks(10), { release: ticks(6), flicker: FX_FLICKER });

type BossTick = (n: number, feet: Vector3, c: SkillContext, graded: boolean) => void;

const magicSkeleton: BossTick = (n, feet, c, g) => {
  // rand_fps_check(2): heads is the inferno on tick 1 only, tails a meteor on any tick (ZzzCharacter.cpp:1650-1669).
  if (Math.random() < 0.5) {
    if (n === 1) (g ? bossInfernoGraded : bossInferno)(feet, c);
  } else scatteredMeteor(feet, c, g);
};
const balrog: BossTick = (n, feet, c, g) => {
  if (n === 1) {
    (g ? bossHellfireGraded : bossHellfire)(feet, c);
    playCombat('Sound/sHellFire', feet);
  }
  scatteredMeteor(feet, c, g);
};

/**
 * The AT_SKILL_BOSS branches by monster type (ZzzCharacter.cpp:1589-2000). Only the ones behind the skill gate:
 * the ungated attack effects (Death Beam Knight's and Zaikan's tick-1 CreateInferno, Hydra's BOSS_LASER+1) play on
 * every attack and are not a skill's.
 */
const BOSS_SKILL: Partial<Record<number, BossTick>> = {
  35: deathGorgon,
  38: balrog,
  49: hydra,
  // Zaikan: the staff ring on tick 14 (:1878-1902).
  59: (n, feet, c, g) => {
    if (n === 14) staffRing(feet, c, g);
  },
  // Death Beam Knight: a MODEL_SKILL_BLAST +/-400 cm every tick, the staff ring on tick 14 (:1814-1836).
  63: (n, feet, c, g) => {
    blast(new Vector3(feet.x + cm(randInt(800) - 400), feet.y, feet.z + cm(randInt(800) - 400)), c, g);
    if (n === 14) staffRing(feet, c, g);
  },
  // Cursed King: MODEL_SKILL_INFERNO sub1 on tick 1 (:1845-1854).
  66: (n, feet, c, g) => {
    if (n === 1) (g ? bossInfernoGraded : bossInferno)(feet, c);
  },
  67: balrog,
  72: phantomKnight,
  77: darkPhoenix,
  89: magicSkeleton,
  95: magicSkeleton,
  // Meteorite Trap: a meteor every tick (:1991-1998).
  103: (_n, feet, c, g) => scatteredMeteor(feet, c, g),
  112: magicSkeleton,
  118: magicSkeleton,
  124: magicSkeleton,
  130: magicSkeleton,
  143: magicSkeleton,
};

/** Row 50 (and 150 through its alias): the caster's AT_SKILL_BOSS branch on each of its 14 ticks, where it stands then. */
const bossSkillFor = (graded: boolean): Step => (_at, c) => {
  const run = c.caster.npcType !== undefined ? BOSS_SKILL[c.caster.npcType] : undefined;
  if (!run) return;
  for (let n = 1; n <= BOSS_TICKS; n++) {
    const fire = (): void => {
      if (!entityGone(c.caster)) run(n, entityPos(c.caster, 0, new Vector3()), c, graded);
    };
    if (n === 1) fire();
    else delay(ticks(n - 1), fire);
  }
};
const bossSkill = bossSkillFor(false);
const bossSkillGraded = bossSkillFor(true);

// Plasma Storm (76).

/** It fires when AttackTime reaches 15, 14 ticks after the 0x1E set it to 1 (WSclient.cpp:5565, ZzzCharacter.cpp:4606-4681). */
const PLASMA_DELAY = ticks(14);
/** GetSkillDistance(AT_SKILL_PLASMA_STORM_FENRIR), and the ten-body cap. */
const PLASMA_REACH = 6;
const PLASMA_TARGETS = 10;
/** MODEL_FENRIR_SKILL_THUNDER: MaxTails 50 (49 kept), 50 cm steps, MoveHumming 50 degrees, done within 75 cm (ZzzEffectJoint.cpp:1023-1030, :4624-4669). */
const BOLT_TAILS = 49;
const BOLT_STEP = cm(50);
const BOLT_TURN = 50 * DEG;
const BOLT_CLOSE = cm(75);
/** BITMAP_FLARE_FORCE subs 11-13: MaxTails 30, so 29 tails (ZzzEffectJoint.cpp:2496-2545, :2863-2866). */
const COIL_TAILS = 29;
/** RenderJoints skips a tail quad longer than 60 cm (ZzzEffectJoint.cpp:7071). */
const JOINT_MAX_SEGMENT = cm(60);
/** GetFenrirType (ZzzCharacter.cpp:179-189). */
const FENRIR_TYPE = { black: 0, red: 1, blue: 2, gold: 3 } as const;
/** MODEL_FENRIR_SKILL_THUNDER subs 0-3 (JOINT_THUNDER) and 4-7 (BITMAP_FLASH) (ZzzEffectJoint.cpp:1031-1067). */
const FENRIR_BOLTS: readonly { texture: string; colour: RGB }[] = [
  { texture: TEX.jointThunder, colour: [0.7, 1, 0.7] },
  { texture: TEX.jointThunder, colour: [1, 0.6, 0.6] },
  { texture: TEX.jointThunder, colour: [0.7, 0.7, 1] },
  { texture: TEX.jointThunder, colour: [0.9, 0.9, 0.3] },
  { texture: TEX.flash, colour: [0.1, 0.8, 0.1] },
  { texture: TEX.flash, colour: [1, 0.3, 0.2] },
  { texture: TEX.flash, colour: [0.2, 0.3, 1] },
  { texture: TEX.flash, colour: [0.8, 0.8, 0.1] },
];
/** BITMAP_FLARE_FORCE subs 11-13's Light; gold's 14 matches no branch and draws nothing (ZzzEffectJoint.cpp:2519-2531). */
const FENRIR_COILS: readonly (RGB | null)[] = [[0.7, 1, 0.7], [1, 0.6, 0.6], [0.7, 0.7, 1], null];

/** Drop a path's oldest point in place, without the array `splice` returns. */
function dropOldest(pts: number[]): void {
  pts.copyWithin(0, 3);
  pts.length -= 3;
}

/** A joint path callback's copy: the flat xyz list into the buffer, returning the point count. */
function writePath(pts: readonly number[], buf: number[]): number {
  const n = Math.min(pts.length, buf.length);
  for (let i = 0; i < n; i++) buf[i] = pts[i];
  return n / 3;
}

/**
 * One MODEL_FENRIR_SKILL_THUNDER (ZzzEffectJoint.cpp:4624-4669): every tick it steps up to 50 times - home on the
 * target + 80 cm by up to 50 degrees, lay a tail, stop within 75 cm, else advance 50 cm along the heading bent by
 * +/-512 / width degrees. The whole path is laid on its first tick and stays; the U runs one sheet per 8 tails,
 * scrolling 2 sheets a second, at a constant colour for LT 20 (:7077-7116).
 */
function fenrirBolt(c: SkillContext, start: Vector3, target: Entity, sub: number, widthCm: number, pitch0: number, yaw0: number, gain = 1): void {
  const look = FENRIR_BOLTS[sub];
  const pos = start.clone();
  const aim = entityPos(target, cm(80), new Vector3());
  const pts: number[] = [];
  let pitch = pitch0;
  let yaw = yaw0;
  effects.spawn('joint', c.scene, start, {
    polyline: buf => {
      for (let j = 0; j < BOLT_TAILS + 1; j++) {
        if (!entityGone(target)) entityPos(target, cm(80), aim);
        const flat = Math.hypot(aim.x - pos.x, aim.z - pos.z);
        yaw = turnAngle(yaw, createAngleDeg(pos.x, pos.z, aim.x, aim.z) * DEG, BOLT_TURN);
        pitch = turnAngle(pitch, (360 - createAngleDeg(pos.y, flat, aim.y, 0)) * DEG, BOLT_TURN);
        const dist = Math.hypot(flat, aim.y - pos.y);
        const p = pitch + ((randInt(1024) - 512) / widthCm) * DEG;
        const y = yaw + ((randInt(1024) - 512) / widthCm) * DEG;
        pts.push(pos.x, pos.y, pos.z);
        if (pts.length > BOLT_TAILS * 3) dropOldest(pts);
        if (dist < BOLT_CLOSE) break;
        pos.x += Math.cos(p) * Math.sin(y) * BOLT_STEP;
        pos.y -= Math.sin(p) * BOLT_STEP;
        pos.z -= Math.cos(p) * Math.cos(y) * BOLT_STEP;
      }
      return writePath(pts, buf);
    },
    maxTails: BOLT_TAILS - 1,
    width: cm(widthCm),
    colour: gain === 1 ? look.colour : scaleRGB(look.colour, gain),
    texture: look.texture,
    textureRepeats: (BOLT_TAILS - 1) / 8,
    textureScroll: 2,
    seconds: ticks(21),
    fadeTail: 0,
    maxSegment: JOINT_MAX_SEGMENT,
  });
}

/**
 * One BITMAP_FLARE_FORCE sub 11-13 (ZzzEffectJoint.cpp:2496-2545, :6612-6670): 2.8 m over the rider, 0.1 m ahead to
 * 0.29 m behind; after a 2-4 tick wait it lays 0, 2, 4 ... tails a tick up to 29. Each step drifts the centre
 * along its random heading (Velocity -3, then 2 more a step) and puts the point on a loop about it (sweep -180,
 * then -20 a step, radius 80 cm, 2.5 less a step) in the plane of that heading's yaw: a corkscrew. One sheet per
 * 14 tails scrolling 1 a second, Light / 1.3 a tick over its last 10.
 */
function fenrirCoil(c: SkillContext, colour: RGB): void {
  const f = forwardOf(entityYaw(c.caster));
  const back = cm(10 + randInt(40) - 20);
  const centre = entityPos(c.caster, cm(130 + 150), new Vector3());
  centre.x -= f.x * back;
  centre.z -= f.z * back;
  // The first tail: AngleMatrix(80, -180, 0) on (0, 0, 80) is 79 cm to -y and 14 cm down.
  const head = new Vector3(centre.x, centre.y - cm(13.9), centre.z - cm(78.8));
  const pitch = randInt(360) * DEG;
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);
  const yaw = randInt(360) * DEG;
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const wait = 2 + randInt(3);
  const pts: number[] = [];
  let left = wait;
  let steps = 1;
  let v = -3;
  let sweep = -180 * DEG;
  let r = 80;
  const life = 21 + wait;
  effects.spawn('joint', c.scene, centre, {
    polyline: buf => {
      if (pts.length / 3 < COIL_TAILS) {
        if (left > 0) left--;
        else {
          for (let i = 1; i < steps; i++) {
            pts.push(head.x, head.y, head.z);
            if (pts.length > COIL_TAILS * 3) dropOldest(pts);
            centre.x -= cm(v * cp * sy);
            centre.y += cm(v * sp);
            centre.z += cm(v * cp * cy);
            sweep -= 20 * DEG;
            const s = Math.sin(sweep);
            head.set(centre.x + cm(s * cy * r), centre.y + cm(Math.cos(sweep) * r), centre.z + cm(s * sy * r));
            v -= 2;
            r -= 2.5;
          }
          steps += 2;
        }
      }
      return writePath(pts, buf);
    },
    maxTails: COIL_TAILS - 1,
    width: cm(60),
    colour,
    texture: TEX.jointThunder,
    textureRepeats: (COIL_TAILS - 1) / 14,
    textureScroll: 1,
    seconds: ticks(life),
    // Light / 1.3 a tick over the last 10.
    intensity: t => Math.pow(1 / 1.3, Math.max(0, t / TICK - (life - 10))),
    maxSegment: JOINT_MAX_SEGMENT,
  });
}

/**
 * Who the bolts go to: every live KIND_MONSTER within 6 tiles (summons are KIND_PLAYER, so not them), and players
 * only while this client holds Left Ctrl, ten at most (ZzzCharacter.cpp:4610-4643).
 */
function plasmaTargets(caster: Entity): Entity[] {
  const world = storeRef().world;
  if (!world || !caster.transform) return [];
  let ctrl = false;
  try {
    ctrl = world.keyboardInput.pressedKeys.has('ControlLeft');
  } catch {
    ctrl = false;
  }
  const { x, z } = caster.transform.pos;
  const out: Entity[] = [];
  for (const e of world.netObjsQuery.entities) {
    if (e === caster || !e.transform || e.dying || e.objOutOfScope) continue;
    const type = e.npcType;
    // The NPC and trap ranges of attackSystem's isNpcOrTrapType.
    const monster =
      type !== undefined && !e.summonedBy && !(type > 200 && type < 260) && !(type >= 100 && type <= 110) && e.monsterAnimation?.action !== MonsterActionType.Die;
    const player = ctrl && type === undefined && !e.localPlayer;
    if (!monster && !player) continue;
    if (Math.hypot(e.transform.pos.x - x, e.transform.pos.z - z) > PLASMA_REACH) continue;
    out.push(e);
    if (out.length >= PLASMA_TARGETS) break;
  }
  return out;
}

/**
 * Plasma Storm, 14 ticks after the packet: SOUND_FENRIR_SKILL, then from 1.4 m ahead and 1.3 m up two pairs back
 * into the caster itself (sub T + sub 3+T, the original's 3+T giving the next variant's second colour), two pairs
 * (sub T + sub 4+T) into each body in reach, and six coils over the rider. The cast point is not used.
 */
const plasmaStormFor = (graded: boolean): Step => after(PLASMA_DELAY, (_at, c) => {
  const caster = c.caster;
  if (entityGone(caster)) return;
  playCombat('Sound/pWskill', caster.transform!.pos);
  const type = FENRIR_TYPE[fenrirVariant(caster.charAppearance?.pet)];
  const gain = graded ? PLASMA_BOLT_GAIN : 1;
  const pair = (target: Entity, second: number): void => {
    const start = entityPos(caster, cm(130), new Vector3());
    const f = forwardOf(entityYaw(caster));
    start.x += f.x * cm(140);
    start.z += f.z * cm(140);
    const pitch = randInt(360) * DEG;
    const yaw = randInt(360) * DEG;
    fenrirBolt(c, start, target, type, 100, pitch, yaw, gain);
    fenrirBolt(c, start, target, second, 80, pitch, yaw, gain);
  };
  for (let j = 0; j < 2; j++) pair(caster, 3 + type);
  const targets = plasmaTargets(caster);
  for (const target of targets) for (let j = 0; j < 2; j++) pair(target, 4 + type);
  const coil = FENRIR_COILS[type];
  if (coil) for (let k = 0; k < 6; k++) fenrirCoil(c, coil);
  if (graded) plasmaGrace(c, type, targets, coil);
});
const plasmaStorm = plasmaStormFor(false);
const plasmaStormGraded = plasmaStormFor(true);

// Plasma Storm on Enhanced and Ultra: the same bolts and coils, a touch under the clip where ribbons cross, a
// flash where they leave the rider and where they strike, sparks, and the thunder's light on each.

/** The bolts' colour on the graded tiers: overlapping pale-green thunder clipped to white at 1. */
const PLASMA_BOLT_GAIN = 0.8;
/** Per Fenrir variant (black, red, blue, gold), from its JOINT_THUNDER tint. */
const PLASMA_SPARKS: readonly ParticleRecipe[] = FENRIR_BOLTS.slice(0, 4).map(b => ({ ...ARC_MOTES, colour: b.colour, size: 0.14, power: 3.5, life: 0.45, capacity: 128 }));
/** The strike: its flash is 1.3 tiles across, lit for the rest of the bolts' life with the thunder's flicker. */
const PLASMA_HIT_LIGHTS: readonly LightRecipe[] = FENRIR_BOLTS.slice(0, 4).map(b => effectLight(b.colour, 1, ticks(18), { release: ticks(6), flicker: FX_FLICKER }));
/** Where the bolts leave, 1.4 m ahead of the rider, and the rider under them. */
const PLASMA_ORIGIN_LIGHTS: readonly LightRecipe[] = FENRIR_BOLTS.slice(0, 4).map(b => effectLight(b.colour, 1.2, ticks(21), { release: ticks(6), flicker: FX_FLICKER }));

function plasmaGrace(c: SkillContext, type: number, targets: readonly Entity[], coil: RGB | null): void {
  const caster = c.caster;
  const tint = FENRIR_BOLTS[type].colour;
  // flare01 is blue-white: the pale thunder tints read lavender on it, so its cards take the saturated BITMAP_FLASH tint.
  const card = FENRIR_BOLTS[4 + type].colour;
  const origin = entityPos(caster, cm(130), new Vector3());
  const f = forwardOf(entityYaw(caster));
  origin.x += f.x * cm(140);
  origin.z += f.z * cm(140);
  effects.spawn('sprite', c.scene, origin, { texture: TEX.flare, colour: scaleRGB(card, 0.6), size: 1.4, growFrom: 0.4, seconds: ticks(8), fadeTail: 0.6 });
  effects.spawn('particles', c.scene, origin, { recipe: PLASMA_SPARKS[type], count: 12 });
  lightHere(PLASMA_ORIGIN_LIGHTS[type])(origin, c);
  // The bolts reach the bodies about three ticks after they leave the rider.
  delay(ticks(3), () => {
    for (const target of targets) {
      if (entityGone(target)) continue;
      const chest = followEntity(target, cm(80));
      const at = chest(new Vector3());
      effects.spawn('sprite', c.scene, at, { texture: TEX.flare, colour: scaleRGB(card, 0.5), size: 1.3, seconds: ticks(18), fadeTail: 0.5, follow: chest });
      effects.spawn('sprite', c.scene, at, { texture: TEX.thunder, colour: tint, size: 1.2, spin: 8, seconds: ticks(8), fadeTail: 0.5, follow: chest });
      effects.spawn('particles', c.scene, at, { recipe: PLASMA_SPARKS[type], count: 12 });
      rideLightFor(c, PLASMA_HIT_LIGHTS[type], chest);
    }
  });
  // The coils' corkscrews spread about 1.2 tiles over the rider's head.
  if (coil) rideLightFor(c, effectLight(coil, 1.2, ticks(24), { release: ticks(10) }), followEntity(caster, cm(280)));
}

export const miscSkills: Partial<Record<number, SkillVisual>> = {
  // 30-36 Summons (Goblin, Stone Golem, Assassin, Elite Yeti, Dark Knight, Bali, Soldier): 14 ticks after the
  // 0x19, BITMAP_MAGIC+1 sub3 at the caster's feet and its CreateHealing streaks. The summon's own arrival
  // plays from the 0x1F create flag (playSummonArrival).
  // Enhanced: the same, the streaks drawn as glowing comets, a warm pool, embers, and their light.
  30: { area: elfSummon, impact: elfSummon, enhanced: SUMMON_GRADED }, 31: { area: elfSummon, impact: elfSummon, enhanced: SUMMON_GRADED },
  32: { area: elfSummon, impact: elfSummon, enhanced: SUMMON_GRADED }, 33: { area: elfSummon, impact: elfSummon, enhanced: SUMMON_GRADED },
  34: { area: elfSummon, impact: elfSummon, enhanced: SUMMON_GRADED }, 35: { area: elfSummon, impact: elfSummon, enhanced: SUMMON_GRADED },
  36: { area: elfSummon, impact: elfSummon, enhanced: SUMMON_GRADED },
  // 50 AT_SKILL_BOSS (OpenMU's Flame of Evil, the Lost Tower Meteorite Trap's): only AttackTime 1, then the
  // caster's per-monster branch of AttackEffect on ticks 1..14 (bossSkill). 150 lands here too (MASTER_ALIASES).
  // Enhanced: the same pieces with glow, sparks, embers and ground contact, each lit by effectLight.
  50: { impact: bossSkill, area: bossSkill, enhanced: { impact: bossSkillGraded, area: bossSkillGraded } },
  // 76 Plasma Storm (Fenrir): 14 ticks after the 0x1E, homing JOINT_THUNDER / FLASH pairs back into the rider and
  // into every monster within 6 tiles, and six thunder coils over him, coloured by the Fenrir (plasmaStorm).
  // Enhanced: the bolts a touch under the clip, flashes, sparks and the thunder's light at both ends.
  76: { area: plasmaStorm, impact: plasmaStorm, enhanced: { area: plasmaStormGraded, impact: plasmaStormGraded } },
};
