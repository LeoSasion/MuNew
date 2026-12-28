import { earthQuake } from '../../camera';
import type { Entity } from '../../ecs/world';
import { effects, type EffectHandle } from '../../effects';
import {
  fxNow, entityPos, entityGone, delay, entityYaw, lerp, bonePos, type RGB, type ParticleRecipe, type PointSource,
  type SheetCells,
} from '../../effects/core';
import type { Ray } from '../../effects/rays';
import { TEX, RGBS, MODEL, SMOKE, STEEL_GLINTS, BLOOD_CHIPS, BLOOD_MIST } from '../../effects/recipes';
import { Vector3, type Scene } from '../../libs/babylon/exports';
import { lighting } from '../../lighting';
import { playCombat } from '../../sound/combat';
import type { Sounds } from '../../sound/recipes';
import { itemObjectAttribute } from '../itemObjectAttribute';
import { ItemsDatabase } from '../itemsDatabase';
import { inHellas } from '../locomotion';
import { PlayerAction } from '../objects/enum';
import { storeRef } from '../storeRef';
import { TW_NOMOVE, TW_NOGROUND, TW_WATER } from '../terrain/consts';
import { ENUM_WORLD } from '../types';
import { RIGHT_HAND_BONE } from '../weaponAttachment';
import {
  whenClipKey, seq, atCaster, cm, TICK, weaponsOf, ticks, perTick, DEG, forwardOf, QUAKE_SCROLL, groundAt,
  explosion, sprite, particles, ringOf, after, WEAPON_LINK_BONE, CAST_HEIGHT, magicScrew, IMPACT_HEIGHT, toward,
  lightAt, type SkillVisual, type SkillContext, type Step,
} from './shared';

// ---- dk2 steps

const rand = (min: number, max: number): number => min + Math.random() * (max - min);

/** The original's `Angle` (MU Z-up; pitch, roll, yaw in radians) as a node rotation: `(-a0, -a2, -a1)` (common/renderAngles.ts). */
const muAngles = (out: Vector3, pitch: number, roll: number, yaw: number): Vector3 => out.set(-pitch, -yaw, -roll);
/** `VectorRotate((x, y, 0), AngleMatrix(0, 0, yaw))` in cm, added to `out` in tiles. MU (x, y) is world (x, z). */
const addMuOffset = (out: Vector3, yaw: number, x: number, y: number): Vector3 => {
  out.x += cm(x * Math.cos(yaw) - y * Math.sin(yaw));
  out.z += cm(x * Math.sin(yaw) + y * Math.cos(yaw));
  return out;
};
/** `VectorRotate((0, -1, 0), AngleMatrix(pitch, 0, yaw))`: the way a JOINT_SPARK's `Velocity` carries its head. */
const sparkHeading = (pitch: number, yaw: number): Vector3 =>
  new Vector3(Math.sin(yaw) * Math.cos(pitch), -Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch));

/** `RequestTerrainLight` at a point, as the grey level the original's BodyLight adds `o->Light` to. */
function terrainLevel(x: number, z: number): number {
  const l = storeRef().world?.getTerrainLight(x, z);
  return l ? 0.2126 * l.x + 0.7152 * l.y + 0.0722 * l.z : 1;
}
/** A `BodyLight x BlendMeshLight` brightness over a tick curve, clamped as the fixed-function colour was. */
const lit = (body: number, blendMeshLight: (tick: number) => number) => (t: number): number =>
  Math.min(1, body * blendMeshLight(t / TICK));

/** Play one of the original's `PlayBuffer`s at the caster. */
const sayAt = (c: SkillContext, key: Sounds): void => {
  const t = c.caster.transform;
  if (t) playCombat(key, { x: t.pos.x, z: t.pos.z });
};

/** `c->Weapon[0]` - appearance slot 0 (`leftHand`), drawn in the right hand on bone 33 - with the level and tier it is drawn at. */
function wieldedWeapon(e: Entity): { file: string; group: number; num: number; stamp: Record<string, unknown> } | null {
  const part = weaponsOf(e)?.leftHand;
  if (!part) return null;
  const item = ItemsDatabase.getItem(part.group, part.num);
  if (!item) return null;
  const meta = (e.modelObject as { Weapon1?: { getMeshes(all: boolean): { metadata?: Record<string, unknown> }[] } } | undefined)?.Weapon1?.getMeshes(true)[0]?.metadata;
  return {
    file: item.szModelFolder + item.szModelName,
    group: part.group,
    num: part.num,
    stamp: { itemTier: meta?.itemTier ?? null, itemLvl: meta?.itemLvl ?? 0, isExcellent: meta?.isExcellent ?? false },
  };
}
/** `ItemObjectAttribute`'s scale: 0.8, and 0.7 from MODEL_SPEAR to MODEL_PLATINA_STAFF (spears, bows, staffs; ZzzObject.cpp:5175-5178). */
const itemScale = (w: { group: number; num: number }): number => (w.group === 3 || w.group === 4 || (w.group === 5 && w.num <= 13) ? 0.7 : 0.8);
/** `ItemObjectAttribute` overwrites `o->Light` with 0.3 grey before `RequestTerrainLight` is added to it (ZzzObject.cpp:5157). */
const ITEM_LIGHT: RGB = [0.3, 0.3, 0.3];

/**
 * BITMAP_JOINT_SPARK sub0 (ZzzEffectJoint.cpp:950-959): Spark01, white, 6-25 cm a tick along its `Angle`,
 * LT 8-15, two tails. Drawn as a stretched particle rather than a two-point ribbon: a Twisting Slash throws
 * twenty a tick. 2 cm wide and one tick of travel long, 6-25 cm with its speed.
 */
const JOINT_SPARKS: ParticleRecipe = {
  texture: TEX.spark,
  colour: RGBS.white,
  size: 0.02,
  sizeJitter: 0,
  stretch: 12.5,
  stretchBySpeed: true,
  aimed: true,
  life: ticks(15),
  lifeJitter: 7 / 15,
  box: [0.1, 0, 0.1],
  dir1: [0, 0, 0],
  dir2: [0, 0, 0],
  power: perTick(25),
  powerJitter: 19 / 25,
  capacity: 600,
};
/** BITMAP_SPARK sub0 (ZzzEffectParticle.cpp): a Spark02 chip thrown up and falling, 1.6-2.8 cm; 3 cm. */
const SPARK_CHIPS: ParticleRecipe = {
  texture: TEX.spark2,
  colour: RGBS.white,
  size: 0.03,
  life: 1.2,
  power: 1.5,
  gravity: -4,
  dir1: [-0.6, 0.4, -0.6],
  dir2: [0.6, 1, 0.6],
};
/** One JOINT_SPARK at `at` along `heading`, with a `chip` chance of a Spark02 chip beside it. */
function jointSpark(scene: Scene, at: Vector3, heading: Vector3, chip: number): void {
  effects.spawn('particles', scene, at, { recipe: JOINT_SPARKS, count: 1, heading });
  if (Math.random() < chip) effects.spawn('particles', scene, at, { recipe: SPARK_CHIPS, count: 1 });
}

/**
 * BITMAP_SMOKE sub3 (ZzzEffectParticle.cpp:1250-1255, :5330-5335): LT 10, Scale 0.8-1.1 of the 64-texel
 * smoke01 growing 0.1 a tick, thrown 40-47 cm along a random heading pitched +-45° and slowing x0.4 a tick,
 * Light (0.8, 0.8, 1) x LifeTime / 8.
 */
const WHEEL_SMOKE: ParticleRecipe = {
  texture: TEX.smoke,
  colour: [0.8, 0.8, 1],
  size: cm(64) * 0.95,
  sizeJitter: 0.15,
  life: ticks(10),
  lifeJitter: 0,
  endScale: 2,
  box: [0, 0, 0],
  dir1: [-1, -0.7, -1],
  dir2: [1, 0.7, 1],
  power: 1.7,
  powerJitter: 0.1,
  spin: 0,
};

/**
 * In Hellas the sparks become BITMAP_WATERFALL_5 sub3 spray 120 cm up (MoveHandlers.cpp:2816-2827;
 * ZzzEffectParticle.cpp:3432-3437, :8407-8412): LT 20, 64 texels x 1.6, Light 0.5, 7-11 cm a tick down
 * along the orbit's pitched +-30° heading, turning 4° a tick.
 */
const WHEEL_SPRAY: ParticleRecipe = {
  texture: 'Effect/waterFall5.OZJ',
  colour: [0.5, 0.5, 0.5],
  size: cm(64) * 1.6,
  sizeJitter: 0,
  life: ticks(20),
  lifeJitter: 0,
  endScale: 0.94,
  box: [0.1, 0, 0.1],
  dir1: [-0.5, -1, -0.5],
  dir2: [0.5, -0.85, 0.5],
  power: perTick(9),
  powerJitter: 2 / 9,
  spin: 4 * DEG * 25,
  capacity: 200,
};

/** MODEL_SKILL_WHEEL2's alpha per copy: SubType `4 - LifeTime` of WHEEL1 runs -1..3 (MoveHandlers.cpp:2772-2800). */
const WHEEL_ALPHAS = [1, 1, 0.6, 0.5, 0.4];

/** Graded tiers: the sparks cool from white to orange as they die, a little wider. */
const JOINT_SPARKS_HD: ParticleRecipe = { ...JOINT_SPARKS, colour: [1, 0.92, 0.75], colourEnd: [1, 0.45, 0.12], size: 0.024 };
/** Graded tiers: hot chips that bounce off the blade, one in three sparks. */
const SPARK_CHIPS_HD: ParticleRecipe = { ...SPARK_CHIPS, colour: [1, 0.85, 0.55], colourEnd: [1, 0.35, 0.08], size: 0.04, life: 0.7, power: 2.2, gravity: -7, capacity: 256 };
/**
 * Graded tiers: smoke01 is an additive square that the tone curve lifts to a grey slab over the grass; the
 * same puff as a soft dust cloud with real alpha, kicked low along the ground under each copy.
 */
const WHEEL_DUST: ParticleRecipe = {
  texture: TEX.smokeAlpha,
  softEdge: true,
  colour: [0.42, 0.38, 0.33],
  colourEnd: [0.3, 0.27, 0.24],
  size: 0.55,
  sizeJitter: 0.3,
  life: 0.7,
  lifeJitter: 0.3,
  endScale: 2.2,
  box: [0.15, 0, 0.15],
  dir1: [-1, 0.1, -1],
  dir2: [1, 0.5, 1],
  power: 0.9,
  powerJitter: 0.4,
  spin: 1,
  blend: 'alpha',
  capacity: 192,
};
/** Graded tiers: the flare01 glow warmer and smaller, so it no longer blows out the grass under it. */
const WHEEL_GLOW_HD: RGB = [0.85, 0.62, 0.4];
/** Graded tiers: the band each copy sweeps, the blade's reach either side of its orbit, at its height. */
const WHEEL_SWEEP_HALF = 0.45;
const WHEEL_SWEEP: RGB = [0.34, 0.38, 0.48];

/**
 * One MODEL_SKILL_WHEEL2 (MoveHandlers.cpp:2779-2857, RenderWheelWeapon ZzzEffect.cpp:8616-8648): LT 25,
 * 150 cm ahead of the owner (180 with a spear) at an `Angle[2]` that starts at the cast facing and turns
 * -18° a tick; drawn 100 cm up with `Angle[1] = 90` (the blade flat) and an extra yaw of -30° per tick on
 * top. Every tick under it: one smoke, four sparks trailing the turn, a flare01 glow and the grey light.
 */
function wheelCopy(c: SkillContext, skill: number, yaw0: number, radius: number, weapon: ReturnType<typeof wieldedWeapon>, alpha: number, hd: boolean): void {
  const caster = c.caster;
  const t0 = fxNow();
  const age = (): number => (fxNow() - t0) / TICK;
  const orbit = (): number => yaw0 - 18 * DEG * age();
  const ground: PointSource = out => {
    entityPos(caster, 0, out);
    const f = forwardOf(orbit());
    out.x += f.x * radius;
    out.z += f.z * radius;
    return out;
  };
  const seconds = ticks(25);
  const start = ground(new Vector3());
  const hellas = inHellas(storeRef().world?.mapIndex ?? -1);
  if (weapon) {
    effects.spawn('model', c.scene, start, {
      model: weapon.file,
      seconds,
      scale: itemScale(weapon),
      alpha,
      fadeTail: 0,
      native: { light: ITEM_LIGHT, stamp: weapon.stamp, ...itemObjectAttribute(weapon.group, weapon.num) },
      follow: out => {
        ground(out);
        out.y += 1;
        return out;
      },
      rotate: out => muAngles(out, 0, 90 * DEG, orbit() - 30 * DEG * (age() + 1)),
    });
  }
  const glow = hd ? { colour: WHEEL_GLOW_HD, size: cm(64) * 1.5 } : { colour: [1, 0.8, 0.6] as RGB, size: cm(64) * 2 };
  effects.spawn('sprite', c.scene, start, { texture: TEX.flare, ...glow, seconds, fadeTail: 0.05, height: cm(hellas ? 60 : 20), follow: ground });
  if (hd) {
    // Graded tiers: the band the whirling blade sweeps, so the five copies read as one wheel.
    const band = (r: number): PointSource => out => {
      entityPos(caster, 1, out);
      const f = forwardOf(orbit());
      out.x += f.x * r;
      out.z += f.z * r;
      return out;
    };
    const w = alpha * 0.8 + 0.2;
    effects.spawn('blur', c.scene, start, {
      follow: band(radius + WHEEL_SWEEP_HALF),
      base: band(radius - WHEEL_SWEEP_HALF),
      texture: TEX.swordBlur,
      colour: [WHEEL_SWEEP[0] * w, WHEEL_SWEEP[1] * w, WHEEL_SWEEP[2] * w],
      seconds: seconds - ticks(3),
      until: () => entityGone(caster),
    });
  }
  lighting.skillBody(c.scene, skill, 'wheel', out => {
    const t = caster.transform;
    if (!t) return;
    const f = forwardOf(orbit());
    out.x = t.pos.x + f.x * radius;
    out.y = t.pos.y;
    out.z = t.pos.z + f.z * radius;
  });
  const p = new Vector3();
  for (let k = 0; k < 25; k++) {
    delay(ticks(k), () => {
      if (entityGone(caster)) return;
      ground(p);
      if (hd) {
        if (k % 2 === 0) effects.spawn('particles', c.scene, p, { recipe: WHEEL_DUST, count: 1 });
      } else effects.spawn('particles', c.scene, p, { recipe: WHEEL_SMOKE, count: 1 });
      if (hellas) {
        effects.spawn('particles', c.scene, new Vector3(p.x, p.y + cm(120), p.z), { recipe: WHEEL_SPRAY, count: 1 });
        return;
      }
      const a = orbit();
      for (let j = 0; j < 4; j++) {
        const at = new Vector3(p.x + rand(-0.1, 0.1), p.y, p.z + rand(-0.1, 0.1));
        if (hd) {
          effects.spawn('particles', c.scene, at, { recipe: JOINT_SPARKS_HD, count: 1, heading: sparkHeading(rand(-30, 30) * DEG, a + rand(90, 120) * DEG) });
          if (Math.random() < 1 / 3) effects.spawn('particles', c.scene, at, { recipe: SPARK_CHIPS_HD, count: 1 });
        } else jointSpark(c.scene, at, sparkHeading(rand(-30, 30) * DEG, a + rand(90, 120) * DEG), 0.25);
      }
    });
  }
}

/**
 * Twisting Slash at its impact key (ZzzCharacter.cpp:4410-4422): SOUND_SKILL_SWORD4, MODEL_SKILL_WHEEL1 (LT 5,
 * one WHEEL2 copy a tick) and `PostMoveProcess_Active(15)`, which keeps `Weapon[0]` out of the hand.
 */
const twistingSlashOf = (hd: boolean): Step => (_at, c) => {
  const skill = c.base;
  const yaw0 = entityYaw(c.caster);
  const weapon = wieldedWeapon(c.caster);
  const radius = cm(weapon?.group === 3 ? 180 : 150);
  sayAt(c, 'Sound/sKnightSkill4');
  if (weapon) effects.spawn('weaponHide', c.scene, Vector3.Zero(), { entity: c.caster, seconds: ticks(15) });
  for (let i = 0; i < WHEEL_ALPHAS.length; i++) {
    const alpha = WHEEL_ALPHAS[i];
    delay(ticks(i), () => {
      if (!entityGone(c.caster)) wheelCopy(c, skill, yaw0, radius, weapon, alpha, hd);
    });
  }
};
const twistingSlash = twistingSlashOf(false);

/** A tick curve sampled from a table, linear between samples and held at the ends. */
function curve(values: readonly number[]): (tick: number) => number {
  return tick => {
    if (tick <= 0) return values[0];
    const i = Math.floor(tick);
    if (i >= values.length - 1) return values[values.length - 1];
    return lerp(values[i], values[i + 1], tick - i);
  }
}

/**
 * MODEL_SKILL_FURY_STRIKE's flight (MoveHandlers.cpp:3107-3170): on LT 20..12 the weapon sits at
 * `StartPosition + AngleMatrix(HeadAngle = (80, 0, facing + 180)) x (0, sin(angle) x 260, 0)`, 200 cm + Gravity up,
 * `angle = (20 - LT) x 15°` to LT 16 then 135°, Gravity 50 +8 a tick, negated at LT 15 and -8 a tick after.
 * Per tick after spawn: [forward, up] in cm.
 */
const FURY_PATH: readonly (readonly [number, number])[] = (() => {
  const out: [number, number][] = [];
  let gravity = 50;
  for (let n = 0; n <= 8; n++) {
    const lifeTime = 20 - n;
    const angle = lifeTime > 15 ? n * 15 : 135;
    if (lifeTime === 15) gravity = -gravity;
    gravity += lifeTime > 15 ? 8 : -8;
    const d = Math.sin(angle * DEG) * 260;
    out.push([Math.cos(80 * DEG) * d, Math.sin(80 * DEG) * d + gravity + 200]);
  }
  return out;
})();
const FURY_FORWARD = curve(FURY_PATH.map(p => p[0]));
const FURY_UP = curve(FURY_PATH.map(p => p[1]));

/** MODEL_WAVE (ZzzEffect.cpp:1338-1345, MoveHandlers.cpp:2585-2602): Scale 0.5 +1.2 a tick to past 2, then +0.1; sinking 1.8, then 1.5 cm a tick. */
const WAVE_SCALE = curve([0.5, 1.7, 2.9, 3, 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7, 3.8, 3.9, 4, 4.1, 4.2]);
const WAVE_SINK = curve([0, 1.8, 3.6, 5.1, 6.6, 8.1, 9.6, 11.1, 12.6, 14.1, 15.6, 17.1, 18.6, 20.1, 21.6, 23.1]);
const WAVE_DRIFT = curve([0, 1.2, 2.4, 3.4, 4.4, 5.4, 6.4, 7.4, 8.4, 9.4, 10.4, 11.4, 12.4, 13.4, 14.4, 15.4]);
/** Its BlendMeshLight: 1.5 until the scale passes 2, then LifeTime / 30. */
const waveLight = (tick: number): number => (tick < 2 ? 1.5 : (15 - tick) / 30);

/** EarthQuake02 / 05 / 08's BlendMeshLight: `(LT0 - LifeTime) x 0.1` for the first ten ticks, then `LifeTime x 0.1` (ZzzEffect.cpp:7131-7258). */
const rampThenFade = (life: number) => (tick: number): number => (tick < 10 ? tick * 0.1 : (life - tick) * 0.1);
/** EarthQuake01 / 04 / 07's `LifeTime x 0.1 / 3`. */
const fadeThirty = (life: number) => (tick: number): number => (life - tick) / 30;

/** A MODEL_STONE1/2 sub0 chip thrown from within 150 cm of `at` (ZzzEffect.cpp:7137-7146). */
function furyStone(scene: Scene, at: Vector3): void {
  const a = Math.random() * Math.PI * 2;
  const r = cm(rand(0, 150));
  const p = new Vector3(at.x + Math.cos(a) * r, at.y, at.z + Math.sin(a) * r);
  effects.spawn('debris', scene, p, { model: Math.random() < 0.5 ? MODEL.stone : MODEL.stone2, count: 1 });
}

/** Where one EarthQuake model of a set sits: its point, `Scale` and MU yaw. */
interface QuakePlace {
  at: Vector3;
  scale: number;
  yaw: number;
}

/**
 * A set of one of Rageful Blow's EarthQuake models spawned on one tick: additive with its own BlendMeshLight
 * curve, or textured (`+3`). Each sinks 0.5 cm a tick once its LifeTime is under `sinkBelow`
 * (ZzzEffect.cpp:7105-7262). One spawn, the rest of the set drawn as its instanced copies.
 */
function quake(c: SkillContext, m: string, places: readonly QuakePlace[], life: number, body: number, blendMeshLight: ((tick: number) => number) | null, sinkBelow: number, scroll = false, tint: RGB = RGBS.white): void {
  if (!places.length) return;
  const at = places[0].at;
  const t0 = fxNow();
  effects.spawn('model', c.scene, at, {
    model: m,
    seconds: ticks(life),
    scale: places[0].scale,
    yaw: -places[0].yaw,
    copies: places.length > 1 ? places.slice(1).map(p => ({ at: p.at, scale: p.scale, yaw: -p.yaw })) : undefined,
    fadeTail: 0,
    scrollU: scroll ? QUAKE_SCROLL : undefined,
    follow: out => out.set(at.x, at.y - cm(0.5 * Math.max(0, (fxNow() - t0) / TICK - (life - sinkBelow))), at.z),
    ...(blendMeshLight ? { colour: tint, intensity: lit(body, blendMeshLight) } : { native: { light: ITEM_LIGHT } }),
  });
}

/** EarthQuake01's camera kick, `(rand() % 8 - 4) x 0.1`°, on the ticks its LifeTime is over 15 and a multiple of 3 (ZzzEffect.cpp:7109-7112). */
function craterShake(): void {
  for (let lt = 33; lt > 15; lt -= 3) {
    const kick = (): void => earthQuake((Math.floor(Math.random() * 8) - 4) * 0.1);
    // Re-rolled through the tick, as every frame of it writes the global.
    delay(ticks(35 - lt), kick);
    delay(ticks(35 - lt + 0.5), kick);
  }
}

/** A glow wall's stone chips: one in `every` ticks between `from` and `to` ticks of its life. */
function wallStones(c: SkillContext, at: Vector3, from: number, to: number, every: number): void {
  for (let k = from; k <= to; k++) {
    if (Math.random() < 1 / every) delay(ticks(k), () => furyStone(c.scene, at));
  }
}

/** Graded tiers: embers lifting off the crater, the satellites and the crack tips while they glow. */
const FURY_EMBERS: ParticleRecipe = {
  texture: TEX.spark2,
  colour: [1, 0.62, 0.28],
  colourEnd: [0.75, 0.16, 0.03],
  size: 0.09,
  sizeJitter: 0.4,
  life: 0.9,
  lifeJitter: 0.4,
  box: [0.35, 0.02, 0.35],
  dir1: [-0.3, 1, -0.3],
  dir2: [0.3, 1, 0.3],
  power: 1.1,
  powerJitter: 0.5,
  gravity: -0.4,
  capacity: 256,
};
/** Graded tiers: the hot chips the impact throws. */
const FURY_BURST_SPARKS: ParticleRecipe = {
  ...FURY_EMBERS,
  size: 0.12,
  life: 0.7,
  box: [0.2, 0.1, 0.2],
  dir1: [-1, 0.6, -1],
  dir2: [1, 1.5, 1],
  power: 4.5,
  gravity: -8,
  capacity: 128,
};
/** Graded tiers: the dust skirt the impact throws flat along the ground. */
const FURY_DUST: ParticleRecipe = {
  texture: TEX.smokeAlpha,
  softEdge: true,
  colour: [0.36, 0.3, 0.25],
  colourEnd: [0.26, 0.22, 0.19],
  size: 0.8,
  sizeJitter: 0.3,
  life: 1.1,
  lifeJitter: 0.3,
  box: [0.2, 0, 0.2],
  dir1: [-1, 0.15, -1],
  dir2: [1, 0.35, 1],
  power: 1.4,
  powerJitter: 0.4,
  endScale: 2.6,
  spin: 0.6,
  blend: 'alpha',
  capacity: 128,
};
/** Graded tiers: the glow walls and cracks pulled toward orange; the tone curve took the untinted fire sheets to a pale peach. */
const FURY_GLOW_HD: RGB = [1, 0.62, 0.38];
/** Graded tiers: the thrown weapon's smear, steel grey. */
const FURY_SMEAR: RGB = [0.4, 0.44, 0.55];

/**
 * Rageful Blow from clip key 1 (ZzzCharacter.cpp:4159-4168, :3045-3048): SOUND_FURY_STRIKE1 and
 * MODEL_SKILL_FURY_STRIKE at the feet - the wielded weapon thrown up tumbling 80° a tick; at LT 13 the
 * MODEL_TAIL streaks and SOUND_FURY_STRIKE2; at LT 11 the impact (explosion, sparks, MODEL_WAVE, the crater
 * +3/+1/+2 and five +4/+5 satellites); at LT 10 twenty +7/+8 cracks in five branches and SOUND_FURY_STRIKE3
 * (MoveHandlers.cpp:2939-3175).
 */
const furyStrikeOf = (hd: boolean): Step => (_at, c) => {
  const caster = c.caster;
  const skill = c.base;
  const yaw0 = entityYaw(caster);
  const feet = entityPos(caster, 0, new Vector3());
  const fwd = forwardOf(yaw0);
  const weapon = wieldedWeapon(caster);
  const glowTint = hd ? FURY_GLOW_HD : RGBS.white;
  const pathAt = (tick: number, out: Vector3): Vector3 =>
    out.set(feet.x + fwd.x * cm(FURY_FORWARD(tick)), feet.y + cm(FURY_UP(tick)), feet.z + fwd.z * cm(FURY_FORWARD(tick)));
  sayAt(c, 'Sound/eRageBlow_1');

  if (weapon) {
    const t0 = fxNow();
    effects.spawn('model', c.scene, pathAt(0, new Vector3()), {
      model: weapon.file,
      seconds: ticks(9),
      scale: itemScale(weapon),
      fadeTail: 0,
      native: { light: ITEM_LIGHT, stamp: weapon.stamp, ...itemObjectAttribute(weapon.group, weapon.num) },
      follow: out => pathAt((fxNow() - t0) / TICK, out),
      rotate: out => muAngles(out, 80 * DEG * ((fxNow() - t0) / TICK + 1), 0, yaw0 + 330 * DEG),
    });
    if (hd) {
      effects.spawn('joint', c.scene, pathAt(0, new Vector3()), {
        head: out => pathAt((fxNow() - t0) / TICK, out),
        maxTails: 5,
        smooth: 3,
        taper: true,
        width: 0.45,
        colour: FURY_SMEAR,
        texture: TEX.flare2,
        seconds: ticks(10),
        fadeTail: 0.3,
      });
    }
  }

  // LT 13: eight MODEL_TAIL at the weapon's LT-14 point + (-25, -40), four 50 cm apart and four 30 cm apart
  // shifted 20-49 cm on x and +-250 cm up; LT 6, Light 0.5, BlendMeshLight LT / 20, falling 80 cm +60 a tick.
  delay(ticks(7), () => {
    if (entityGone(caster)) return;
    sayAt(c, 'Sound/eRageBlow_2');
    const base = addMuOffset(pathAt(6, new Vector3()), entityYaw(caster), -25, -40);
    const body = terrainLevel(base.x, base.z) + 0.5;
    const tail = (x: number, y: number, z: number): void => {
      const top = new Vector3(x, y, z);
      effects.spawn('model', c.scene, top, {
        model: MODEL.tail,
        seconds: ticks(6),
        colour: RGBS.white,
        yaw: -45 * DEG,
        fadeTail: 0,
        intensity: lit(body, tick => (6 - tick) / 20),
        follow: out => {
          const a = Math.max(0, (fxNow() - t1) / TICK);
          return out.set(top.x, top.y - cm((a + 1) * (80 + 30 * a)), top.z);
        },
      });
    };
    const t1 = fxNow();
    for (let i = 0; i < 4; i++) tail(base.x, base.y - cm(i * 50), base.z);
    const x = base.x + cm(rand(20, 50));
    const y = base.y + cm(rand(-250, 250));
    for (let i = 0; i < 4; i++) tail(x, y - cm(i * 30), base.z);
  });

  // LT 11: the impact 80 cm past the weapon's LT-12 point and 25 cm aside, 25 cm over the ground.
  const hit = new Vector3();
  delay(ticks(9), () => {
    if (entityGone(caster)) return;
    const yaw = entityYaw(caster);
    addMuOffset(pathAt(8, hit), yaw, -25, -80);
    hit.y = groundAt(hit.x, hit.z, feet.y) + cm(25);
    explosion(RGBS.white, 0.5)(hit, c);
    if (hd) {
      // Graded tiers: a hot core under the white card, thrown chips, a dust skirt and the burst's light.
      sprite({ texture: TEX.flare, colour: [1, 0.5, 0.22], size: 2, seconds: ticks(12), grow: 1.3, growFrom: 0.5, fadeTail: 0.7 })(hit, c);
      particles({ recipe: FURY_BURST_SPARKS, count: 24 })(hit, c);
      ringOf(particles({ recipe: FURY_DUST, count: 1 }), 10, 1.1)(new Vector3(hit.x, hit.y - cm(20), hit.z), c);
      const burst = hit.clone();
      lighting.skillBody(c.scene, skill, 'burst', out => {
        out.x = burst.x;
        out.y = burst.y;
        out.z = burst.z;
      });
    }
    for (let j = 0; j < 8; j++) {
      const at = new Vector3(hit.x + rand(-0.1, 0.1), hit.y, hit.z + rand(-0.1, 0.1));
      jointSpark(c.scene, at, sparkHeading(rand(-60, 0) * DEG, yaw0 + (330 + rand(90, 120)) * DEG), 1 / 8);
    }
    const waveBody = terrainLevel(hit.x, hit.z) + 1;
    const t2 = fxNow();
    const waveAt = new Vector3(hit.x, hit.y - cm(15), hit.z);
    effects.spawn('model', c.scene, waveAt, {
      model: MODEL.flashing,
      seconds: ticks(15),
      colour: RGBS.white,
      fadeTail: 0,
      scaleAt: t => WAVE_SCALE(t / TICK),
      intensity: lit(waveBody, waveLight),
      follow: out => {
        const a = (fxNow() - t2) / TICK;
        return out.set(waveAt.x - cm(WAVE_DRIFT(a)), waveAt.y - cm(WAVE_SINK(a)), waveAt.z);
      },
    });
    // Its AddTerrainLight(-0.5 x Luminosity, range 5) (MoveHandlers.cpp:2601-2602): light sources only add, so a dark ground card 10 m across.
    effects.spawn('sprite', c.scene, waveAt, {
      texture: TEX.flare,
      flat: true,
      blend: 'subtract',
      cover: 0.5,
      size: 10,
      seconds: ticks(15),
      fadeTail: 0,
      follow: out => out.set(waveAt.x - cm(WAVE_DRIFT((fxNow() - t2) / TICK)), hit.y - cm(22), waveAt.z),
    });

    const crater = new Vector3(hit.x, hit.y - cm(27), hit.z);
    const body = terrainLevel(crater.x, crater.z) + 0.3;
    const centre = [{ at: crater, scale: 1.5, yaw: 0 }];
    quake(c, MODEL.earthQuake3, centre, 35, body, null, 13);
    quake(c, MODEL.earthQuake, centre, 35, body, fadeThirty(35), 10, false, glowTint);
    quake(c, MODEL.earthQuake2, centre, 20, body, rampThenFade(20), 5, true, glowTint);
    craterShake();
    wallStones(c, crater, 11, 15, 10);
    if (hd) effects.spawn('particles', c.scene, crater, { recipe: FURY_EMBERS, rate: 10, seconds: ticks(24) });
    lighting.skillBody(c.scene, skill, 'crater', out => {
      out.x = crater.x;
      out.y = crater.y;
      out.z = crater.z;
    });

    // Five satellites at SubType + 72°·i, 100-249 cm out, on ground that is walkable, dry and there.
    const world = storeRef().world;
    const a0 = rand(0, 100) * DEG;
    const satellites: QuakePlace[] = [];
    for (let i = 0; i < 5; i++) {
      const a = a0 + i * 72 * DEG;
      const r = cm(rand(100, 250));
      const p = new Vector3(crater.x - Math.sin(a) * r, 0, crater.z + Math.cos(a) * r);
      const wall = world?.getTerrainFlag(Math.floor(p.x), Math.floor(p.z)) ?? 0;
      if (wall & (TW_NOMOVE | TW_NOGROUND | TW_WATER)) continue;
      p.y = groundAt(p.x, p.z, feet.y) + cm(3);
      const scale = rand(40, 90) / 100;
      const yaw = (45 + rand(-15, 15)) * DEG;
      satellites.push({ at: p, scale, yaw });
      wallStones(c, p, 10, 35, 15);
      if (hd) after(ticks(4), particles({ recipe: FURY_EMBERS, rate: 4, seconds: ticks(28) }))(p, c);
      lighting.skillBody(c.scene, skill, 'wall', out => {
        out.x = p.x;
        out.y = p.y;
        out.z = p.z;
      });
    }
    quake(c, MODEL.earthQuake4, satellites, 35, body, fadeThirty(35), 10, false, glowTint);
    quake(c, MODEL.earthQuake5, satellites, 40, body, rampThenFade(40), 15, true, glowTint);
  });

  // LT 10: five cracks of four 85-99 cm steps, each turning +-50-79° (alternating, the last step random).
  delay(ticks(10), () => {
    if (entityGone(caster)) return;
    sayAt(c, 'Sound/eRageBlow_3');
    const body = terrainLevel(hit.x, hit.z) + 0.3;
    const pos = Array.from({ length: 5 }, () => new Vector3(hit.x, hit.y, hit.z));
    const turn = [0, 0, 0, 0, 0];
    let count = 0;
    const cracks: QuakePlace[] = [];
    for (let j = 0; j < 4; j++) {
      const step = rand(85, 100);
      if (j >= 3) count = Math.floor(Math.random() * 2);
      for (let i = 0; i < 5; i++) {
        turn[i] += (count % 2 === 0 ? 1 : -1) * rand(50, 80);
        const a = (turn[i] + i * rand(62, 72)) * DEG;
        const p = pos[i];
        p.x += cm(-Math.sin(a) * step);
        p.z += cm(Math.cos(a) * step);
        p.y = groundAt(p.x, p.z, feet.y) + cm(3);
        const at = p.clone();
        cracks.push({ at, scale: 1, yaw: a + 270 * DEG });
        lighting.skillBody(c.scene, skill, 'wall', out => {
          out.x = at.x;
          out.y = at.y;
          out.z = at.z;
        });
      }
      count++;
    }
    quake(c, MODEL.earthQuake7, cracks, 40, body, fadeThirty(40), 10, false, glowTint);
    quake(c, MODEL.earthQuake8, cracks, 40, body, rampThenFade(40), 15, true, glowTint);
    if (hd) {
      // Graded tiers: embers off each crack's last step, and one light over the whole glowing field.
      for (const tip of pos) after(ticks(4), particles({ recipe: FURY_EMBERS, rate: 4, seconds: ticks(26) }))(tip, c);
      const centre = hit.clone();
      lighting.skillBody(c.scene, skill, 'field', out => {
        out.x = centre.x;
        out.y = centre.y;
        out.z = centre.z;
      });
    }
  });
};
const furyStrike = furyStrikeOf(false);

/** RenderCharacter skips `Weapon[0]` while the FURY clip is at key 4 or less (ZzzCharacter.cpp:10077-10080). */
const furyEmptyHand: Step = (_at, c) => {
  const m = c.caster.modelObject;
  if (!wieldedWeapon(c.caster)) return;
  effects.spawn('weaponHide', c.scene, Vector3.Zero(), {
    entity: c.caster,
    seconds: 2,
    until: () => !m || m.CurrentAction !== PlayerAction.PLAYER_ATTACK_SKILL_FURY_STRIKE || m.actionFrame() > 4,
  });
};

/** `m_vPosSword`: `Weapon[0]`'s link bone, 300 cm along the facing (ZzzCharacter.cpp:2652-2660). */
function swordPoint(caster: Entity, forward: number, out: Vector3): Vector3 {
  bonePos(caster, WEAPON_LINK_BONE, out, CAST_HEIGHT);
  const f = forwardOf(entityYaw(caster));
  out.x += f.x * forward;
  out.z += f.z * forward;
  return out;
}

/** One MODEL_SPEARSKILL sub2 gather streak: where it starts, the tick it was born and its GetMagicScrew seed. */
interface GatherStreak {
  from: Vector3;
  born: number;
  screw: number;
}
/** MODEL_SPEARSKILL sub2's life and tails (ZzzEffectJoint.cpp:1575-1581). */
const GATHER_LIFE = 20;
const GATHER_TAILS = 5;

/**
 * Death Stab's gather streaks as one batch (ZzzEffectJoint.cpp:4283-4306): NSkill, Light (1, 0.3, 0.3), width
 * `LifeTime x 3` cm. A head runs from its start (+ a 1 cm GetMagicScrew wobble) onto the gathering point of its
 * tick over LT 20..10 and rests there; its tails are where it was the ticks before.
 */
function gatherStreaks(c: SkillContext, tickOf: () => number, t0: number, streaks: GatherStreak[], gathers: Vector3[]): void {
  const screw = new Vector3();
  const head = (s: GatherStreak, a: number, out: Vector3): Vector3 => {
    const g = gathers[Math.min(s.born + a, gathers.length - 1)];
    magicScrew(s.screw, 1.4, (t0 + (s.born + a) * TICK) * 1000, screw).scaleInPlace(cm(1)).addInPlace(s.from);
    return Vector3.LerpToRef(screw, g, Math.min(1, a / 10), out);
  };
  effects.spawn('joint', c.scene, Vector3.Zero(), {
    paths: {
      count: 3 * 7,
      fill: (k, j, out) => {
        const s = streaks[k];
        if (!s) return 0;
        const age = tickOf() - s.born;
        if (age < 0 || age >= GATHER_LIFE) return 0;
        head(s, Math.max(0, age - j), out);
        return (GATHER_LIFE - age) / GATHER_LIFE;
      },
    },
    maxTails: GATHER_TAILS - 1,
    seconds: ticks(8 + GATHER_LIFE),
    width: cm(GATHER_LIFE * 3),
    fadeTail: 0,
    colour: [1, 0.3, 0.3],
    texture: TEX.flareForce,
    until: () => entityGone(c.caster),
  });
}

/** One BITMAP_FLARE sub12 of the drill: its MODEL_SPEAR emitter, the facing, the tick it was born and its `Direction[0]`. */
interface DrillFlare {
  emitter: Vector3;
  yaw: number;
  born: number;
  phase: number;
}
/** BITMAP_FLARE sub12's life and tails (ZzzEffectJoint.cpp:1886-1888). */
const DRILL_LIFE = 70;
const DRILL_TAILS = 50;
/**
 * MoveJoint re-runs itself until LifeTime hits a multiple of 12 (ZzzEffectJoint.cpp:6959-6968), each sub-step
 * moving and leaving a tail: 10 sub-steps on the birth tick, 12 on each tick after, dead on its seventh tick.
 */
const drillSubSteps = (age: number): number => 10 + 12 * age;
const DRILL_TICKS = 6;
/** A MODEL_SPEAR emitter's life (EffectRegistry.cpp:57): one flare a tick from each of the two. */
const DRILL_EMITTER_TICKS = 10;

/**
 * Death Stab's blue drill as one batch (EffectBehaviors.cpp:87-95; ZzzEffectJoint.cpp:1883-1897, :5570-5604):
 * Flare.jpg, Light (0.1, 0.1, 1), width 100 cm. A flare's centre walks 4 cm a sub-step along the facing; its
 * head circles 26 cm out in the side/up plane at 0.1 rad a sub-step, sinking `(90 - LifeTime) x 0.3` cm.
 */
function drillFlares(c: SkillContext, tickOf: () => number, flares: DrillFlare[], count: number, seconds: number): void {
  const head = (d: DrillFlare, a: number, out: Vector3): Vector3 => {
    const lifeTime = DRILL_LIFE - a;
    const turn = (d.phase + lifeTime) * 0.1;
    const side = -Math.cos(turn) * 26;
    const up = Math.sin(turn) * 26 - (90 - lifeTime) * 0.3;
    const fx = Math.sin(d.yaw);
    const fz = -Math.cos(d.yaw);
    const sx = Math.cos(d.yaw);
    const sz = Math.sin(d.yaw);
    const walk = cm(4 * (a + 1));
    return out.set(d.emitter.x + fx * walk + sx * cm(side), d.emitter.y + cm(up), d.emitter.z + fz * walk + sz * cm(side));
  };
  effects.spawn('joint', c.scene, Vector3.Zero(), {
    paths: {
      count,
      fill: (k, j, out) => {
        const d = flares[k];
        if (!d) return 0;
        const age = tickOf() - d.born;
        if (age < 0 || age >= DRILL_TICKS) return 0;
        head(d, Math.max(0, drillSubSteps(age) - 1 - j), out);
        return 1;
      },
    },
    maxTails: DRILL_TAILS - 1,
    seconds,
    width: 1,
    fadeTail: 0,
    colour: [0.1, 0.1, 1],
    texture: TEX.flareBig,
  });
}

/** A point that follows bone `bone`, knocked up to `range` tiles off it per axis, re-rolled once a tick (`GetNearRandomPos`). */
function jitteredBone(e: Entity, bone: number, range: number): PointSource {
  const off = new Vector3();
  let tick = -1;
  return out => {
    const k = Math.floor(fxNow() / TICK);
    if (k !== tick) {
      tick = k;
      off.set(rand(-range, range), rand(-range, range), rand(-range, range));
    }
    return bonePos(e, bone, out).addInPlace(off);
  };
}

/**
 * The Death Stab victim (ZzzCharacter.cpp:4094-4119): while `m_byHurtByDeathstab` counts down from 35, on
 * half the ticks every bone with a parent (dummies skipped) gets a JOINT_THUNDER sub7 to that parent, both
 * ends +-20 cm, width 20, Light (0.5, 0.5, 1), LT 1 (ZzzEffectJoint.cpp:1164-1173): a short humming crackle,
 * three jittered segments here. Not in Battle Castle.
 */
function electrifiedSkeleton(c: SkillContext, target: Entity, seconds: number): void {
  if (storeRef().world?.mapIndex === ENUM_WORLD.WD_30BATTLECASTLE) return;
  const bones = target.modelObject?.gltf?.skeleton?.bones;
  if (!bones) return;
  const pairs: { from: PointSource; to: PointSource }[] = [];
  for (let i = 1; i < bones.length; i++) {
    if (/dummy/i.test(bones[i].name)) continue;
    const parent = bones[i].getParent();
    const pi = parent ? bones.indexOf(parent) : -1;
    if (pi >= 1) pairs.push({ from: jitteredBone(target, i - 1, cm(20)), to: jitteredBone(target, pi - 1, cm(20)) });
  }
  if (pairs.length) {
    effects.spawn('joint', c.scene, entityPos(target, 0, new Vector3()), {
      pairs,
      segments: 3,
      jitter: 0.08,
      width: cm(20),
      colour: [0.5, 0.5, 1],
      texture: TEX.jointThunder,
      textureScroll: 1,
      seconds,
      fadeTail: 0.05,
      reroll: TICK,
      blink: 0.5,
      until: () => entityGone(target),
    });
  }
}

/** Graded tiers: blue motes the drill throws off as it spins out, and the victim's crackle sparks. */
const DRILL_MOTES: ParticleRecipe = {
  texture: TEX.flareBlue,
  colour: [0.55, 0.65, 1],
  colourEnd: [0.15, 0.2, 0.8],
  size: 0.12,
  sizeJitter: 0.4,
  life: 0.45,
  lifeJitter: 0.4,
  box: [0.1, 0.1, 0.1],
  dir1: [-0.5, -0.4, -0.5],
  dir2: [0.5, 0.5, 0.5],
  aimed: true,
  power: 5,
  powerJitter: 0.6,
  gravity: -1,
  capacity: 256,
};
const STAB_SPARKS: ParticleRecipe = { ...DRILL_MOTES, aimed: false, dir1: [-1, -0.2, -1], dir2: [1, 1.2, 1], power: 2.5, gravity: -5, life: 0.5 };
/** Graded tiers: red chips drawn in to the gathering point, a hotter red than the streaks' so the curve keeps it red. */
const GATHER_MOTES: ParticleRecipe = {
  texture: TEX.spark2,
  colour: [1, 0.32, 0.18],
  colourEnd: [0.6, 0.05, 0.02],
  size: 0.07,
  sizeJitter: 0.4,
  life: 0.3,
  lifeJitter: 0.3,
  box: [0.35, 0.35, 0.35],
  dir1: [-1, -1, -1],
  dir2: [1, 1, 1],
  power: 0.6,
  capacity: 128,
};

/**
 * Death Stab's AttackStage (ZzzCharacter.cpp:2618-2701), `t` = AttackTime (1 at the packet, +1 a tick):
 * t2-8 three red streaks a tick from a +-300 cm cube 1400 cm behind the knight onto the gathering point;
 * t8 SOUND_SKILL_SWORD2; t6-12 on half the ticks two MODEL_SPEAR emitters in front of the sword, each
 * leaving a blue drill flare a tick for 10 ticks; t10 the victim's electrified skeleton for its 35-tick
 * countdown, re-armed to t12.
 */
const deathStabOf = (hd: boolean): Step => (at, c) => {
  const caster = c.caster;
  const target = c.target;
  const t0 = fxNow();
  const tickOf = (): number => Math.floor((fxNow() - t0) / TICK + 1e-3);
  const skill = c.base;

  const gathers = [swordPoint(caster, 3, new Vector3())];
  const streaks: GatherStreak[] = [];
  gatherStreaks(c, tickOf, t0, streaks, gathers);
  if (hd) {
    // Graded tiers: the gathering point swells red as the streaks arrive, with chips drawn in and its light.
    const gather: PointSource = out => out.copyFrom(gathers[Math.min(tickOf(), gathers.length - 1)]);
    delay(ticks(1), () => {
      if (entityGone(caster)) return;
      const p = gather(new Vector3());
      effects.spawn('sprite', c.scene, p, { texture: TEX.flare, colour: [1, 0.2, 0.08], size: 1.4, seconds: ticks(12), sizeAt: q => 0.35 + 0.65 * Math.min(1, q * 1.6), fadeTail: 0.35, follow: gather });
      effects.spawn('particles', c.scene, p, { recipe: GATHER_MOTES, rate: 40, seconds: ticks(8), follow: gather });
      lighting.skillBody(c.scene, skill, 'gather', out => {
        const g = gathers[Math.min(tickOf(), gathers.length - 1)];
        out.x = g.x;
        out.y = g.y;
        out.z = g.z;
      });
    });
  }

  // The `rand_fps_check(2)` rolls of t6-12, drawn up front so the drill batch is sized to its flares.
  const rolls = Array.from({ length: 7 }, () => Math.random() < 0.5);
  const flares: DrillFlare[] = [];
  const lastRoll = rolls.lastIndexOf(true);
  if (lastRoll >= 0) drillFlares(c, tickOf, flares, rolls.filter(Boolean).length * 2 * DRILL_EMITTER_TICKS, ticks(5 + lastRoll + DRILL_EMITTER_TICKS + DRILL_TICKS + 1));

  for (let t = 2; t <= 12; t++) {
    delay(ticks(t - 1), () => {
      if (entityGone(caster)) return;
      const n = t - 1;
      const yaw = entityYaw(caster);
      const f = forwardOf(yaw);
      if (t <= 8) {
        gathers[n] = swordPoint(caster, 3, new Vector3());
        const base = entityPos(caster, cm(120), new Vector3());
        for (let j = 0; j < 3; j++) {
          const from = new Vector3(base.x + rand(-3, 3) - f.x * 14, base.y + rand(-3, 3), base.z + rand(-3, 3) - f.z * 14);
          streaks.push({ from, born: n, screw: Math.floor(Math.random() * 4096) * 17721 });
        }
      }
      if (t === 8) sayAt(c, 'Sound/sKnightSkill2');
      if (t >= 6 && rolls[t - 6]) {
        const emitter = swordPoint(caster, cm(100 + (t - 8) * 10), new Vector3());
        for (let k = 0; k < DRILL_EMITTER_TICKS; k++) {
          for (let e = 0; e < 2; e++) flares.push({ emitter, yaw, born: n + k, phase: Math.floor(Math.random() * 360) });
        }
        if (hd) {
          // Graded tiers: motes flung forward off the spin, and one light down the drill's 2.8 m from its first roll.
          effects.spawn('particles', c.scene, emitter, { recipe: DRILL_MOTES, count: 10, heading: new Vector3(f.x, 0, f.z) });
          if (t - 6 === rolls.indexOf(true)) {
            const mid = new Vector3(emitter.x + f.x * 1.4, emitter.y, emitter.z + f.z * 1.4);
            lighting.skillBody(c.scene, skill, 'drill', out => {
              out.x = mid.x;
              out.y = mid.y;
              out.z = mid.z;
            });
          }
        }
      }
      if (t === 10 && target && !entityGone(target)) {
        electrifiedSkeleton(c, target, ticks(37));
        if (hd) {
          // Graded tiers: the stab lands as a blue flash and sparks on the chest, and the crackle lights the body.
          const chest = entityPos(target, IMPACT_HEIGHT, new Vector3());
          sprite({ texture: TEX.flareBlue, colour: [0.5, 0.6, 1], size: 1.1, seconds: ticks(8), grow: 1.4, growFrom: 0.4, fadeTail: 0.6 })(chest, c);
          particles({ recipe: STAB_SPARKS, count: 16 })(chest, c);
          lighting.skillBody(c.scene, skill, 'victim', out => {
            entityPos(target, IMPACT_HEIGHT, chest);
            out.x = chest.x;
            out.y = chest.y - IMPACT_HEIGHT;
            out.z = chest.z;
          });
        }
      }
    });
  }
};
const deathStab = deathStabOf(false);
// ---- dk3 steps

/** `c->AttackTime` counts from 1 at the cast and fires the effect switch at g_iLimitAttackTime 15 (ZzzCharacter.cpp:2615, :4132-4145). */
const ATTACK_TIME_TICKS = 14;

/**
 * `step` when the caster's clip (one of `actions`) passes `key` - an AttackStage shortcut to the AttackTime
 * cap (ZzzCharacter.cpp:2910-2915) - or once `cap` ticks have gone, whichever is first.
 */
const atClipKey = (key: number, actions: readonly number[], step: Step, cap = ATTACK_TIME_TICKS): Step => (at, c) => {
  const p = at.clone();
  const t0 = fxNow();
  // Polled against the clock, not by counting polls: each delay lands on a frame and would drift late.
  const poll = (): void => {
    if (entityGone(c.caster)) return;
    const m = c.caster.modelObject;
    if ((m && actions.includes(m.CurrentAction) && m.actionFrame() >= key) || fxNow() - t0 >= ticks(cap) - 1e-4) step(p, c);
    else delay(Math.min(TICK, ticks(cap) - (fxNow() - t0)), poll);
  };
  poll();
};

/** The two Fire Breath clips (SkillCast.cpp:314-319). */
const RIDER_ACTIONS: readonly number[] = [PlayerAction.PLAYER_SKILL_RIDER, PlayerAction.PLAYER_SKILL_RIDER_FLY];
/** BITMAP_FIRE+2 (Fire03, 256x64): four 64 px cells, `Frame = (23 - LifeTime) / 6` (ZzzEffectParticle.cpp:4617). */
const FIRE3_CELLS: SheetCells = { w: 64, h: 64, count: 4 };
/** BITMAP_EXPLOTION+1 (DinoE, 256x64): four 64 px cells over its 12 ticks (ZzzEffectParticle.cpp:4278-4280). */
const DINO_CELLS: SheetCells = { w: 64, h: 64, count: 4 };
/** A breath puff's `Scale *= 0.95` a tick over its 24 (ZzzEffectParticle.cpp:4615): the size at 30 % of its life and at its end. */
const PUFF_SIZE_HELD = Math.pow(0.95, 24 * 0.3);
const PUFF_SIZE_END = Math.pow(0.95, 24);
/**
 * JOINT_SPARK sub1's width is its Scale 2 - two centimetres (ZzzEffectJoint.cpp:960-966), under a pixel at
 * this camera; ours is five wide so the sparks read at all.
 */
const BREATH_SPARK_WIDTH = cm(5);
/** JOINT_SPARK sub1's `Light /= 1.4` a tick and `Velocity += 0.3` a tick (ZzzEffectJoint.cpp:4201-4208). */
const SPARK_DECAY = 1 / 1.4;
const SPARK_ACCEL = perTick(0.3) * 25;
/**
 * CreateBomb2's 20 BITMAP_SPARK sub2 chips (ZzzEffect.cpp:6349-6360, ZzzEffectParticle.cpp:2016-2031,
 * :6558-6597): Spark02 (4 px) at Scale 0.8-1.4, thrown 6-12 cm a tick outward and 6-21 up, falling 2 cm a
 * tick more each tick, LT 24-39, bright for LifeTime/16.
 */
const BOMB2_SPARKS: ParticleRecipe = {
  texture: TEX.spark2,
  colour: RGBS.white,
  size: 0.044,
  sizeJitter: 0.27,
  life: ticks(39),
  lifeJitter: 0.38,
  box: [0.05, 0.05, 0.05],
  dir1: [-3, 1.5, -3],
  dir2: [3, 5.25, 3],
  power: 1,
  powerJitter: 0,
  gravity: -12.5,
  spin: 3,
  capacity: 128,
};

/** CreateBomb2 (ZzzEffect.cpp:6349-6371): the chips and one DinoE card at scale 4 (2.56 m), with SOUND_EXPLOTION01. */
const bomb2: Step = (at, c) => {
  effects.spawn('sprite', c.scene, at, { texture: TEX.dinoE, colour: RGBS.white, size: cm(256), seconds: ticks(12), cells: DINO_CELLS, fadeTail: 0.1 });
  effects.spawn('particles', c.scene, at, { recipe: BOMB2_SPARKS, count: 20 });
  playCombat('Sound/eExplosion', at);
};

/**
 * Fire Breath at the key (ZzzCharacter.cpp:4405-4409): SOUND_SKILL_SWORD3 and BITMAP_SHOTGUN at the feet.
 * The emitter is unseen: it starts 20 cm ahead and 50 up and runs 30 cm a tick along the facing for its 10
 * ticks, dropping two BITMAP_FIRE+2 sub10 puffs 20 cm to either side each tick at Scale `(15 - LT) / 20 *
 * (2..4)`, and CreateBomb2 30 cm over its last spot (ZzzEffect.cpp:3002-3035, MoveHandlers.cpp:5077-5110).
 * At its birth 2x20 JOINT_SPARK sub1 leave from (-20,-20,60) and (30,-20,60), each pitched 5-24 deg off
 * the facing and rolled a growing i*18 deg, so the two sprays are cones round the facing.
 */
const fireBreath: Step = (_at, c) => {
  const f = forwardOf(entityYaw(c.caster));
  const feet = entityPos(c.caster, 0, new Vector3());
  // (f.z, -f.x) is the caster's right: the side its right-hand bone 33 is on (checked in-page, dk3.md).
  const place = (ahead: number, right: number, up: number, out = new Vector3()): Vector3 =>
    out.set(feet.x + f.x * ahead + f.z * right, feet.y + up, feet.z + f.z * ahead - f.x * right);
  playCombat('Sound/sKnightSkill3', feet);

  // All forty in one ribbon mesh (effects/rays.ts): they share their birth tick and their Light.
  const sparks: Ray[] = [];
  for (const right of [cm(20), cm(-30)]) {
    const from = place(cm(20), right, cm(60)).subtractInPlace(feet);
    const offset = [from.x, from.y, from.z] as const;
    let roll = 0;
    for (let i = 0; i < 20; i++) {
      roll += (i * 18 * Math.PI) / 180;
      const pitch = ((5 + Math.floor(Math.random() * 20)) * Math.PI) / 180;
      const side = Math.sin(pitch) * Math.sin(roll);
      sparks.push({
        offset,
        dir: [f.x * Math.cos(pitch) - f.z * side, -Math.sin(pitch) * Math.cos(roll), f.z * Math.cos(pitch) + f.x * side],
        speed: perTick(16 + Math.floor(Math.random() * 20)),
        accel: SPARK_ACCEL,
        width: BREATH_SPARK_WIDTH,
        life: ticks(4 + Math.floor(Math.random() * 4)),
      });
    }
  }
  effects.spawn('rays', c.scene, feet, { rays: sparks, texture: TEX.spark, colour: RGBS.white, seconds: ticks(7), tail: ticks(2), decay: SPARK_DECAY });

  const t0 = fxNow();
  lighting.skillFollow(c.scene, 49, out => {
    place(cm(20) + cm(30) * Math.min(9, (fxNow() - t0) / TICK), 0, cm(50), tmpEmitter);
    out.x = tmpEmitter.x;
    out.y = tmpEmitter.y;
    out.z = tmpEmitter.z;
  });
  for (let k = 0; k < 10; k++) {
    const tick = (): void => {
      const size = cm(64) * ((5 + k) / 20) * (2 + Math.floor(Math.random() * 3));
      for (const right of [cm(20), cm(-20)]) {
        const speed = perTick(3.2 + Math.random() * 1.5);
        effects.spawn('sprite', c.scene, place(cm(20) + cm(30) * k, right, cm(50)), {
          texture: TEX.fire3,
          colour: RGBS.white,
          cells: FIRE3_CELLS,
          size: size * PUFF_SIZE_HELD,
          growFrom: 1 / PUFF_SIZE_HELD,
          grow: PUFF_SIZE_END / PUFF_SIZE_HELD,
          seconds: ticks(24),
          // `Gravity += 0.004; z += Gravity * 10`: about 12 cm up over the life.
          move: [f.x * speed, cm(12) / ticks(24), f.z * speed],
          fadeTail: 1,
        });
      }
      if (k === 9) bomb2(place(cm(20) + cm(30) * k, 0, cm(80)), c);
    };
    if (k === 0) tick();
    else delay(ticks(k), tick);
  }
};
const tmpEmitter = new Vector3();

/** BITMAP_WATERFALL_5 sub8 (ZzzEffectParticle.cpp:3476-3481, :8437-8446): 1.2-1.9 m, rising 1-3 cm a tick less 0.6 a tick, +0.05 Scale and Light /1.1 a tick. */
const DESTRUCTION_MIST: ParticleRecipe = {
  texture: TEX.waterFall5,
  colour: [0.5, 0.5, 1],
  colourEnd: [0.11, 0.11, 0.22],
  size: 1.54,
  sizeJitter: 0.23,
  life: ticks(30),
  lifeJitter: 0,
  box: [1.5, 0.75, 1.5],
  dir1: [0, 0.25, 0],
  dir2: [0, 0.75, 0],
  power: 1,
  powerJitter: 0,
  gravity: -3.75,
  endScale: 1.6,
  capacity: 256,
};
/** BITMAP_WATERFALL_3 sub8 (:3663-3668, :8597-8604): 32-61 cm, rising 5-9 cm a tick less 0.6 a tick, the same growth and fade. */
const DESTRUCTION_SPLASH: ParticleRecipe = {
  ...DESTRUCTION_MIST,
  texture: TEX.waterFall3,
  size: 0.47,
  sizeJitter: 0.3,
  dir1: [0, 1.25, 0],
  dir2: [0, 2.25, 0],
  endScale: 3.1,
};
/** BITMAP_SMOKE sub55 (:1540-1547, :5736-5745): about 1 m, rising faster by 0.1 cm a tick, +0.05 Scale and Light /1.08 a tick. */
const DESTRUCTION_SMOKE: ParticleRecipe = {
  texture: TEX.smoke,
  colour: RGBS.white,
  colourEnd: [0.31, 0.31, 0.31],
  size: 1.05,
  sizeJitter: 0.1,
  life: ticks(30),
  lifeJitter: 0,
  box: [1.5, 0.75, 1.5],
  dir1: [0, 0, 0],
  dir2: [0, 0, 0],
  power: 0,
  powerJitter: 0,
  gravity: 0.625,
  endScale: 1.9,
  capacity: 256,
};
/**
 * Spots a tick at the target (MoveHandlers.cpp:7589-7604 throws 15 into a 3 m cube round an absolute z of
 * 150, the ground here): only the upper half of the cube is above ground, so half the spots, in that half.
 */
const DESTRUCTION_SPOTS = 4;
/** The controllers' `Light /= 1.05` a tick (ZzzEffect.cpp:9214-9240). */
const DESTRUCTION_LIGHT_DECAY = 1 / 1.05;

/**
 * Strike of Destruction (ZzzCharacter.cpp:4169-4179): MODEL_BLOW_OF_DESTRUCTION is no mesh but two
 * controllers, sub0 100 cm ahead and 20 right of the caster (A) and sub1 on the target tile (B), LT 40
 * (ZzzEffect.cpp:4771-4792). Nothing shows until LT 24: then the Swordeff_mono flash 65 cm over A and the
 * 3.2 m BITMAP_LIGHT a metre over B, FLARE_BLUE ground marks 4 and 6 tiles wide tinted a Light that falls
 * from 1.2 by /1.05 a tick (ZzzEffect.cpp:9214-9240, :10058-10073), the camera shaking to LT 15 and the
 * spray at B. At LT 23 the splashes and cracks (MoveHandlers.cpp:7530-7625). The original's stones there are
 * created at Scale 0 (sub13 multiplies by CreateEffect's Scale, 0 here: ZzzEffect.cpp:2700-2710) and never show.
 */
const blowOfDestruction: Step = (at, c) => {
  const yaw = entityYaw(c.caster);
  const f = forwardOf(yaw);
  const feet = entityPos(c.caster, 0, new Vector3());
  // (-20, -100) in the caster's frame: a metre ahead, 20 cm to its right, (f.z, -f.x).
  const a = new Vector3(feet.x + f.x + f.z * cm(20), feet.y, feet.z + f.z - f.x * cm(20));
  const b = at.clone();
  const tint: RGB = [0.3, 0.3, 1];
  const turn = (): number => Math.random() * Math.PI * 2;
  // The crack streaks on mesh 1 scroll `-(WorldTime % 2000) * 0.0001` in V (ZzzObject.cpp:606-617).
  const streaks = { mesh: 1, at: (now: number): number => -((now * 1000) % 2000) * 0.0001 };
  // The crack meshes are authored flat in MU's XY, so the default (upright) basis is what lays them down.

  after(ticks(16), (_p, cc) => {
    effects.spawn('sprite', cc.scene, a, { texture: TEX.swordEffMono, colour: [0.5, 0.5, 1], size: cm(64) * 3.05, height: cm(65), seconds: ticks(24), fadeTail: 0.1 });
    // L = 1.2 falling /1.05 a tick to 0.37 at LT 0, then cut.
    const light = { seconds: ticks(24), fadeTail: 0.04, decay: DESTRUCTION_LIGHT_DECAY };
    effects.spawn('ring', cc.scene, a, { texture: TEX.flareBlue, colour: [1.2, 1.2, 1.2], scale: 4, fadeColour: true, ...light });
    effects.spawn('sprite', cc.scene, b, { texture: TEX.flare, colour: [0.6, 0.6, 1.2], size: cm(64) * 5, height: 1, ...light });
    effects.spawn('ring', cc.scene, b, { texture: TEX.flareBlue, colour: [1.2, 1.2, 1.2], scale: 6, fadeColour: true, ...light });
    effects.spawn('quake', cc.scene, b, { seconds: ticks(10), min: -0.4, max: 0.3 });
    const spot = new Vector3(b.x, b.y + 0.75, b.z);
    for (let k = 0; k < 10; k++) {
      delay(ticks(k), () => {
        effects.spawn('particles', cc.scene, spot, { recipe: DESTRUCTION_MIST, count: DESTRUCTION_SPOTS });
        effects.spawn('particles', cc.scene, spot, { recipe: DESTRUCTION_SPLASH, count: DESTRUCTION_SPOTS });
        effects.spawn('particles', cc.scene, spot, { recipe: DESTRUCTION_SMOKE, count: DESTRUCTION_SPOTS });
      });
    }
  })(at, c);

  after(ticks(17), (_p, cc) => {
    const splash = (p: Vector3, scale: number): void => {
      effects.spawn('model', cc.scene, p, { model: MODEL.nightwater, scale, colour: tint, yaw: turn(), seconds: ticks(25), fadeTail: 1 });
    };
    splash(a, 0.9);
    splash(a, 0.9);
    effects.spawn('model', cc.scene, a, { model: MODEL.knightPlanCrack, scale: 1.2 + Math.floor(Math.random() * 10) * 0.05, colour: tint, yaw: turn(), height: cm(10), seconds: ticks(25), fadeTail: 1, scrollV: streaks });
    // KNIGHT_PLANCRACK_B every 55 cm from A, one per metre to B plus one: about half the way. Each is turned
    // +90 deg at its init and alternately 10-29 deg either side of the caster's facing.
    const dir = toward(a, b);
    const n = Math.floor(Math.hypot(b.x - a.x, b.z - a.z)) + 1;
    for (let i = 0; i < n; i++) {
      const side = ((10 + Math.floor(Math.random() * 20)) * Math.PI) / 180;
      const p = new Vector3(a.x + dir.x * cm(55) * i, a.y, a.z + dir.z * cm(55) * i);
      effects.spawn('model', cc.scene, p, { model: MODEL.knightPlanCrack2, scale: 1, colour: tint, yaw: yaw + Math.PI / 2 + (i % 2 === 0 ? side : -side), height: cm(15), seconds: ticks(25), fadeTail: 1, scrollV: streaks });
    }
    splash(b, 2);
    splash(b, 1);
    // RAKLION_BOSS_CRACKEFFECT: Scale 0.2 + 1, 30 cm up, alpha -0.03 a tick, so gone after 33 of its 40 ticks.
    effects.spawn('model', cc.scene, b, { model: MODEL.knightPlanCrackGrand, scale: 1.2, colour: tint, yaw: turn(), height: cm(30), seconds: ticks(33), fadeTail: 1 });
  })(at, c);
};

/**
 * The Cold debuff's one look on insert (WSclient.cpp:15631-15634): MODEL_ICE sub0 at the feet, Scale 0.8,
 * BlendMesh 0, LT 50, smoking and fading once its clip passes key 5 (ZzzEffect.cpp:2187-2195, :7637-7661).
 * The body tint, the bright pass and the slowed walk that go with it are common/debuffBody.ts.
 */
export function coldIce(scene: Scene, entity: Entity): void {
  const feet = entityPos(entity, 0, new Vector3());
  effects.spawn('model', scene, feet, { model: MODEL.ice, seconds: ticks(50), scale: 0.8, blendMesh: 0, colour: RGBS.white, loop: false, fadeTail: 0.4 });
  // A BITMAP_SMOKE every other tick 32-160 cm up while it fades, its last 20 ticks.
  delay(ticks(30), () => effects.spawn('particles', scene, feet, { recipe: SMOKE, rate: 12.5, seconds: ticks(20), height: 0.96 }));
}

/** MODEL_COMBO's BlendMeshLight /= 1.4 a tick (MoveHandlers.cpp:5260). */
const COMBO_DECAY = 1 / 1.4;
/** The original's 60 BITMAP_LIGHT sub0 rays (WSclient.cpp:4829-4832). */
const COMBO_RAYS = 60;

/**
 * The combo burst at the caster (WSclient.cpp:4829-4832): MODEL_COMBO 50 cm up, unturned, every mesh bright
 * (BlendMesh -2), LT 20, its Scale 0.9 growing by 0.1, 0.2, 0.3... a tick while LT > 4 - 14.5 by tick 16, which
 * `growEase` 2 over the life follows - and its light /1.4 a tick (ZzzEffect.cpp:3159-3175, MoveHandlers.cpp:5251-5263).
 * With it 60 BITMAP_LIGHT sub0 joints (30 here): width 70-109 cm, Light (0.1,0.5,1), a random yaw and `Angle[0] = 30 -
 * rand() % 40` (positive dives), each stepping 10 times a tick 10-19 cm along it for the first 4 ticks and
 * keeping its last 30 steps, then holding until LT 0 (ZzzEffectJoint.cpp:2421-2434, :6453-6468).
 */
const comboBurst: Step = (at, c) => {
  // 0.9 + 0.05 n (n + 1) by tick n, stopping at tick 16 (LT 4): 14.5, 16.1 times the start.
  effects.spawn('model', c.scene, at, { model: MODEL.combo, seconds: ticks(20), scale: 0.9, grow: 16.1, growEase: 2, growUntil: 0.8, decay: COMBO_DECAY, fadeTail: 0.05, colour: RGBS.white });
  // One ribbon mesh for all sixty (effects/rays.ts): each head runs 10 steps a tick for 4 ticks and the last
  // 30 steps (3 ticks) are what is drawn, from 10 to 40 steps out once it stops.
  const rays: Ray[] = [];
  for (let i = 0; i < COMBO_RAYS; i++) {
    const heading = forwardOf(Math.random() * Math.PI * 2);
    const pitch = ((30 - Math.floor(Math.random() * 40)) * Math.PI) / 180;
    rays.push({
      dir: [heading.x * Math.cos(pitch), -Math.sin(pitch), heading.z * Math.cos(pitch)],
      speed: perTick(10 * (10 + Math.floor(Math.random() * 10))),
      width: cm(70 + Math.floor(Math.random() * 40)),
    });
  }
  effects.spawn('rays', c.scene, at, { rays, texture: TEX.flare, colour: [0.1, 0.5, 1], seconds: ticks(20), moveFor: ticks(4), tail: ticks(3), fadeTail: 0.05 });
};

/** Fire Breath's lavender glitter shed along the emitter's path, drifting up as it fades. */
const BREATH_GLITTER: ParticleRecipe = {
  texture: TEX.flare,
  colour: [0.75, 0.75, 1.1],
  colourEnd: [0.12, 0.12, 0.3],
  size: 0.09,
  sizeJitter: 0.4,
  life: 0.6,
  lifeJitter: 0.3,
  box: [0.22, 0.15, 0.22],
  dir1: [-1, -0.2, -1],
  dir2: [1, 1, 1],
  power: 0.5,
  powerJitter: 0.5,
  gravity: 0.5,
  capacity: 128,
};
/** Hot chips out of the closing burst, DinoE's warm rim cooling to its violet. */
const BREATH_BOMB_CHIPS: ParticleRecipe = {
  texture: TEX.spark,
  colour: [1, 0.8, 0.6],
  colourEnd: [0.3, 0.2, 0.5],
  size: 0.12,
  sizeJitter: 0.3,
  life: 0.5,
  lifeJitter: 0.3,
  dir1: [-1, 0.2, -1],
  dir2: [1, 1.2, 1],
  power: 3,
  powerJitter: 0.4,
  gravity: -6,
  spin: 5,
  capacity: 64,
};

/**
 * Fire Breath, graded: the same emitter, puffs, forty sparks and CreateBomb2, with a soft lavender body
 * riding the emitter so the stream reads as one breath, glitter shed along it, and at the burst a flash,
 * hot chips, a smoke puff and a shock on the ground under it. Its lights are the row's `follow` and `bomb`.
 */
const fireBreathPlus: Step = (at, c) => {
  fireBreath(at, c);
  const f = forwardOf(entityYaw(c.caster));
  const feet = entityPos(c.caster, 0, new Vector3());
  const t0 = fxNow();
  // The emitter's head (fireBreath's `place(20 + 30 k, 0, 50)`), held at its last spot.
  const head: PointSource = out => {
    const d = cm(20) + cm(30) * Math.min(9, (fxNow() - t0) / TICK);
    return out.set(feet.x + f.x * d, feet.y + cm(50), feet.z + f.z * d);
  };
  effects.spawn('sprite', c.scene, feet, { texture: TEX.flare, colour: [0.24, 0.24, 0.45], size: 0.8, grow: 1.8, seconds: ticks(13), fadeTail: 0.45, follow: head });
  effects.spawn('particles', c.scene, feet, { recipe: BREATH_GLITTER, rate: 75, seconds: ticks(10), follow: head });
  delay(ticks(9), () => {
    const p = head(new Vector3());
    p.y = feet.y + cm(80);
    lighting.skillSpot(c.scene, 49, 'bomb', lightAt(p));
    effects.spawn('sprite', c.scene, p, { texture: TEX.flare, colour: [0.45, 0.36, 0.6], size: 1.4, seconds: ticks(6), fadeTail: 0.8 });
    effects.spawn('particles', c.scene, p, { recipe: BREATH_BOMB_CHIPS, count: 14 });
    effects.spawn('particles', c.scene, p, { recipe: SMOKE, count: 3 });
    effects.spawn('ring', c.scene, p, { texture: TEX.shockwave, colour: [0.32, 0.28, 0.5], scale: 1.2, grow: 2.4, seconds: ticks(10), fadeColour: true });
  });
};

/** Strike of Destruction's ice chips out of the strike, bright and falling back. */
const DESTRUCTION_CHIPS: ParticleRecipe = {
  texture: TEX.spark2,
  colour: [0.75, 0.85, 1.2],
  colourEnd: [0.15, 0.25, 0.6],
  size: 0.11,
  sizeJitter: 0.35,
  life: 0.75,
  lifeJitter: 0.3,
  box: [0.5, 0.05, 0.5],
  dir1: [-1, 1, -1],
  dir2: [1, 2.2, 1],
  power: 3.2,
  powerJitter: 0.4,
  gravity: -9,
  spin: 6,
  capacity: 128,
};
/** Cold breathing off the cracks as they fade. */
const DESTRUCTION_FROST: ParticleRecipe = {
  texture: TEX.flare,
  colour: [0.3, 0.4, 0.9],
  colourEnd: [0.04, 0.06, 0.18],
  size: 0.16,
  sizeJitter: 0.4,
  life: 1,
  lifeJitter: 0.3,
  box: [0.25, 0.02, 0.25],
  dir1: [-0.1, 0.6, -0.1],
  dir2: [0.1, 1, 0.1],
  power: 0.6,
  powerJitter: 0.3,
  gravity: 0.2,
  endScale: 1.8,
  capacity: 128,
};

/**
 * Strike of Destruction, graded: the same controllers, marks, spray and cracks, with the strike landing
 * at B as a short white-blue core, a shock running out over the 6-tile mark and ice chips thrown up (a
 * smaller shock and chips at A), and frost breathing off each crack while it fades. Lights: `a`, `b`
 * over the two marks for their 24 ticks and a `strike` pop at B.
 */
const blowOfDestructionPlus: Step = (at, c) => {
  blowOfDestruction(at, c);
  const f = forwardOf(entityYaw(c.caster));
  const feet = entityPos(c.caster, 0, new Vector3());
  const a = new Vector3(feet.x + f.x + f.z * cm(20), feet.y, feet.z + f.z - f.x * cm(20));
  const b = at.clone();
  delay(ticks(16), () => {
    lighting.skillSpot(c.scene, 232, 'a', lightAt(a));
    lighting.skillSpot(c.scene, 232, 'b', lightAt(b));
    lighting.skillSpot(c.scene, 232, 'strike', lightAt(b));
    effects.spawn('sprite', c.scene, b, { texture: TEX.flare, colour: [0.4, 0.5, 0.85], size: 1.8, height: 0.8, seconds: ticks(5), fadeTail: 0.8 });
    effects.spawn('ring', c.scene, b, { texture: TEX.shockwave, colour: [0.4, 0.5, 1.1], scale: 2, grow: 3.5, seconds: ticks(12), fadeColour: true });
    effects.spawn('ring', c.scene, a, { texture: TEX.shockwave, colour: [0.3, 0.36, 0.85], scale: 1.2, grow: 3, seconds: ticks(10), fadeColour: true });
    effects.spawn('particles', c.scene, b, { recipe: DESTRUCTION_CHIPS, count: 28 });
    effects.spawn('particles', c.scene, a, { recipe: DESTRUCTION_CHIPS, count: 10 });
  });
  // The crack trail's spots, as blowOfDestruction lays them.
  delay(ticks(17), () => {
    const dir = toward(a, b);
    const n = Math.floor(Math.hypot(b.x - a.x, b.z - a.z)) + 1;
    const p = new Vector3();
    for (let i = 0; i < n; i++) {
      p.set(a.x + dir.x * cm(55) * i, a.y, a.z + dir.z * cm(55) * i);
      effects.spawn('particles', c.scene, p, { recipe: DESTRUCTION_FROST, count: 3 });
    }
    effects.spawn('particles', c.scene, b, { recipe: DESTRUCTION_FROST, count: 8 });
  });
};

/** Combo's chips thrown out of the burst with its rays. */
const COMBO_CHIPS: ParticleRecipe = {
  texture: TEX.spark,
  colour: [0.55, 0.8, 1.2],
  colourEnd: [0.05, 0.2, 0.5],
  size: 0.17,
  sizeJitter: 0.3,
  life: 0.45,
  lifeJitter: 0.3,
  dir1: [-1, 0.1, -1],
  dir2: [1, 0.9, 1],
  power: 5,
  powerJitter: 0.3,
  gravity: -4,
  spin: 4,
  capacity: 64,
};

/**
 * Combo, graded: the same disc and sixty rays, with a white-blue core at the caster, a shock running out
 * on the ground under the rays that dive into it, and chips thrown with them. Its light is the row's `burst`.
 */
const comboBurstPlus: Step = (at, c) => {
  comboBurst(at, c);
  lighting.skillSpot(c.scene, 59, 'burst', out => {
    const p = entityPos(c.caster, cm(50), tmpEmitter);
    out.x = p.x;
    out.y = p.y;
    out.z = p.z;
  });
  effects.spawn('sprite', c.scene, at, { texture: TEX.flare, colour: [0.35, 0.6, 1.1], size: 2.2, grow: 1.5, seconds: ticks(6), fadeTail: 0.9 });
  effects.spawn('ring', c.scene, at, { texture: TEX.shockwave, colour: [0.25, 0.5, 1], scale: 1.5, grow: 4, seconds: ticks(12), fadeColour: true });
  effects.spawn('particles', c.scene, at, { recipe: COMBO_CHIPS, count: 24 });
};

// ---- dk1 steps -------------------------------------------------------------------

/** AttackTime runs from 1 at ReceiveMagic and the hit block fires at 15 (ZzzCharacter.cpp:2615, :4133-4139). */
const BLOW_TICKS = 14;
/** ATTACK_IMPACT_FRAME: a player attack clip past key 5 forces AttackTime to 15 (ZzzCharacter.cpp:2588, :3049-3062). */
const BLOW_KEY = 5;

/**
 * `step` at a sword skill's blow: 14 ticks after the echo, or sooner once the caster's clip passes
 * key 5. A remote caster's clip is applied after the packet handler, so the key counts only once
 * the model plays the clip it was given. Dropped when the caster is no longer in SWORD1..5 by
 * then, CreateSpark's own test (:4884).
 */
const atSwordBlow = (step: Step): Step => (at, c) => {
  const t0 = fxNow();
  const poll = (): void => {
    if (entityGone(c.caster)) return;
    const m = c.caster.modelObject;
    const action = m?.CurrentAction ?? -1;
    const inSword = action >= PlayerAction.PLAYER_ATTACK_SKILL_SWORD1 && action <= PlayerAction.PLAYER_ATTACK_SKILL_SWORD5;
    const keyed = inSword && action === c.caster.playerAnimation?.action && m!.actionFrame() >= BLOW_KEY;
    if (keyed || fxNow() - t0 >= ticks(BLOW_TICKS) - 1e-6) {
      if (inSword) step(at, c);
      return;
    }
    delay(TICK / 2, poll);
  };
  poll();
};

/** The row's `strike` light on `on`, riding it at chest height. */
const strikeOn = (scene: Scene, skill: number, on: Entity): void => {
  if (!on.transform) return;
  const p = entityPos(on, IMPACT_HEIGHT, new Vector3());
  lighting.skillStrike(scene, skill, {
    position: { x: p.x, y: p.y, z: p.z },
    follow: out => {
      entityPos(on, IMPACT_HEIGHT, p);
      out.x = p.x;
      out.y = p.y;
      out.z = p.z;
    },
  });
};

/** Tiles above the target's feet the hit flash sits. */
const SPARK_FLASH_HEIGHT = 0.3;

/**
 * CreateSpark's flash (ZzzEffectBlurSpark.cpp:444-449): BITMAP_SPARK+1 (Spark03, 32 px) at the
 * target's feet, Scale 1 losing 0.5 a tick and gone under 0.2 (ZzzEffectParticle.cpp:6612-6615).
 * Its 20 Spark02 chips are impactVisuals' HIT_SPARKS, thrown by the damage packet.
 */
const swordSpark: Step = (_at, c) => {
  if (!c.target || entityGone(c.target)) return;
  // The original's 32 cm for two ticks, half in the ground, did not read at our camera: 64 cm, three ticks, shin high.
  effects.spawn('sprite', c.scene, entityPos(c.target, SPARK_FLASH_HEIGHT, new Vector3()), { texture: TEX.spark3, size: cm(64), seconds: ticks(3), grow: 0.5, fadeTail: 0 });
};

/** Enhanced: where the blade meets the body - tiles above the target's feet, and out of it toward the caster so the body does not hide the flash. */
const BLOW_HEIGHT = 0.6;
const BLOW_OUT = 0.4;
/** Enhanced: the soft flare round the blow flash. */
const BLOW_HALO: RGB = [0.8, 0.85, 1];
/** Enhanced: the blow's chips (Spark02, as CreateSpark's) off the blow, thrown the way each blade travels: Falling Slash low and wide, Lunge flat and fast, Uppercut a tall fountain. */
const FALLING_CHIPS: ParticleRecipe = { ...STEEL_GLINTS, texture: TEX.spark2, colour: RGBS.white, size: 0.07, life: 0.4, dir1: [-1.3, -0.2, -1.3], dir2: [1.3, 1.2, 1.3], power: 2.4, gravity: -7, capacity: 96 };
const LUNGE_CHIPS: ParticleRecipe = { ...STEEL_GLINTS, texture: TEX.spark2, colour: RGBS.white, size: 0.07, life: 0.3, dir1: [-2.2, 0.2, -2.2], dir2: [2.2, 1, 2.2], power: 2.2, gravity: -4, capacity: 96 };
const UPPER_CHIPS: ParticleRecipe = { ...STEEL_GLINTS, texture: TEX.spark2, colour: RGBS.white, size: 0.07, life: 0.45, dir1: [-0.7, 3, -0.7], dir2: [0.7, 5.5, 0.7], power: 1, gravity: -11, capacity: 96 };
/** Cyclone's spin sprays its chips in a flat ring all round; Slash's big cut throws a wide fan up and over. */
const CYCLONE_CHIPS: ParticleRecipe = { ...STEEL_GLINTS, texture: TEX.spark2, colour: RGBS.white, size: 0.07, life: 0.4, dir1: [-2.6, 0, -2.6], dir2: [2.6, 0.7, 2.6], power: 2.4, gravity: -5, capacity: 96 };
const SLASH_CHIPS: ParticleRecipe = { ...STEEL_GLINTS, texture: TEX.spark2, colour: RGBS.white, size: 0.07, life: 0.45, dir1: [-1.8, 0.8, -1.8], dir2: [1.8, 2.6, 1.8], power: 2, gravity: -9, capacity: 96 };

/**
 * Enhanced blow, at the same moment and place as swordSpark: the Spark03 flash hotter inside a soft
 * flare, chips thrown the way the blade travels, and the blow's light on the target (the row's `strike`).
 */
const swordBlowLit = (skill: number, chips: ParticleRecipe): Step => (_at, c) => {
  const target = c.target;
  if (!target || entityGone(target)) return;
  const at = entityPos(target, BLOW_HEIGHT, new Vector3());
  const out = toward(at, entityPos(c.caster, 0, new Vector3()));
  at.x += out.x * BLOW_OUT;
  at.z += out.z * BLOW_OUT;
  effects.spawn('sprite', c.scene, at, { texture: TEX.flare, colour: BLOW_HALO, size: 0.7, seconds: 0.2, growFrom: 0.6, grow: 1.1, fadeTail: 0.7 });
  effects.spawn('sprite', c.scene, at, { texture: TEX.spark3, size: 0.75, seconds: ticks(4), growFrom: 1.2, grow: 0.45, fadeTail: 0.3 });
  effects.spawn('sprite', c.scene, at, { texture: TEX.shiny, size: 0.8, seconds: ticks(4), growFrom: 1.3, grow: 0.3, spin: 4, fadeTail: 0.4 });
  effects.spawn('particles', c.scene, at, { recipe: chips, count: 14 });
  strikeOn(c.scene, skill, target);
};

/** The enhanced blow, timed as the Classic one; the skill is read now, before another is dispatched. */
const litBlow = (chips: ParticleRecipe): Step => (at, c) =>
  atSwordBlow(swordBlowLit(c.base, chips))(at, c);

/** Seconds into PLAYER_DEFENSE1 the guard is up. */
const GUARD_SET = 0.2;
/** Tiles above the weapon hand the guard glint sits. */
const GUARD_GLINT_UP = 0.3;

/**
 * Enhanced Defense: the original draws nothing, so the guard only gets a steel glint on the
 * weapon hand as it sets, and its light, while the caster is still in the guard.
 */
const guardGlint: Step = (_at, c) => {
  const skill = c.base;
  delay(GUARD_SET, () => {
    if (entityGone(c.caster) || c.caster.modelObject?.CurrentAction !== PlayerAction.PLAYER_DEFENSE1) return;
    // Up the raised blade, clear of the body that would clip a glint on the hand itself.
    const follow: PointSource = out => {
      bonePos(c.caster, RIGHT_HAND_BONE, out, CAST_HEIGHT);
      out.y += GUARD_GLINT_UP;
      return out;
    };
    const at = follow(new Vector3());
    effects.spawn('sprite', c.scene, at, { texture: TEX.flare, colour: RGBS.steel, size: 0.8, seconds: 0.35, growFrom: 0.4, fadeTail: 0.6, follow });
    effects.spawn('sprite', c.scene, at, { texture: TEX.shiny, colour: RGBS.white, size: 0.6, seconds: 0.4, growFrom: 0.3, grow: 0.5, spin: 3, fadeTail: 0.5, follow });
    strikeOn(c.scene, skill, c.caster);
  });
};

/**
 * BITMAP_FIRE sub2, the default branch (ZzzEffectParticle.cpp:387-500, :4690-4698): Fire01's four cells over LT 24,
 * 64 texels x Scale 1.5 = 96 cm, the scale growing by a Gravity that climbs 0.004 a tick (1.5 -> 2.7) and the card
 * rising 12 cm, drifting under 1.6 cm a tick. Light is the spawner's, cached per level.
 */
const RUSH_FIRES = new Map<number, ParticleRecipe>();
function rushFire(light: number): ParticleRecipe {
  let r = RUSH_FIRES.get(light);
  if (!r) {
    r = {
      texture: TEX.fire,
      cells: { w: 64, h: 64, count: 4 },
      colour: [light, light, light],
      colourEnd: [light, light, light],
      size: cm(64) * 1.5,
      sizeJitter: 0,
      life: ticks(24),
      lifeJitter: 0,
      endScale: 1.8,
      box: [0, 0, 0],
      dir1: [-1, -1, -1],
      dir2: [1, 1, 1],
      power: perTick(1.6),
      powerJitter: 1,
      gravity: 0.25,
      capacity: 256,
    };
    RUSH_FIRES.set(light, r);
  }
  return r;
}

/**
 * The Rush spray (ZzzCharacter.cpp:2942-2957, MoveHandlers.cpp:7193-7206): at `p` +-15 cm, four JOINT_SPARK sub0 at
 * `Angle (150..209, 0, yaw)` (backward, pitched +-30 deg), each with a BITMAP_FIRE sub2 of Light `light`.
 */
function rushSpray(scene: Scene, p: Vector3, yaw: number, light: number, hd = false): void {
  const at = new Vector3(p.x + rand(-0.15, 0.15), p.y, p.z + rand(-0.15, 0.15));
  if (hd) {
    rushSprayHd(scene, at, yaw, light);
    return;
  }
  const fire = rushFire(light);
  for (let i = 0; i < 4; i++) {
    effects.spawn('particles', scene, at, { recipe: JOINT_SPARKS, count: 1, heading: sparkHeading(rand(150, 210) * DEG, yaw) });
    effects.spawn('particles', scene, at, { recipe: fire, count: 1 });
  }
}

/**
 * Graded tiers: the Rush fire warmer and smaller, and lifted by its own half height: the 96 cm cards at +20 cm cut a
 * hard line into the ground and 56 of them buried the knight's legs in one orange block.
 */
const RUSH_FIRE_HD: ParticleRecipe = {
  texture: TEX.fire,
  cells: { w: 64, h: 64, count: 4 },
  colour: [1, 0.72, 0.42],
  colourEnd: [0.85, 0.3, 0.08],
  size: cm(64),
  sizeJitter: 0.2,
  life: ticks(20),
  lifeJitter: 0.2,
  endScale: 1.5,
  box: [0.05, 0, 0.05],
  dir1: [-0.4, 0.6, -0.4],
  dir2: [0.4, 1, 0.4],
  power: perTick(2),
  powerJitter: 0.5,
  gravity: 0.4,
  capacity: 192,
};
/** Graded tiers: embers the Rush throws up and back. */
const RUSH_EMBERS: ParticleRecipe = {
  texture: TEX.spark2,
  colour: [1, 0.75, 0.4],
  colourEnd: [0.9, 0.25, 0.05],
  size: 0.05,
  sizeJitter: 0.4,
  life: 0.6,
  lifeJitter: 0.4,
  box: [0.15, 0.05, 0.15],
  dir1: [-0.5, 0.8, -0.5],
  dir2: [0.5, 1.6, 0.5],
  power: 1.6,
  powerJitter: 0.5,
  gravity: -2,
  capacity: 256,
};
/** Graded tiers: the spray at Light `light`: the sparks cool white to orange, the fires thin out with the light instead of dimming. */
function rushSprayHd(scene: Scene, at: Vector3, yaw: number, light: number): void {
  for (let i = 0; i < 4; i++) effects.spawn('particles', scene, at, { recipe: JOINT_SPARKS_HD, count: 1, heading: sparkHeading(rand(150, 210) * DEG, yaw) });
  const fires = Math.round(2 * light + Math.random() * 0.5);
  if (fires) effects.spawn('particles', scene, new Vector3(at.x, at.y + cm(32), at.z), { recipe: RUSH_FIRE_HD, count: fires });
  if (Math.random() < light) effects.spawn('particles', scene, at, { recipe: RUSH_EMBERS, count: 2 });
}

/**
 * MODEL_SWORD_FORCE sub0 (ZzzEffect.cpp:4531-4548, MoveHandlers.cpp:7154-7212): SwordForce.glb, one additive mesh,
 * at the feet + 100 cm along the facing, LT 15. Move k (1-15): `Direction[1] -= 2` so it runs 10 + 2k cm; on k 1-3
 * the scale grows 0.9 a tick and a sub1 copy stays behind (scale 3.5, LT 5, BlendMeshLight LT / 10); after that the
 * scale falls 0.05 a tick, BlendMeshLight = Light = LT / 18 and the blade sprays sparks and fire on the ground.
 * AddTerrainLight (1, 0.8, 0.6), range 1, every move. SOUND_BCS_RUSH is only loaded in Battle Castle (MapManager.cpp:277).
 */
function swordForce(c: SkillContext, skill: number, hd = false): void {
  const caster = c.caster;
  const yaw = entityYaw(caster);
  const f = forwardOf(yaw);
  const origin = entityPos(caster, 1, new Vector3());
  const body = terrainLevel(origin.x, origin.z);
  const t0 = fxNow();
  // Where it is after `k` moves: the sum of 10 + 2i cm.
  const blade = (k: number, out: Vector3): Vector3 => {
    const d = cm(10 * k + k * (k + 1));
    return out.set(origin.x + f.x * d, origin.y, origin.z + f.z * d);
  };
  const moves = (): number => 1 + (fxNow() - t0) / TICK;
  if (storeRef().world?.mapIndex === ENUM_WORLD.WD_30BATTLECASTLE) sayAt(c, 'Sound/battlecastle/sCHaveyBlow');
  // BodyLight (terrain + Light) x BlendMeshLight, clamped: Light and BlendMeshLight are 1, then LT / 18.
  const level = (k: number): number => (k <= 3 ? 1 : (16 - k) / 18);
  effects.spawn('model', c.scene, blade(1, new Vector3()), {
    model: MODEL.swordForce,
    seconds: ticks(14),
    fadeTail: 0,
    plainColour: hd,
    follow: out => blade(moves(), out),
    rotate: out => muAngles(out, 0, 0, yaw),
    scaleAt: t => {
      const k = 1 + t / TICK;
      return k <= 3 ? 0.9 * k : 2.7 - 0.05 * (k - 3);
    },
    intensity: t => {
      const l = level(Math.floor(1 + t / TICK + 1e-3));
      return Math.min(1, (body + l) * l);
    },
  });
  lighting.skillBody(c.scene, skill, 'force', out => {
    const p = blade(Math.min(15, moves()), tmpForce);
    out.x = p.x;
    out.y = p.y - 1;
    out.z = p.z;
  });
  if (hd) swordForceHd(c, blade, moves, yaw, level);
  for (let k = 1; k <= 15; k++) {
    delay(ticks(k - 1), () => {
      const p = blade(k - 1, new Vector3());
      if (k <= 3) {
        // The sub1 copy left where the blade was: scale 3.5, BlendMeshLight 0.5 -> 0.1 (MoveHandlers.cpp:7200-7207).
        effects.spawn('model', c.scene, p, {
          model: MODEL.swordForce,
          seconds: ticks(5),
          scale: 3.5,
          fadeTail: 0,
          plainColour: hd,
          rotate: out => muAngles(out, 0, 0, yaw),
          intensity: t => {
            const l = (5 - Math.floor(t / TICK + 1e-3)) / 10;
            return Math.min(1, (body + l) * l);
          },
        });
        return;
      }
      p.y -= 1;
      rushSpray(c.scene, p, yaw, level(k), hd);
    });
  }
}
const tmpForce = new Vector3();

/**
 * Graded tiers, riding the sword force: a warm glow on the blade that dims with its BlendMeshLight, a scorch streak
 * along the ground it runs over and hot chips off its leading edge.
 */
function swordForceHd(c: SkillContext, blade: (k: number, out: Vector3) => Vector3, moves: () => number, yaw: number, level: (k: number) => number): void {
  const at = blade(1, new Vector3());
  const follow: PointSource = out => blade(Math.min(15, moves()), out);
  effects.spawn('sprite', c.scene, at, {
    texture: TEX.flare,
    colour: [0.9, 0.55, 0.22],
    size: 1.6,
    seconds: ticks(14),
    fadeTail: 0,
    follow,
    intensity: p => level(Math.floor(1 + p * 14)),
  });
  effects.spawn('joint', c.scene, at, {
    head: out => follow(out).set(out.x, out.y - 0.95, out.z),
    maxTails: 12,
    smooth: 2,
    taper: true,
    width: 0.7,
    colour: [0.75, 0.38, 0.12],
    texture: TEX.flare2,
    seconds: ticks(20),
    fadeTail: 0.4,
  });
  const f = forwardOf(yaw);
  for (let k = 2; k <= 12; k += 2) {
    delay(ticks(k - 1), () => {
      const p = blade(k, new Vector3());
      p.set(p.x + f.x * 0.3, p.y - 0.9, p.z + f.z * 0.3);
      effects.spawn('particles', c.scene, p, { recipe: SPARK_CHIPS_HD, count: Math.round(6 * level(k)) + 1 });
    });
  }
}

/**
 * Crescent Moon Slash (Rush). ReceiveMagic plays SOUND_SKILL_SWORD2 (WSclient.cpp:4502-4506, sound/combat.ts). Every
 * tick of the charge the spray rises 20 cm over the feet (ZzzCharacter.cpp:2934-2958) until the clip passes key 5 or
 * AttackTime reaches 15 by itself (14 ticks at base speed); that tick the sword force leaves (:4686-4689).
 */
const crescentMoonSlashOf = (hd: boolean): Step => (at, c) => {
  const caster = c.caster;
  const skill = c.base;
  const t0 = fxNow();
  let n = 0;
  let seen = false;
  // Graded tiers: the charge lights the knight's feet and a hot glow gathers on the ground under him until the force leaves.
  let charge: ReturnType<typeof lighting.skillBody> = null;
  let glow: EffectHandle | null = null;
  if (hd) {
    const feet: PointSource = out => entityPos(caster, 0.1, out);
    charge = lighting.skillBody(c.scene, skill, 'charge', out => {
      if (entityGone(caster)) return;
      const p = feet(tmpForce);
      out.x = p.x;
      out.y = p.y;
      out.z = p.z;
    });
    glow = effects.spawn('sprite', c.scene, feet(new Vector3()), {
      texture: TEX.flare,
      colour: [1, 0.5, 0.18],
      size: 1.8,
      seconds: ticks(20),
      flat: true,
      sizeAt: p => 0.6 + 0.4 * Math.min(1, p * 2),
      fadeTail: 0.3,
      follow: feet,
    });
  }
  const tick = (): void => {
    if (entityGone(caster)) return;
    const m = caster.modelObject;
    const inClip = !!m && m.CurrentAction === PlayerAction.PLAYER_ATTACK_RUSH;
    seen ||= inClip;
    rushSpray(c.scene, entityPos(caster, cm(20), new Vector3()), entityYaw(caster), 1, hd);
    if ((inClip && m!.actionFrame() > 5) || (seen && !inClip) || n >= 13) {
      charge?.stop();
      glow?.stop();
      swordForce(c, skill, hd);
      return;
    }
    n++;
    delay(t0 + ticks(n) - fxNow(), tick);
  };
  tick();
};
const crescentMoonSlash = crescentMoonSlashOf(false);

/** One BITMAP_JOINT_HEALING sub6 of the Impale gather: where it starts, its heading and the tick it was born. */
interface SpearThread {
  from: Vector3;
  dir: Vector3;
  born: number;
}
/**
 * Impale's gather (MoveHandlers.cpp:670-690; ZzzEffectJoint.cpp:481-504, :3632-3690): MODEL__SPEAR, never drawn, sits
 * where `Weapon[0]`'s link bone was at t4 for LT 5 and sends three JOINT_HEALING sub6 a tick at it from 100 cm out,
 * `Angle (0..89, 0, 0..359)` (the upper half). JointEnergy01, Light (1, 1, 0.5), 5 cm, LT 12, four tails; the head
 * goes 2 cm a tick faster each move from rest, through the point and on. From LT 10 each joint lights a Shiny02
 * glint at the point, `(6 - |LT - 6|) x 0.15` bright and 0.4-0.75 of 32 x 64 texels.
 */
function spearGather(c: SkillContext, at: Vector3, hd = false): void {
  const t0 = fxNow();
  const tickOf = (): number => Math.floor((fxNow() - t0) / TICK + 1e-3);
  const threads: SpearThread[] = [];
  for (let b = 0; b < 5; b++) {
    for (let j = 0; j < 3; j++) {
      const dir = sparkHeading(rand(0, 90) * DEG, rand(0, 360) * DEG);
      threads.push({ from: at.subtract(dir), dir, born: b });
    }
  }
  const head = (s: SpearThread, m: number, out: Vector3): Vector3 => {
    const d = cm(m * (m - 1));
    return out.set(s.from.x + s.dir.x * d, s.from.y + s.dir.y * d, s.from.z + s.dir.z * d);
  };
  effects.spawn('joint', c.scene, Vector3.Zero(), {
    paths: {
      count: threads.length,
      fill: (k, j, out) => {
        const s = threads[k];
        const m = tickOf() - s.born + 1;
        if (m < 1 || m > 13) return 0;
        head(s, Math.max(0, m - j), out);
        return 1;
      },
    },
    maxTails: 3,
    seconds: ticks(4 + 13),
    width: cm(5),
    fadeTail: 0,
    colour: [1, 1, 0.5],
    texture: TEX.jointEnergy,
  });
  for (const s of threads) {
    delay(ticks(s.born + 2), () => {
      effects.spawn('sprite', c.scene, at, {
        texture: TEX.shiny2,
        size: cm(32) * rand(0.4, 0.75),
        aspect: 2,
        seconds: ticks(11),
        fadeTail: 0,
        intensity: p => (6 - Math.abs(10 - Math.floor(p * 11) - 6)) * 0.15,
      });
    });
  }
  if (hd) {
    // Graded tiers: the point swells gold as the threads pass through it, with motes around it and its light.
    effects.spawn('sprite', c.scene, at, { texture: TEX.flare, colour: [1, 0.78, 0.4], size: 1.1, seconds: ticks(12), sizeAt: p => 0.3 + 0.7 * Math.min(1, p * 2), fadeTail: 0.4 });
    effects.spawn('particles', c.scene, at, { recipe: IMPALE_MOTES, rate: 50, seconds: ticks(7) });
    lighting.skillBody(c.scene, c.base, 'gather', out => {
      out.x = at.x;
      out.y = at.y;
      out.z = at.z;
    });
  }
}

/** Graded tiers: gold motes around Impale's gathering point, and the sparks the cone throws forward. */
const IMPALE_MOTES: ParticleRecipe = {
  texture: TEX.spark2,
  colour: [1, 0.88, 0.5],
  colourEnd: [1, 0.45, 0.1],
  size: 0.06,
  sizeJitter: 0.4,
  life: 0.3,
  lifeJitter: 0.3,
  box: [0.3, 0.3, 0.3],
  dir1: [-1, -1, -1],
  dir2: [1, 1, 1],
  power: 0.6,
  capacity: 128,
};
const CONE_SPARKS: ParticleRecipe = {
  ...JOINT_SPARKS,
  colour: [1, 0.9, 0.7],
  colourEnd: [1, 0.5, 0.15],
  size: 0.03,
  life: 0.35,
  lifeJitter: 0.4,
  box: [0.25, 0.25, 0.25],
  dir1: [-0.25, -0.25, -0.25],
  dir2: [0.25, 0.25, 0.25],
  power: 7,
  powerJitter: 0.5,
  capacity: 256,
};
/** Graded tiers: the spears' comet streak and their tint, RidingSpear01's own blue-white. */
const SPEAR_STREAK: RGB = [0.3, 0.42, 0.85];
const SPEAR_TINT_HD: RGB = [0.38, 0.45, 0.65];

/** One BITMAP_FLARE sub4 of the Impale cone: its MODEL_SPEAR emitter, the facing, the tick it was born and its `Direction[0]`. */
interface ConeFlare {
  emitter: Vector3;
  yaw: number;
  born: number;
  phase: number;
}
/**
 * RenderJoints' U for tail j is `(NumTails - j) / (MaxTails - 1)` (ZzzEffectJoint.cpp:7087-7091) while `paths` puts slot i
 * at `1 - i / (MaxTails - 1)`: a joint still filling starts at slot `MaxTails - 1 - NumTails`, the slots before it closed on its head.
 */
const tailOfSlot = (i: number, numTails: number, maxTails: number): number => Math.max(0, i - (maxTails - 1 - numTails));
/** BITMAP_FLARE sub4's life and tails (ZzzEffectJoint.cpp:1905-1914): 110, spent 2 sub-steps on the birth tick, 12 on each after. */
const CONE_LIFE = 110;
const CONE_TAILS = 200;
const coneSubSteps = (age: number): number => 2 + 12 * age;
const CONE_TICKS = 10;

/**
 * Impale's cone (ZzzCharacter.cpp:2720-2731; EffectBehaviors.cpp:87-95; ZzzEffectJoint.cpp:1883-1921, :5570-5604):
 * two MODEL_SPEAR emitters, never drawn, 50 cm ahead and 110 cm up for LT 10, each leaving a white BITMAP_FLARE sub4
 * (Flare.jpg, width 50) a tick. A flare's centre walks 2 cm a sub-step along the facing while its head circles the
 * side/up plane at `(LT + 40) x 0.65` cm (97 -> 26), 0.1 rad a sub-step; MaxTails 200 keeps its whole path.
 */
function spearCone(c: SkillContext, hd = false): void {
  const caster = c.caster;
  const yaw = entityYaw(caster);
  const f = forwardOf(yaw);
  const emitter = entityPos(caster, cm(110), new Vector3());
  emitter.x += f.x * cm(50);
  emitter.z += f.z * cm(50);
  const t0 = fxNow();
  const tickOf = (): number => Math.floor((fxNow() - t0) / TICK + 1e-3);
  const flares: ConeFlare[] = [];
  for (let k = 0; k < DRILL_EMITTER_TICKS; k++) {
    for (let e = 0; e < 2; e++) flares.push({ emitter, yaw, born: k, phase: Math.floor(Math.random() * 360) });
  }
  const sx = Math.cos(yaw);
  const sz = Math.sin(yaw);
  const head = (d: ConeFlare, a: number, out: Vector3): Vector3 => {
    const lifeTime = CONE_LIFE - a;
    const r = Math.max(lifeTime + 40, 10) * 0.65;
    const turn = (d.phase + lifeTime) * 0.1;
    const side = cm(-Math.cos(turn) * r);
    const walk = cm(2 * (a + 1));
    return out.set(d.emitter.x + f.x * walk + sx * side, d.emitter.y + cm(Math.sin(turn) * r), d.emitter.z + f.z * walk + sz * side);
  };
  effects.spawn('joint', c.scene, Vector3.Zero(), {
    paths: {
      count: flares.length,
      fill: (k, j, out) => {
        const d = flares[k];
        const age = tickOf() - d.born;
        if (age < 0 || age >= CONE_TICKS) return 0;
        const n = coneSubSteps(age);
        head(d, Math.max(0, n - 1 - tailOfSlot(j, n, CONE_TAILS)), out);
        return 1;
      },
    },
    maxTails: CONE_TAILS - 1,
    seconds: ticks(DRILL_EMITTER_TICKS + CONE_TICKS),
    width: cm(50),
    fadeTail: 0,
    colour: RGBS.white,
    texture: TEX.flareBig,
  });
  if (!hd) return;
  // Graded tiers: sparks flung forward off the spiral while it runs, and the cone's warm light at its middle.
  const heading = new Vector3(f.x, 0, f.z);
  for (let k = 0; k < DRILL_EMITTER_TICKS + 2; k++) {
    delay(ticks(k), () => {
      if (entityGone(caster)) return;
      const p = new Vector3(emitter.x + f.x * 0.6, emitter.y, emitter.z + f.z * 0.6);
      effects.spawn('particles', c.scene, p, { recipe: CONE_SPARKS, count: 3, heading });
    });
  }
  const mid = new Vector3(emitter.x + f.x * 1.1, emitter.y, emitter.z + f.z * 1.1);
  lighting.skillBody(c.scene, c.base, 'cone', out => {
    out.x = mid.x;
    out.y = mid.y;
    out.z = mid.z;
  });
}

/**
 * Impale's AttackStage (ZzzCharacter.cpp:2702-2760), `t` = AttackTime (1 at the packet): t4 the gather at the weapon's
 * link bone, t8 the cone, t10 SOUND_RIDINGSPEAR, t13 and t14 three MODEL_SPEARSKILL each (ZzzEffect.cpp:641-646,
 * :8683-8694): RidingSpear01 at Scale 1.5, 145 cm ahead and 110 cm up +-30 cm, drawn RENDER_BRIGHT at 0.3 grey x
 * LT x 0.05, drifting 5 cm a tick along the facing. No light. The mounted cast's glint and swing are the cast's
 * (skillCastSystem warriorCast).
 */
const impaleOf = (hd: boolean): Step => (at, c) => {
  const caster = c.caster;
  delay(ticks(3), () => {
    if (!entityGone(caster)) spearGather(c, bonePos(caster, WEAPON_LINK_BONE, new Vector3(), CAST_HEIGHT), hd);
  });
  delay(ticks(7), () => {
    if (!entityGone(caster)) spearCone(c, hd);
  });
  delay(ticks(9), () => {
    if (!entityGone(caster)) sayAt(c, 'Sound/eRidingSpear');
  });
  for (const t of [13, 14]) {
    delay(ticks(t - 1), () => {
      if (entityGone(caster)) return;
      const yaw = entityYaw(caster);
      const f = forwardOf(yaw);
      for (let i = 0; i < 3; i++) {
        const start = entityPos(caster, cm(110) + rand(-0.3, 0.3), new Vector3());
        start.x += f.x * cm(145) + rand(-0.3, 0.3);
        start.z += f.z * cm(145) + rand(-0.3, 0.3);
        const t1 = fxNow();
        const follow: PointSource = out => {
          const d = perTick(5) * (fxNow() - t1 + TICK);
          return out.set(start.x + f.x * d, start.y, start.z + f.z * d);
        };
        effects.spawn('model', c.scene, start, {
          model: MODEL.ridingSpear,
          seconds: ticks(20),
          scale: 1.5,
          colour: hd ? SPEAR_TINT_HD : [0.3, 0.3, 0.3],
          plainColour: hd,
          fadeTail: 1,
          rotate: out => muAngles(out, 0, 0, yaw),
          follow,
        });
        if (hd) {
          // Graded tiers: each spear draws a short blue-white streak behind it.
          effects.spawn('joint', c.scene, start, {
            head: follow,
            maxTails: 6,
            taper: true,
            width: 0.3,
            colour: SPEAR_STREAK,
            texture: TEX.flare2,
            seconds: ticks(16),
            fadeTail: 0.6,
          });
        }
      }
      if (hd && t === 13) {
        // Graded tiers: the thrust lands as a blue-white flash ahead of the knight, and the spears carry their light.
        const tip = entityPos(caster, cm(110), new Vector3());
        tip.x += f.x * cm(145);
        tip.z += f.z * cm(145);
        effects.spawn('sprite', c.scene, tip, { texture: TEX.flare, colour: [0.4, 0.5, 0.85], size: 1.1, seconds: ticks(6), grow: 1.4, fadeTail: 0.7 });
        const t1 = fxNow();
        lighting.skillBody(c.scene, c.base, 'spears', out => {
          const d = perTick(5) * (fxNow() - t1 + TICK);
          out.x = tip.x + f.x * d;
          out.y = tip.y;
          out.z = tip.z + f.z * d;
        });
      }
    });
  }
};
const impale = impaleOf(false);

/** JOINT_SPIRIT sub2's life, tails and speed (ZzzEffectJoint.cpp:668-679, :3935-3945): 21 moves, Velocity 50 then +5 a move. */
const SPIRIT_MOVES = 21;
const spiritReach = (m: number): number => cm(50 * m + 2.5 * m * (m - 1));
/** One BITMAP_FLARE sub2 of the Swell Life column: its spot under the feet, LifeTime and first `Direction[2]`. */
interface RisingFlare {
  x: number;
  z: number;
  life: number;
  rise: number;
}
/** Swell Life casts a caster has pending: a packet restarts `AttackTime`, so only the latest one bursts. */
const swellLifePending = new WeakMap<Entity, number>();

/**
 * The Swell Life burst (ZzzCharacter.cpp:4190-4213), from the caster + 100 cm:
 * - 36 JOINT_SPIRIT sub2 at `Angle (-10, 0, i x 10)`: JointSpirit01, width 60, three tails, Light 0.5 then x 1/1.2 a
 *   move once LT < 10. Each move the head draws a flare01 BITMAP_LIGHT of scale `4 + (20 - LT) / 5`, (1, 0.5, 0.1)
 *   while LT >= 10 and the joint's own grey after (ZzzEffectJoint.cpp:3895-3947).
 * - At LT 19 each spawns a BITMAP_FLARE sub2 +-100 cm around, 100 cm under the feet: Flare.jpg, white, width 40, 20
 *   tails, LT 25-74, still until LT 25, then up `Direction[2] + 5` a tick from 35-54 (ZzzEffectJoint.cpp:1786-1798, :5455-5462).
 * - Joints 0 and 20 put a BITMAP_MAGIC+1 sub4 at the feet: Magic_Ground2 2-4 tiles across, turned 0 and -200 deg,
 *   LT 40, (1, 0.5, 0.1) x `sin((60 - LT) x 0.05) + 0.5`, the last four ticks 0.8..0.2 (ZzzEffect.cpp:1188-1195, :9787-9882).
 */
function swellLifeBurst(c: SkillContext, hd = false): void {
  const caster = c.caster;
  sayAt(c, 'Sound/eSwellLife');
  const origin = entityPos(caster, 1, new Vector3());
  const feet = entityPos(caster, 0, new Vector3());
  const t0 = fxNow();
  const moves = (): number => Math.floor((fxNow() - t0) / TICK + 1e-3) + 1;
  const headings = Array.from({ length: 36 }, (_, i) => sparkHeading(-10 * DEG, i * 10 * DEG));
  const spirit = (i: number, m: number, out: Vector3): Vector3 => {
    const h = headings[i];
    const d = spiritReach(Math.max(0, m));
    return out.set(origin.x + h.x * d, origin.y + h.y * d, origin.z + h.z * d);
  };
  effects.spawn('joint', c.scene, Vector3.Zero(), {
    paths: {
      count: headings.length,
      fill: (k, j, out) => {
        const m = moves();
        if (m > SPIRIT_MOVES) return 0;
        spirit(k, m - j, out);
        return hd ? (SPIRIT_SPINDLE_HD[j] ?? 0) : 1;
      },
    },
    maxTails: 2,
    seconds: ticks(SPIRIT_MOVES),
    width: hd ? SPIRIT_WIDTH_HD : cm(60),
    // Light x 1/1.2 a move over the last 10 of 21, drawn as a linear fade.
    fadeTail: 10 / SPIRIT_MOVES,
    colour: hd ? SPIRIT_TINT_HD : [0.5, 0.5, 0.5],
    texture: TEX.jointSpirit,
  });
  const headSize = cm(64) * (hd ? SPIRIT_HEAD_HD : 1);
  for (let i = 0; i < headings.length; i++) {
    const follow: PointSource = out => spirit(i, Math.min(SPIRIT_MOVES, moves()), out);
    effects.spawn('sprite', c.scene, origin, { texture: TEX.flare, colour: hd ? SPIRIT_GLOW_HD : [1, 0.5, 0.1], size: headSize, seconds: ticks(11), fadeTail: 0, follow, sizeAt: p => 4 + Math.floor(p * 11) / 5 });
    delay(ticks(11), () =>
      effects.spawn('sprite', c.scene, origin, {
        texture: TEX.flare,
        colour: hd ? SPIRIT_FADE_HD : [0.5, 0.5, 0.5],
        size: headSize,
        seconds: ticks(10),
        fadeTail: 0,
        follow,
        sizeAt: p => 4 + (11 + Math.floor(p * 10)) / 5,
        intensity: p => Math.pow(1 / 1.2, 1 + Math.floor(p * 10)),
      })
    );
  }
  const flares: RisingFlare[] = headings.map(() => ({ x: origin.x + rand(-1, 1), z: origin.z + rand(-1, 1), life: 25 + Math.floor(Math.random() * 50), rise: 35 + Math.floor(Math.random() * 20) }));
  const floor = origin.y - 2;
  effects.spawn('joint', c.scene, Vector3.Zero(), {
    paths: {
      count: flares.length,
      fill: (k, j, out) => {
        const fl = flares[k];
        // Born on the joint's second move; moves once a tick from the next.
        const age = moves() - 2;
        if (age < 0 || age > fl.life) return 0;
        const r = Math.min(26, Math.max(0, age - tailOfSlot(j, Math.min(20, age + 1), 20) - (fl.life - 25)));
        out.set(fl.x, floor + cm(r * fl.rise + 2.5 * r * (r + 1)), fl.z);
        return 1;
      },
    },
    maxTails: 19,
    seconds: ticks(2 + 75),
    width: cm(40),
    fadeTail: 0,
    colour: RGBS.white,
    texture: TEX.flareBig,
  });
  const pulse = (t: number): number => {
    const lifeTime = 39 - Math.floor(t / TICK + 1e-3);
    return lifeTime < 5 ? 1 - (5 - lifeTime) * 0.2 : Math.sin((60 - lifeTime) * 0.05) + 0.5;
  };
  for (const turn of [0, -200]) {
    effects.spawn('ring', c.scene, feet, { texture: TEX.magicGround2, colour: [1, 0.5, 0.1], seconds: ticks(40), scale: rand(2, 4), spinFrom: turn, fadeTail: 0, brightness: pulse });
  }
  if (hd) swellLifeHd(c, origin, feet);
}

/**
 * Graded tiers: 36 flare01 cards 2.5-5 m across summed to a yellow sheet over the whole screen and the grey spirit
 * bands to a white disc 8 m wide; the same heads a third the size in a deeper orange, the bands narrower and warm.
 */
const SPIRIT_HEAD_HD = 0.3;
const SPIRIT_GLOW_HD: RGB = [1, 0.42, 0.08];
const SPIRIT_FADE_HD: RGB = [0.55, 0.32, 0.12];
const SPIRIT_TINT_HD: RGB = [0.45, 0.32, 0.17];
const SPIRIT_WIDTH_HD = cm(40);
/** JointSpirit01 is bright up to its head end and its long edges: pinched at both ends, a band reads as a blade, not a pane. */
const SPIRIT_SPINDLE_HD = [0.3, 1, 0.2];
/** Graded tiers: gold motes rising with the column. */
const SWELL_MOTES: ParticleRecipe = {
  texture: TEX.spark2,
  colour: [1, 0.85, 0.5],
  colourEnd: [1, 0.45, 0.1],
  size: 0.07,
  sizeJitter: 0.4,
  life: 1.2,
  lifeJitter: 0.4,
  box: [1, 0.1, 1],
  dir1: [-0.1, 1, -0.1],
  dir2: [0.1, 1, 0.1],
  power: 2.5,
  powerJitter: 0.6,
  gravity: 0.5,
  capacity: 160,
};
/** Graded tiers: the burst's flash on the knight, the motes, and the lights of the ring, the ground marks and the column. */
function swellLifeHd(c: SkillContext, origin: Vector3, feet: Vector3): void {
  const skill = c.base;
  effects.spawn('sprite', c.scene, origin, { texture: TEX.flare, colour: [1, 0.55, 0.18], size: 2.6, seconds: ticks(8), grow: 1.5, growFrom: 0.4, fadeTail: 0.7 });
  delay(ticks(2), () => effects.spawn('particles', c.scene, feet, { recipe: SWELL_MOTES, rate: 45, seconds: ticks(45) }));
  const at = (p: Vector3) => (out: { x: number; y: number; z: number }) => {
    out.x = p.x;
    out.y = p.y;
    out.z = p.z;
  };
  lighting.skillBody(c.scene, skill, 'burst', at(origin));
  lighting.skillBody(c.scene, skill, 'ground', at(feet));
  delay(ticks(2), () => lighting.skillBody(c.scene, skill, 'column', at(feet)));
}

/**
 * Swell Life (48, 356, 360, 363): ReceiveMagic starts PLAYER_SKILL_VITALITY with AttackTime 1 (WSclient.cpp:4800-4814).
 * The burst fires at AttackTime 10 while the knight is still in the clip, else when AttackTime reaches 15 by itself
 * (ZzzCharacter.cpp:2851-2858).
 */
const swellLifeOf = (hd: boolean): Step => (_at, c) => {
  const caster = c.caster;
  const token = (swellLifePending.get(caster) ?? 0) + 1;
  swellLifePending.set(caster, token);
  const fire = (): void => {
    if (entityGone(caster) || swellLifePending.get(caster) !== token) return;
    swellLifeBurst(c, hd);
  };
  delay(ticks(9), () => {
    if (caster.modelObject?.CurrentAction === PlayerAction.PLAYER_SKILL_VITALITY) fire();
    else delay(ticks(5), fire);
  });
};
const swellLife = swellLifeOf(false);

/** Blood Storm's crimson: Double Blade's red trail Light (1,0.2,0.2) a shade darker under the bloom (ZzzCharacter.cpp:3950-3953). */
const BLOOD_STORM_RED: RGB = [0.9, 0.18, 0.12];

/**
 * Blood Storm (344; 346 by alias). No client of record has it: sven, MuOnlineClient and Source Main 5.2
 * stop the Blade Master ids at 338 and have no case for it, so this is a renewed look built from original
 * art only, for the user to sign off. At the target: MODEL_STORM (Storm01) turned into a crimson vortex,
 * four joint_sword_red ribbons spiralling up round it the way JOINT_HEALING sub10 does, and a blood spray at
 * chest height. The caster spins through the Twisting Slash clip; no light (a dark red one would not read).
 */
const bloodStorm: Step = (at, c) => bloodStormWith(at, c, 1);
/** `smooth`: curve pieces per tick on the ribbons (1, the Classic, draws each tick as a straight chord). */
const bloodStormWith = (at: Vector3, c: SkillContext, smooth: number): void => {
  // Scale 0.45: at the 0.8 first tried, Storm01 stood as a red beam off the top of the screen.
  effects.spawn('model', c.scene, at, { model: MODEL.storm, seconds: ticks(30), colour: BLOOD_STORM_RED, alpha: 0.7, spin: 10, scale: 0.45, fadeIn: 0.15, fadeTail: 0.4 });
  for (let i = 0; i < 4; i++) {
    const phase = (i * Math.PI) / 2;
    const t0 = fxNow();
    const head: PointSource = out => {
      const t = fxNow() - t0;
      const a = phase + t * 10;
      return out.set(at.x + Math.cos(a) * cm(80), at.y + 0.2 + t * 2, at.z + Math.sin(a) * cm(80));
    };
    effects.spawn('joint', c.scene, at, { head, maxTails: 12, width: 0.3, colour: [1, 0.2, 0.2], seconds: ticks(20), texture: TEX.jointFire, ...(smooth > 1 ? { smooth } : {}) });
  }
  particles({ recipe: BLOOD_CHIPS, count: 30, height: 0.9 })(at, c);
  particles({ recipe: BLOOD_MIST, count: 6, height: 0.9 })(at, c);
};

/** Crimson embers flung off the turning vortex. */
const STORM_EMBERS: ParticleRecipe = {
  texture: TEX.flare,
  colour: [1, 0.38, 0.26],
  colourEnd: [0.3, 0.02, 0.02],
  size: 0.14,
  sizeJitter: 0.4,
  life: 0.5,
  lifeJitter: 0.3,
  box: [0.6, 0.6, 0.6],
  dir1: [-1, 0.2, -1],
  dir2: [1, 1, 1],
  power: 2.6,
  powerJitter: 0.4,
  gravity: -3,
  spin: 5,
  capacity: 64,
};

/**
 * Blood Storm, graded: the same vortex, ribbons and spray, over a shade of the vortex so the crimson
 * reads on a sunlit floor, with an inner vortex turning the other way, a first crimson pulse and shock,
 * embers and blood flung off it while it turns and a spatter left on the ground. Its light is `storm`.
 */
const bloodStormPlus: Step = (at, c) => {
  effects.spawn('model', c.scene, at, { model: MODEL.storm, seconds: ticks(30), colour: [0.6, 0.6, 0.6], blend: 'subtract', maxCover: 0.4, spin: 10, scale: 0.45, fadeIn: 0.15, fadeTail: 0.4 });
  // The ribbons as curves: turning 0.4 rad a tick, the Classic's chords read as a polygon.
  bloodStormWith(at, c, 4);
  lighting.skillSpot(c.scene, 344, 'storm', lightAt(at.clone()));
  effects.spawn('model', c.scene, at, { model: MODEL.storm, seconds: ticks(26), colour: [1, 0.3, 0.18], alpha: 0.6, spin: -14, scale: 0.3, fadeIn: 0.1, fadeTail: 0.45 });
  effects.spawn('sprite', c.scene, at, { texture: TEX.flare, colour: [0.55, 0.1, 0.06], size: 1.6, height: 0.9, seconds: ticks(6), fadeTail: 0.9 });
  effects.spawn('ring', c.scene, at, { texture: TEX.shockwave, colour: [0.7, 0.12, 0.08], scale: 1, grow: 2.5, seconds: ticks(14), fadeColour: true });
  effects.spawn('ring', c.scene, at, { texture: TEX.blood, colour: RGBS.gore, blend: 'alpha', scale: 1.4, grow: 1.5, spin: 40, seconds: ticks(40), fadeTail: 0.5 });
  effects.spawn('particles', c.scene, at, { recipe: STORM_EMBERS, rate: 45, seconds: ticks(22), height: 0.2 });
  effects.spawn('particles', c.scene, at, { recipe: BLOOD_CHIPS, rate: 30, seconds: ticks(18), height: 0.9 });
};

export const knightSkills: Partial<Record<number, SkillVisual>> = {
  // 18 Defense: the guard clip and sKnightDefense only; the original draws nothing (SkillCast.cpp:224-231,
  // WSclient.cpp:3610-3612). OpenMU answers with 0x19, so the echo carries ReceiveAction's clip and sound.
  // Enhanced adds a steel glint as the guard sets.
  18: { enhanced: { impact: guardGlint } },
  // 19 Falling Slash / 20 Lunge / 21 Uppercut: the SWORD1..3 clip and its weapon trail (weaponTrailSystem),
  // then CreateSpark at the blow (ZzzCharacter.cpp:4884). The hero's blade-tip glint (SkillCast.cpp:374) is the cast's, not the row's.
  19: { impact: atSwordBlow(swordSpark), enhanced: { impact: litBlow(FALLING_CHIPS) } },
  20: { impact: atSwordBlow(swordSpark), enhanced: { impact: litBlow(LUNGE_CHIPS) } },
  21: { impact: atSwordBlow(swordSpark), enhanced: { impact: litBlow(UPPER_CHIPS) } },
  // 22 Cyclone (326 by alias): the SWORD4 clip, its weapon trail and CreateSpark at the blow, as 19-21;
  // the name has no effect of its own (WSclient.cpp:4390-4396, ZzzCharacter.cpp:4884). Enhanced: 19-21's lit blow.
  22: { impact: atSwordBlow(swordSpark), enhanced: { impact: litBlow(CYCLONE_CHIPS) } },
  // 23 Slash (327 by alias): the same on the even SWORD5 swing; atSwordBlow drops the odd
  // TWO_HAND_SWORD3 swing, which gets no CreateSpark (WSclient.cpp:4398-4410, ZzzCharacter.cpp:4884). Enhanced: likewise.
  23: { impact: atSwordBlow(swordSpark), enhanced: { impact: litBlow(SLASH_CHIPS) } },
  // 41 Twisting Slash: at clip key 5 (or AttackTime 15) five copies of the wielded weapon whirl round the knight
  // with sparks, smoke, a glow and a grey light under each; see twistingSlash.
  41: {
    area: whenClipKey(PlayerAction.PLAYER_ATTACK_SKILL_WHEEL, 5, 14, twistingSlash),
    // Graded tiers: the swept band, warm sparks and chips, dust for smoke, a warm light on each copy.
    enhanced: { area: whenClipKey(PlayerAction.PLAYER_ATTACK_SKILL_WHEEL, 5, 14, twistingSlashOf(true)) },
  },
  // 42 Rageful Blow: the hand empties as the FURY clip starts; at key 1 the weapon is thrown up and the ground
  // breaks in front of the knight; see furyStrike.
  42: {
    area: seq(furyEmptyHand, whenClipKey(PlayerAction.PLAYER_ATTACK_SKILL_FURY_STRIKE, 1, 14, furyStrike)),
    // Graded tiers: the weapon's smear, a hot core, chips and dust at the impact, embers off the glowing ground.
    enhanced: { area: seq(furyEmptyHand, whenClipKey(PlayerAction.PLAYER_ATTACK_SKILL_FURY_STRIKE, 1, 14, furyStrikeOf(true))) },
  },
  // 43 Death Stab: red streaks gathering in front of the sword, the blue drill and the victim's electrified
  // skeleton, staged on AttackTime; see deathStab.
  43: {
    cast: deathStab,
    // Graded tiers: the gathering point swells red, the drill throws blue motes, the stab flashes on the victim; each lit.
    enhanced: { cast: deathStabOf(true) },
  },
  // 44 Crescent Moon Slash (Rush): the charge sprays sparks and fire at the feet until key 5 or 14 ticks, then the
  // sword force runs 3.9 m ahead growing, fading and lighting the ground; see crescentMoonSlash.
  44: { cast: crescentMoonSlash, enhanced: { cast: crescentMoonSlashOf(true) } },
  // 47 Impale: t4 threads gather on the spear point, t8 a white spiral cone, t10 the sound, t13-14 six spears; see impale.
  47: { cast: impale, enhanced: { cast: impaleOf(true) } },
  // 48 Swell Life: at AttackTime 10 the spirit ring, its orange glows, the rising column and two ground rings; see swellLife.
  48: { cast: swellLife, enhanced: { cast: swellLifeOf(true) } },
  // 49 Fire Breath (AT_SKILL_RIDER): BITMAP_SHOTGUN and its sparks when the rider clip passes key 5, or
  // after the 14-tick AttackTime cap (ZzzCharacter.cpp:2910-2915, :4405-4409); see `fireBreath`.
  49: { cast: atClipKey(5, RIDER_ACTIONS, fireBreath), enhanced: { cast: atClipKey(5, RIDER_ACTIONS, fireBreathPlus) } },
  // 59 Combo: MODEL_COMBO and its 60 rays at the caster, whoever the target (WSclient.cpp:4829-4832).
  59: {
    impact: atCaster(comboBurst, cm(50)),
    area: atCaster(comboBurst, cm(50)),
    enhanced: { impact: atCaster(comboBurstPlus, cm(50)), area: atCaster(comboBurstPlus, cm(50)) },
  },
  // 232 Strike of Destruction (337/340/343 alias here, drawn at the target's feet): see `blowOfDestruction`.
  232: { area: blowOfDestruction, enhanced: { area: blowOfDestructionPlus } },
  // 344 Blood Storm (346 Strengthener by alias): no original; a renewed look from original art (bloodStorm).
  344: { area: bloodStorm, enhanced: { area: bloodStormPlus } },
};
