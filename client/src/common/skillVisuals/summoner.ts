import type { Entity } from '../../ecs/world';
import { effects } from '../../effects';
import type { CardOptions } from '../../effects/cards';
import {
  entityPos, entityGone, bonePos, entityYaw, fadeOut, scaleRGB, fxNow, delay, followEntity, emitBurst,
  fixedPoint, type PointSource, type RGB, type ParticleRecipe, type SheetCells,
} from '../../effects/core';
import type { JointOptions } from '../../effects/joint';
import { spawnModel } from '../../effects/model';
import { TEX, MODEL, RGBS, BOMB_SPARKS } from '../../effects/recipes';
import type { SpriteOptions } from '../../effects/sprite';
import type { SummonBody } from '../../effects/summon';
import { Vector3, type Scene } from '../../libs/babylon/exports';
import { lighting } from '../../lighting';
import type { LightRecipe, LightSource } from '../../lighting/lightSource';
import { effectLight } from '../../lighting/recipes';
import { playCombat, playLandingSound, SKILL_SOUNDS } from '../../sound/combat';
import { tierIndex } from '../lightingQuality';
import { PlayerAction } from '../objects/enum';
import { storeRef } from '../storeRef';
import {
  seq, after, ticks, scorch, burn, CAST_HEIGHT, ring, cm, repeat, TICK, perTick, randInt, rad, humTurn, deg,
  forwardOf, muForward, lightFollow, ENHANCED_TIER, IMPACT_HEIGHT, weaponsOf, particles, type SkillVisual,
  type Step, type SkillContext,
} from './shared';

// ---- sum2 steps ------------------------------------------------------------------

/**
 * `c->AttackTime >= g_iLimitAttackTime` (15): the Summoner curses land 14 ticks after the reply
 * set AttackTime to 1 (WSclient.cpp:4899, ZzzCharacter.cpp:171, :4724-4754, :5158-5198).
 */
const CURSE_DELAY = ticks(14);

/** Degrees a tick -> radians a second. */
const degPerTick = (d: number): number => (d * 25 * Math.PI) / 180;

/** `step` once the curse lands, with the skill being dispatched now (the landing sound reads it). */
const onCurseLanding = (step: Step): Step => after(CURSE_DELAY, step);

/** A body's point that keeps its last place once the body has gone. */
const holding = (e: Entity, height: number): PointSource => {
  const last = entityPos(e, height, new Vector3());
  return out => (entityGone(e) ? out.copyFrom(last) : last.copyFrom(entityPos(e, height, out)));
};

/**
 * An effect model's `BodyLight`: the terrain light under it plus its `Light`, clamped by the colour
 * write (ZzzObject.cpp:226-232, `LightEnable` from CreateEffect :349). A tinted model reads as lit
 * white with the tint on it, not as the pure tint.
 */
function bodyLight(at: Vector3, tint: RGB): RGB {
  const l = storeRef().world?.getTerrainLight(at.x, at.z);
  const lx = l?.x ?? 1;
  const ly = l?.y ?? 1;
  const lz = l?.z ?? 1;
  return [Math.min(1, lx + tint[0]), Math.min(1, ly + tint[1]), Math.min(1, lz + tint[2])];
}

/** Hand FX tints, the three `vLight` blocks of the PLAYER_SKILL_SLEEP hand code (ZzzCharacter.cpp:10591-10740). */
interface CurseHand {
  shiny: RGB;
  pin: RGB;
  puff: RGB;
  /** Blind: every layer drawn with EnableAlphaBlendMinus (sprite SubType 1, LIGHT+2 sub4, CLUD64 sub5). */
  dark: boolean;
}

/** The hand bone the curse FX ride: "Bip01 L Hand". */
const CURSE_HAND_BONE = 37;
/** Longest the hand FX run if the clip never ends (a body out of view keeps its action). */
const CURSE_HAND_MAX = 3;

/** CLUD64 sub3/5 dies once `Light[0]` falls under 0.05 at x 1/1.1 a tick (ZzzEffectParticle.cpp:5120-5150). */
const cludTicks = (red: number): number => Math.max(1, Math.ceil(Math.log(red / 0.05) / Math.log(1.1)));

const curseHandRecipes = new Map<string, { cra: ParticleRecipe; clud: ParticleRecipe; smoke: ParticleRecipe }>();

/**
 * The per-tick hand particles: BITMAP_LIGHT+2 sub0/4 (cra_04, LT 16, Scale 1.48..1.79, held at full
 * light) and BITMAP_CLUD64 sub3/5 (clud64 or smoke01, Scale 0.6..0.69 growing 0.08 a tick, 20 cm under
 * the hand +-10, light x 1/1.1 a tick) (ZzzEffectParticle.cpp:816-823, :851-856, :975-1009, :5120-5150).
 */
function curseHandRecipesFor(h: CurseHand): { cra: ParticleRecipe; clud: ParticleRecipe; smoke: ParticleRecipe } {
  const key = `${h.puff.join(',')}|${h.dark}`;
  let r = curseHandRecipes.get(key);
  if (r) return r;
  const n = cludTicks(h.puff[0]);
  const blend = h.dark ? 'dark' : 'add';
  const size = (64 * 0.645) / 100;
  const puff = (texture: string): ParticleRecipe => ({
    texture,
    colour: h.puff,
    size,
    sizeJitter: 0.07,
    life: ticks(n),
    lifeJitter: 0,
    box: [0.1, 0, 0.1],
    power: 0,
    endScale: (0.645 + 0.08 * n) / 0.645,
    fade: [0, 0.25, 0.5, 0.75, 1].map(p => [p, 1.1 ** (-p * n)] as const),
    blend,
    capacity: 96,
  });
  r = {
    cra: {
      texture: TEX.cra04,
      colour: h.puff,
      size: (64 * 1.635) / 100,
      sizeJitter: 0.095,
      life: ticks(16),
      lifeJitter: 0,
      box: [0.001, 0.001, 0.001],
      power: 0,
      fade: [
        [0, 1],
        [0.97, 1],
        [1, 0],
      ],
      blend,
      capacity: 64,
    },
    clud: puff(TEX.clud),
    smoke: puff(TEX.smoke),
  };
  curseHandRecipes.set(key, r);
  return r;
}

const CURSE_HAND_SLEEP: CurseHand = { shiny: [0.5, 0.2, 0.8], pin: [0.7, 0, 0.8], puff: [0.6, 0.1, 0.8], dark: false };
const CURSE_HAND_BLIND: CurseHand = { shiny: [1, 1, 1], pin: [1, 1, 1], puff: [1, 1, 1], dark: true };
/** Weakness: the pin and puff branches test THORNS twice, so they keep the shiny's (0.8,0.1,0.1). */
const CURSE_HAND_WEAKNESS: CurseHand = { shiny: [0.8, 0.1, 0.1], pin: [0.8, 0.1, 0.1], puff: [0.8, 0.1, 0.1], dark: false };
/** Enervation: the shiny branch writes `Light`, not `vLight`, so its pair stays white (:10628). */
const CURSE_HAND_ENERVATION: CurseHand = { shiny: [1, 1, 1], pin: [0.25, 1, 0.7], puff: [0.25, 1, 0.7], dark: false };
/** Thorns (0.8, 0.5, 0.2) and Berserker (1, 0.1, 0.2): the one Light on every layer. */
const THORNS: RGB = [0.8, 0.5, 0.2];
const BERSERKER: RGB = [1, 0.1, 0.2];
const CURSE_HAND_THORNS: CurseHand = { shiny: THORNS, pin: THORNS, puff: THORNS, dark: false };
const CURSE_HAND_BERSERKER: CurseHand = { shiny: BERSERKER, pin: BERSERKER, puff: BERSERKER, dark: false };

/**
 * The left-hand FX while a PLAYER_SKILL_SLEEP clip plays (ZzzCharacter.cpp:10591-10740): two shiny05
 * cards (Scale 1.0 / 0.7) turning +-216 deg/s, two pin_lights (16x128, Scale 1.7 / 1.5) at a new roll
 * every frame, and a cra_04 flash and a clud puff every tick. The original keys the colours on the
 * local hero's current skill, so another Summoner's cast shows the wrong colours or none; here they
 * are the caster's own skill's.
 */
const summonerHand = (h: CurseHand): Step => (_at, c) => {
  const caster = c.caster;
  const anim = caster.playerAnimation;
  if (!anim || entityGone(caster)) return;
  const inClip = (): boolean => anim.action >= PlayerAction.PLAYER_SKILL_SLEEP && anim.action <= PlayerAction.PLAYER_SKILL_SLEEP_FENRIR;
  if (!inClip()) return;
  const done = (): boolean => entityGone(caster) || !inClip();
  const hand: PointSource = out => bonePos(caster, CURSE_HAND_BONE, out, CAST_HEIGHT);
  const at = hand(new Vector3());
  const blend = h.dark ? 'subtract' : 'add';
  const card = (texture: string, colour: RGB, scale: number, px: number, extra: Partial<SpriteOptions>): void => {
    effects.spawn('sprite', c.scene, at, { texture, colour, size: (px * scale) / 100, seconds: CURSE_HAND_MAX, follow: hand, until: done, fadeTail: 0, blend, ...extra });
  };
  // fRot = WorldTime * 0.0006 * 360 deg: 216 deg/s.
  card(TEX.shiny5, h.shiny, 1, 64, { spin: 3.77 });
  card(TEX.shiny5, h.shiny, 0.7, 64, { spin: -3.77 });
  card(TEX.pinLights, h.pin, 1.7, 16, { stretch: 8, randomRoll: true });
  card(TEX.pinLights, h.pin, 1.5, 16, { stretch: 8, randomRoll: true });
  const r = curseHandRecipesFor(h);
  effects.spawn('particles', c.scene, at, { recipe: r.cra, rate: 25, seconds: CURSE_HAND_MAX, follow: hand, until: done });
  effects.spawn('particles', c.scene, at, { recipe: r.clud, rate: 12.5, seconds: CURSE_HAND_MAX, follow: hand, until: done, height: -0.2 });
  effects.spawn('particles', c.scene, at, { recipe: r.smoke, rate: 12.5, seconds: CURSE_HAND_MAX, follow: hand, until: done, height: -0.2 });
};

/** The Sleep / Blind colours: the circle's Light, the model tint, then the model's flare01, shiny05 and joint Light. */
interface AliceCurse {
  circle: RGB;
  models: RGB;
  flare: RGB;
  shiny: RGB;
  streak: RGB;
  /** Blind: MAGIC+1 sub12, ALICE sub1 RENDER_DARK, sprite SubType 1, JOINT_HEALING sub16 - all subtractive. */
  dark: boolean;
  /**
   * Who wears the rings: the target (the curses, nothing on a cast at oneself), the target or else the
   * caster (Thorns), or the caster (Berserker, ZzzCharacter.cpp:4716-4723).
   */
  on?: 'target' | 'targetOrSelf' | 'self';
  /** The graded tiers' light over the rings and the embers rising round the body, in place of the settling motes. */
  grace?: { light: RGB; ember: RGB };
}

const ALICE_SLEEP: AliceCurse = { circle: [0.7, 0.3, 0.8], models: [0.8, 0.3, 0.9], flare: [0.8, 0.1, 0.9], shiny: [0.7, 0.6, 0.9], streak: [0.7, 0.5, 0.7], dark: false };
const ALICE_BLIND: AliceCurse = { circle: [1, 1, 1], models: [1, 1, 1], flare: [1, 1, 1], shiny: [1, 1, 1], streak: [1, 1, 1], dark: true };
/** Thorns: the circle at the caster and everything on the target in (0.8, 0.5, 0.2) (ZzzCharacter.cpp:5158-5206). */
const ALICE_THORNS: AliceCurse = { circle: THORNS, models: THORNS, flare: THORNS, shiny: THORNS, streak: THORNS, dark: false, on: 'targetOrSelf', grace: { light: THORNS, ember: [1, 0.6, 0.25] } };
/**
 * Berserker: everything on the caster. The models take the red Light; subtype 0 hard-codes Sleep's violet
 * accents (MoveHandlers.cpp:2256-2336), so the red rings sit in a violet glow.
 */
const ALICE_BERSERKER: AliceCurse = { ...ALICE_SLEEP, circle: BERSERKER, models: BERSERKER, on: 'self', grace: { light: [0.9, 0.12, 0.6], ember: [1, 0.15, 0.25] } };

/** Berserker.wav again as the rings land (ZzzCharacter.cpp:4716-4723). */
const berserkerWav: Step = (_at, c) => {
  if (!entityGone(c.caster)) playCombat('Sound/Berserker', entityPos(c.caster, 0, new Vector3()));
};

/** The body an ALICE_BUFFSKILL cast lands on, or null when it draws nothing. */
function aliceBody(k: AliceCurse, c: SkillContext): Entity | null {
  if (entityGone(c.caster)) return null;
  const target = c.target && c.target !== c.caster && !entityGone(c.target) ? c.target : null;
  const on = k.on ?? 'target';
  return on === 'self' ? c.caster : on === 'targetOrSelf' ? (target ?? c.caster) : target;
}

/** The accent flares at full Alpha sum to a white ball over the body on the graded buffer. */
const ALICE_FLARE_DIM = 0.6;

/**
 * The rings on the graded tiers: BodyLight clamps near white on any lit field, so every tint drew the same
 * white rings; this keeps them bright but lets the tint through.
 */
function aliceRingTint(body: RGB, tint: RGB): RGB {
  return [Math.min(1, tint[0] * 1.1 + body[0] * 0.15), Math.min(1, tint[1] * 1.1 + body[1] * 0.15), Math.min(1, tint[2] * 1.1 + body[2] * 0.15)];
}

/**
 * Sleep / Blind landing (ZzzCharacter.cpp:5158-5198). At the caster: BITMAP_MAGIC+1 sub11 (sub12 minus
 * for Blind), Magic_Ground2 growing `(20 - LT) * 0.15` to 3 tiles over 20 ticks at the caster's yaw,
 * its Luminosity dropping over the last 5 (ZzzEffect.cpp:9787-9882). On the target, following it one
 * tile up: MODEL_ALICE_BUFFSKILL_EFFECT (LT 34, Scale 0.1 + 0.035 a tick, +8 deg a tick) and ..EFFECT2
 * (LT 35, Scale 0.15, -8 deg), Alpha +0.05 a tick while LT > 20 then -0.05: up to 0.7 / 0.75 and gone
 * by tick 28 / 30 (ZzzEffect.cpp:875-915, MoveHandlers.cpp:2213-2338). Each model draws, every tick,
 * two flare01 at Scale 5 and shiny05 at 2.0 / 1.0 in its colour x Alpha, and starts three
 * JOINT_HEALING sub15/16 homing on it from 200 cm, each stamping Shiny02 on the centre. The original
 * skips all of it when the caster has lost its target (:4811, :4836). Thorns and Berserker draw the same
 * cast on the body `k.on` names; `graded` tints their rings and dims the flares (`aliceRingTint`).
 */
const aliceCurse = (k: AliceCurse, graded = false): Step => (_at, c) => {
  // The original never sends the curses without a selection (castTargets.ts), so a curse on oneself draws nothing.
  const target = aliceBody(k, c);
  if (!target) return;
  const feet = entityPos(c.caster, 0, new Vector3());
  const yawDeg = (entityYaw(c.caster) * 180) / Math.PI;
  ring({ texture: TEX.magicGround2, colour: k.circle, seconds: ticks(20), scale: 3, growFrom: 0, grow: 1, spinFrom: -yawDeg, blend: k.dark ? 'subtract' : 'additive', alphaAt: p => fadeOut(p, 0.25) })(feet, c);

  const centre = holding(target, 1);
  const at = centre(new Vector3());
  const gone = (): boolean => entityGone(target);
  const blend = k.dark ? 'subtract' : 'add';
  const tint = k.dark ? k.models : graded ? aliceRingTint(bodyLight(at, k.models), k.models) : bodyLight(at, k.models);
  const dim = graded ? ALICE_FLARE_DIM : 1;
  const bodies = [
    { model: MODEL.elShieldRing, life: 28, scale: 0.1, spin: 1, peak: 0.7 },
    { model: MODEL.elShieldRing2, life: 30, scale: 0.15, spin: -1, peak: 0.75 },
  ];
  for (const b of bodies) {
    const seconds = ticks(b.life);
    // 0.035 a tick over the life, and 8 deg a tick.
    const grow = (b.scale + 0.035 * b.life) / b.scale;
    effects.spawn('model', c.scene, at, { model: b.model, seconds, scale: b.scale, grow, spin: b.spin * degPerTick(8), colour: tint, alpha: b.peak, fadeIn: 0.5, fadeTail: 0.5, follow: centre, until: gone, blend, maxCover: 1 });
    const glow = (texture: string, colour: RGB, scale: number, extra: Partial<SpriteOptions>): void => {
      effects.spawn('sprite', c.scene, at, { texture, colour: scaleRGB(colour, b.peak), size: (64 * scale) / 100, seconds, follow: centre, until: gone, fadeIn: 0.5, fadeTail: 0.5, blend, ...extra });
    };
    glow(TEX.flare, scaleRGB(k.flare, dim), 5, { count: 2 });
    glow(TEX.shiny5, k.shiny, 2, { spin: 3.77 });
    glow(TEX.shiny5, k.shiny, 1, { spin: -3.77 });
  }
  // Both models' joints in one shower: six a tick while the models live.
  effects.spawn('homing', c.scene, at, {
    centre,
    seconds: ticks(29),
    perTick: 6,
    radius: 2,
    accel: cm(4),
    life: 10,
    tails: 2,
    width: cm(5),
    texture: TEX.jointEnergy,
    colour: k.streak,
    decay: 1 / 1.08,
    blend,
    stamp: { texture: TEX.shiny2, w: cm(32), h: cm(64), scale: [0.8, 1.4] },
    until: gone,
  });
};

/** Weakness / Enervation colours: MAGIC_ZIN sub1's Light, the rest of the circles and models, the rain. */
interface ZinCurse {
  wide: RGB;
  core: RGB;
  rain: RGB;
}

const ZIN_WEAKNESS: ZinCurse = { wide: [2, 0.1, 0.1], core: [2, 0.4, 0.3], rain: [1.4, 0.2, 0.2] };
const ZIN_ENERVATION: ZinCurse = { wide: [0.25, 1, 0.7], core: [0.25, 1, 0.7], rain: [0.25, 1, 0.7] };

/** BITMAP_MAGIC_ZIN's Alpha a tick (MoveHandlers.cpp:1486-1512): sub1 climbs 0.06 to 0.72 and falls 0.03 from LT 20. */
const zinWideAlpha = (p: number): number => {
  const n = p * 40;
  return n < 20 ? Math.min(0.72, 0.06 * n) : 0.72 - 0.03 * (n - 20);
};

/**
 * Weakness / Enervation, at the caster's feet (ZzzCharacter.cpp:4724-4754): BITMAP_MAGIC_ZIN sub1
 * (7 tiles, LT 40, `Light x Alpha / 2.5`), sub0 (2 tiles, LT 50, `Light x Alpha x 2`, fading from LT
 * 20) and three sub2 ripples from 1.0 / 0.2 / 0.1 tiles growing 0.1 a tick to 3.5 (LT 30); none of
 * them turns (`HeadAngle[1]`, ZzzEffect.cpp:9960-9977). MODEL_SUMMONER_CASTING_EFFECT2 / 22 / 222 at
 * Scale 0.6 (the `if (o->SubType = 0)` typo keeps the passed scale), BlendMeshLight 0 -> 0.5 over 10
 * ticks, falling 0.03 a tick from LT 20, turning +3 / -3 / +3 deg a tick (ZzzEffect.cpp:759-773,
 * MoveHandlers.cpp:1133-1165). The rain: BITMAP_SHINY+6 makes a shiny05 particle a tick for 24 ticks
 * and BITMAP_PIN_LIGHT a pin_lights one every other tick for 40, anywhere within 2.5 tiles and 0.5-1.5
 * up (ZzzEffect.cpp:6790-6797, MoveHandlers.cpp:1519-1532). The sound plays now, not at the cast.
 */
const zinCurse = (k: ZinCurse): Step => (_at, c) => {
  if (entityGone(c.caster)) return;
  const feet = entityPos(c.caster, 0, new Vector3());
  playLandingSound(c.skill, feet);
  ring({ texture: TEX.magicZin, colour: scaleRGB(k.wide, 1 / 2.5), seconds: ticks(40), scale: 7, alphaAt: zinWideAlpha })(feet, c);
  ring({ texture: TEX.magicZin, colour: scaleRGB(k.core, 2), seconds: ticks(50), scale: 2, alphaAt: p => Math.min(1, (1 - p) * 2.5) })(feet, c);
  for (const s of [1, 0.2, 0.1]) {
    ring({ texture: TEX.magicZin, colour: k.core, seconds: ticks(30), scale: s, grow: (s + 0.1 * 30) / s, cap: 3.5, alphaAt: p => Math.min(1, (1 - p) * 1.5) })(feet, c);
  }
  const lit = bodyLight(feet, k.core);
  [MODEL.suhwanzin2, MODEL.suhwanzin22, MODEL.suhwanzin222].forEach((m, i) => {
    effects.spawn('model', c.scene, feet, { model: m, seconds: ticks(37), scale: 0.6, colour: lit, alpha: 0.5, fadeIn: 10 / 37, fadeTail: 17 / 37, spin: (i % 2 ? -1 : 1) * degPerTick(3) });
  });
  const origin = feet.clone();
  const drop = (): Vector3 => new Vector3(origin.x + (Math.random() - 0.5) * 5, origin.y + 1.5 - Math.random(), origin.z + (Math.random() - 0.5) * 5);
  // SHINY+6 particle: LT 30, Scale 0.5 + 0/0.1/0.2 shrinking 0.02 a tick, falling 1.3 cm and turning 5 deg a tick, drawn as shiny05 and again as flare01.
  repeat(24, TICK, (_p, cc) => {
    const p = drop();
    const scale = 0.5 + Math.floor(Math.random() * 3) * 0.1;
    for (const texture of [TEX.shiny5, TEX.flare]) {
      effects.spawn('sprite', cc.scene, p, { texture, colour: k.rain, size: (64 * scale) / 100, scaleRate: -perTick(64 * 0.02), rise: -perTick(1.3), spin: degPerTick(5), seconds: ticks(30), fadeTail: 0 });
    }
  })(feet, c);
  // PIN_LIGHT particle: LT 30, Scale 1.0 + 0..0.4 shrinking 0.02 a tick, falling 10 cm a tick.
  repeat(40, TICK, (_p, cc) => {
    if (Math.random() < 0.5) return;
    const scale = 1 + Math.floor(Math.random() * 5) * 0.1;
    effects.spawn('sprite', cc.scene, drop(), { texture: TEX.pinLights, colour: k.rain, size: (16 * scale) / 100, stretch: 8, scaleRate: -perTick(16 * 0.02), rise: -perTick(10), seconds: ticks(30), fadeTail: 0 });
  })(feet, c);
};

// Enhanced and Ultra: the same curses with a light that follows their art, ground contact and a
// little secondary motion. Classic draws none of this.

/** An `effectLight` at `at`, riding `follow` when given. */
function curseLight(scene: Scene, colour: RGB, extent: number, seconds: number, at: Vector3, follow?: PointSource, extra?: Partial<LightRecipe>): LightSource {
  const position = { x: at.x, y: at.y, z: at.z };
  const scratch = at.clone();
  const ride = follow
    ? (out: { x: number; y: number; z: number }): void => {
        follow(scratch);
        out.x = scratch.x;
        out.y = scratch.y;
        out.z = scratch.z;
      }
    : undefined;
  return lighting.flash(scene, effectLight(colour, extent, seconds, extra), { position, follow: ride });
}

/** The hand light: the pins' tint, as long as the hand FX run (Blind's hand is dark and has none). */
const curseHandLight = (h: CurseHand): Step => (_at, c) => {
  const caster = c.caster;
  const anim = caster.playerAnimation;
  if (!anim || entityGone(caster)) return;
  const inClip = (): boolean => anim.action >= PlayerAction.PLAYER_SKILL_SLEEP && anim.action <= PlayerAction.PLAYER_SKILL_SLEEP_FENRIR;
  if (!inClip()) return;
  const hand: PointSource = out => bonePos(caster, CURSE_HAND_BONE, out, CAST_HEIGHT);
  let light: LightSource | null = null;
  const ride: PointSource = out => {
    if (light && (entityGone(caster) || !inClip())) light.stop();
    return hand(out);
  };
  light = curseLight(c.scene, h.pin, 0.6, CURSE_HAND_MAX, hand(new Vector3()), ride, { attack: 0.1, release: 0.25, floorGain: 0.15, flicker: { min: 0.8, max: 1, steps: 3 } });
};

const curseDust = new Map<string, ParticleRecipe>();

/** Slow motes settling round a cursed body: Sleep's violet dust, Blind's dark smoke. */
function curseDustFor(colour: RGB, dark: boolean): ParticleRecipe {
  const key = `${colour.join(',')}|${dark}`;
  let r = curseDust.get(key);
  if (r) return r;
  r = dark
    ? { texture: TEX.smoke, colour, size: 0.9, sizeJitter: 0.3, life: 0.9, lifeJitter: 0.3, box: [0.7, 0.5, 0.7], dir1: [-0.3, 0.2, -0.3], dir2: [0.3, 0.6, 0.3], power: 0.3, spin: 1.2, endScale: 1.8, fade: [[0, 0], [0.3, 1], [1, 0]], blend: 'dark', capacity: 64 }
    : { texture: TEX.flare, colour, size: 0.3, sizeJitter: 0.4, life: 1.2, lifeJitter: 0.4, box: [0.9, 0.4, 0.9], dir1: [-0.2, -1, -0.2], dir2: [0.2, -0.3, 0.2], power: 0.35, gravity: -0.15, endScale: 0.3, fade: [[0, 0], [0.2, 1], [0.7, 0.7], [1, 0]], capacity: 96 };
  curseDust.set(key, r);
  return r;
}

/**
 * Sleep / Blind (and Thorns / Berserker) on the graded tiers: the Classic landing plus a glow on the
 * ground under the vortex, a ring pulse where it lands, motes settling on the body (embers rising round
 * it where `k.grace` says), and the light it throws (Blind is subtractive art and stays unlit).
 */
const aliceGrace = (k: AliceCurse): Step => (_at, c) => {
  const target = aliceBody(k, c);
  if (!target) return;
  const feet = entityPos(c.caster, 0, new Vector3());
  const ground = holding(target, 0.05);
  const centre = holding(target, 1);
  const gone = (): boolean => entityGone(target);
  const blend = k.dark ? 'subtract' : 'add';
  const at = ground(new Vector3());
  effects.spawn('sprite', c.scene, at, { texture: TEX.flare, colour: scaleRGB(k.flare, 0.22), size: 2.4, seconds: ticks(30), fadeIn: 0.3, fadeTail: 0.5, flat: true, follow: ground, until: gone, blend });
  effects.spawn('sprite', c.scene, at, { texture: TEX.ring, colour: scaleRGB(k.circle, 0.8), size: 0.8, grow: 3.2, growFrom: 1, seconds: ticks(12), fadeTail: 0.7, flat: true, follow: ground, blend });
  if (k.grace) effects.spawn('particles', c.scene, at, { recipe: risingEmbersFor(k.grace.ember, 0.9), rate: 25, seconds: ticks(20), follow: ground, until: gone, height: 0.1 });
  else effects.spawn('particles', c.scene, at, { recipe: curseDustFor(k.dark ? [0.6, 0.6, 0.6] : k.flare, k.dark), rate: 26, seconds: ticks(26), follow: centre, until: gone, height: 0.4 });
  if (k.dark) return;
  // The caster's Magic_Ground2 (3 tiles, 20 ticks), unless the rings stand on the caster too, and the vortex's flare pair (3.2 tiles, about 30 ticks).
  if (target !== c.caster) curseLight(c.scene, k.flare, 1.5, ticks(20), feet, undefined, { attack: ticks(4), release: ticks(8), heightOffset: 0.4, floorGain: 0.35 });
  curseLight(c.scene, k.grace?.light ?? k.flare, 1.6, ticks(30), centre(new Vector3()), centre, { attack: ticks(6), release: ticks(12), floorGain: 0.4 });
};

const risingEmbers = new Map<string, ParticleRecipe>();

/** Sparks lifting off the ground within `spread` tiles: off the ZIN circle in the rain's colour, round a buffed body. */
function risingEmbersFor(colour: RGB, spread: number): ParticleRecipe {
  const key = `${colour.join(',')}|${spread}`;
  let r = risingEmbers.get(key);
  if (r) return r;
  r = { texture: TEX.flare, colour: scaleRGB(colour, 1 / Math.max(colour[0], colour[1], colour[2])), size: 0.24, sizeJitter: 0.4, life: 1.0, lifeJitter: 0.4, box: [spread, 0.05, spread], dir1: [-0.15, 1, -0.15], dir2: [0.15, 1, 0.15], power: 1.1, powerJitter: 0.5, gravity: -0.4, endScale: 0.4, fade: [[0, 0], [0.15, 1], [0.6, 0.8], [1, 0]], capacity: 96 };
  risingEmbers.set(key, r);
  return r;
}

/**
 * Weakness / Enervation on the graded tiers: the Classic circles plus a glow pooled in the core circle,
 * sparks lifting off it while the circles are bright, and the light the circles throw, climbing with
 * the sub1 Alpha ramp (12 ticks) and falling with it.
 */
const zinGrace = (k: ZinCurse): Step => (_at, c) => {
  if (entityGone(c.caster)) return;
  const feet = entityPos(c.caster, 0.05, new Vector3());
  effects.spawn('sprite', c.scene, feet, { texture: TEX.flare, colour: scaleRGB(k.core, 0.12), size: 2.4, seconds: ticks(40), fadeIn: 0.3, fadeTail: 0.5, flat: true });
  effects.spawn('particles', c.scene, feet, { recipe: risingEmbersFor(k.rain, 1.3), rate: 32, seconds: ticks(32), height: 0.1 });
  curseLight(c.scene, k.core, 2.5, ticks(44), feet, undefined, { attack: ticks(12), release: ticks(20), heightOffset: 0.5, floorGain: 0.35 });
};

// ---- sum1 steps ------------------------------------------------------------------

/**
 * `c->AttackTime >= g_iLimitAttackTime`: Drain Life and Lightning Orb start 14 ticks after the
 * reply set AttackTime to 1 (ZzzCharacter.cpp:4132-4145, :5147-5156, :5213-5223).
 */
const SUM1_DELAY = ticks(14);
/** `rand() % (2n) - n` in cm, as tiles. */
const jitterCm = (n: number): number => cm(randInt(2 * n) - n);

/** A card of the cards layer: one original particle or per-frame sprite. */
const spawnCard = (scene: Scene, at: Vector3, o: CardOptions): void => {
  effects.spawn('cards', scene, at, o);
};

/**
 * `fn(tick)` once for each of the next `n` original ticks on the effects clock, catching up after
 * a slow frame (MoveEffect runs once a tick). Returning false ends it, like `o->Live = false`.
 */
function tickLoop(n: number, fn: (tick: number) => boolean | void): void {
  const t0 = fxNow();
  let i = 0;
  const run = (): void => {
    const due = Math.min(n, Math.floor((fxNow() - t0) / TICK + 1e-6) + 1);
    while (i < due) if (fn(i++) === false) return;
    if (i < n) delay(t0 + i * TICK - fxNow(), run);
  };
  run();
}

/** An invisible carrier the original moves once a tick (the orb, a siphon's head), drawn between its last two ticks. */
class TickPoint {
  readonly prev = new Vector3();
  readonly cur = new Vector3();
  #stamp = fxNow();
  constructor(start: Vector3) {
    this.prev.copyFrom(start);
    this.cur.copyFrom(start);
  }
  /** Start a new tick: the point to move. */
  tick(): Vector3 {
    this.prev.copyFrom(this.cur);
    this.#stamp = fxNow();
    return this.cur;
  }
  readonly at: PointSource = out => Vector3.LerpToRef(this.prev, this.cur, Math.min(1, (fxNow() - this.#stamp) / TICK), out);
}

/** A local offset turned by a yaw in degrees (`VectorRotate` with `Angle (0, 0, yaw)`), x / y / up in cm, as tiles. */
function muTurn(x: number, y: number, up: number, yaw: number, out: Vector3): Vector3 {
  const s = Math.sin(rad(yaw));
  const c = Math.cos(rad(yaw));
  return out.set(cm(c * x - s * y), cm(up), cm(s * x + c * y));
}

/** MoveHumming (ZzzAI.cpp:135): turn `a` ([pitch, roll, yaw] degrees) at `to` by up to `turn` degrees; the distance. */
function humming(p: Vector3, a: number[], to: Vector3, turn: number): number {
  const dx = to.x - p.x;
  const dy = to.y - p.y;
  const dz = to.z - p.z;
  a[2] = humTurn(a[2], deg(Math.atan2(dx, -dz)), turn);
  a[0] = humTurn(a[0], -deg(Math.atan2(dy, Math.hypot(dx, dz))), turn);
  return Math.hypot(dx, dy, dz);
}

const groundY = (x: number, z: number): number => storeRef().world?.getTerrainHeight(x, z) ?? 0;

/** The bones a body's skeleton carries (the original's `NumBones`); 0 without one. */
const boneCount = (e: Entity): number => Math.max(0, (e.modelObject?.gltf?.skeleton?.bones.length ?? 0) - 1);

/** Sheet widths in px, for `Width = bitmap width x Scale` (ZzzEffectParticle.cpp:8996). */
const PX_FLARE = 64;
const PX_SHINY2 = 32;
const PX_MAGIC = 128;
const PX_PIN = 16;
const PX_SPARK3 = 32;
const PX_SMOKE = 64;
const PX_THUNDER = 64;
const PX_SHINY5 = 64;
const PX_SHOCKWAVE = 128;
const PX_MEGA = 128;
const PX_RED_FLARE = 64;
/** A sprite turning by `fRot = WorldTime * 0.0006 * 360`: 216 degrees a second. */
const SPRITE_TURN = rad(216 * TICK);

/**
 * MODEL_FENRIR_THUNDER sub2 (`wide` false) / sub3 (ZzzEffect.cpp:4337-4381): lightning_type01 at a
 * random orientation, LT 4 at full alpha, with the flare01 halo at Scale 2 in `Light - 0.3` that
 * CreateSprite draws the one frame it is made.
 */
function fenrirThunder(scene: Scene, at: Vector3, colour: RGB, wide: boolean): void {
  const j = wide ? 80 : 20;
  const p = new Vector3(at.x + jitterCm(j), at.y + jitterCm(j), at.z + jitterCm(j));
  const scale = (wide ? 0.5 : 0.1) + randInt(100) * 0.002;
  spawnModel(scene, p, { model: MODEL.lightningType, seconds: ticks(4), scale, colour, yaw: Math.random() * Math.PI * 2, fadeTail: 0.01 }).pitchTo(Math.random() * Math.PI * 2);
  const halo: RGB = [Math.max(0, colour[0] - 0.3), Math.max(0, colour[1] - 0.3), Math.max(0, colour[2] - 0.3)];
  spawnCard(scene, p, { texture: TEX.flare, colour: halo, size: cm(PX_FLARE * 2), ticks: 1 });
}

/**
 * A crackle on a hand while the cast clip plays: per tick two MODEL_FENRIR_THUNDER sub2 on each
 * bone, and a flare01 sprite on it every frame (Scale `flare`, 0 for none). Chain Lightning's
 * hands (ZzzCharacter.cpp:10743-10768), Lightning Orb's forearm (:10574-10590).
 */
const HAND_CRACKLE_MAX = 60;
const handCrackle = (bones: readonly number[], colour: RGB, flare: number, clips: readonly PlayerAction[], light = 0): Step => (_at, c) => {
  const caster = c.caster;
  const playing = (): boolean => !entityGone(caster) && clips.includes(caster.playerAnimation?.action as PlayerAction);
  if (!playing()) return;
  const until = (): boolean => !playing();
  for (const bone of bones) {
    const hand: PointSource = out => bonePos(caster, bone, out, CAST_HEIGHT);
    if (flare > 0) spawnCard(c.scene, hand(new Vector3()), { texture: TEX.flare, colour, size: cm(PX_FLARE * flare), ticks: HAND_CRACKLE_MAX, follow: hand, until });
    // Enhanced rows only: the crackle's light on the hand for as long as it sparks.
    if (light > 0) sum1Light(c.scene, colour, light, ticks(HAND_CRACKLE_MAX), hand, playing, { flicker: CRACKLE_FLICKER, release: ticks(4) });
  }
  const p = new Vector3();
  tickLoop(HAND_CRACKLE_MAX, () => {
    if (!playing()) return false;
    for (const bone of bones) {
      bonePos(caster, bone, p, CAST_HEIGHT);
      fenrirThunder(c.scene, p, colour, false);
      fenrirThunder(c.scene, p, colour, false);
    }
  });
};

/** `step` at AttackTime 15, handed the skill being dispatched now (its sound and light read it). */
const atAttackTime = (step: (at: Vector3, c: SkillContext, skill: number) => void): Step => (at, c) => {
  const p = at.clone();
  delay(SUM1_DELAY, () => step(p, c, c.skill));
};

// Drain Life (MoveHandlers.cpp:2067-2210).

/** BITMAP_LIGHT+2 sub7's light per tick: full, then `Light *= Alpha` with Alpha 0.9, 0.8, ... from LifeTime 9 (ZzzEffectParticle.cpp:4081-4118). */
const DRAIN_GLOW_LEVELS = [1, 1, 1, 1, 1, 1, 1, 1, 1, 0.9, 0.72, 0.504, 0.302, 0.151, 0.06, 0.018, 0.004, 0, 0];
const drainGlowLevel = (age: number): number => {
  const i = Math.min(DRAIN_GLOW_LEVELS.length - 2, Math.floor(age));
  return DRAIN_GLOW_LEVELS[i] + (DRAIN_GLOW_LEVELS[i + 1] - DRAIN_GLOW_LEVELS[i]) * (age - i);
};
/** Its `Light` (1, 0.2, 0.2) brightens by `LifeTime / 8 * 0.02` a tick until the fade starts. */
const DRAIN_GLOW_FROM: RGB = [1, 0.2, 0.2];
const DRAIN_GLOW_TO: RGB = [1.27, 0.47, 0.47];

/** One BITMAP_LIGHT+2 sub7 glow (ZzzEffectParticle.cpp:907-926): flare01, pushed 6 cm a tick out and 2 up, braked x0.6. */
function drainGlow(scene: Scene, body: Entity): void {
  const at = entityPos(body, 0, new Vector3());
  at.x += jitterCm(40);
  at.z += jitterCm(30);
  at.y += cm(80 + randInt(180) - 100);
  const a = Math.random() * Math.PI * 2;
  const push = cm((randInt(2) + 60) * 0.1);
  spawnCard(scene, at, {
    texture: TEX.flare,
    colour: DRAIN_GLOW_FROM,
    colourEnd: DRAIN_GLOW_TO,
    colourTicks: 9,
    size: cm(PX_FLARE * (1.8 + (randInt(4) + 8) * 0.01)),
    grow: cm(PX_FLARE * 0.04),
    ticks: 18,
    brightness: drainGlowLevel,
    velocity: [Math.sin(a) * push, cm(2), Math.cos(a) * push],
    drag: 0.6,
    dragY: 1,
    gravity: cm(0.1),
  });
}

/** 0 (10%), 1 (70%) or 2 (20%) glows a tick (MoveHandlers.cpp:2085-2103). */
const drainGlowCount = (): number => {
  const r = randInt(10);
  return r === 0 ? 0 : r <= 7 ? 1 : 2;
};
/** 0 (10%), 1 (30%), 3 (50%, the 2 case falls through) or 4 (10%) ghosts a tick (:2126-2150). */
const drainGhostCount = (): number => {
  const r = randInt(10);
  return r === 0 ? 0 : r <= 3 ? 1 : r <= 8 ? 3 : 4;
};

/** The ghost streaks' Light and the siphons' (:2176, :2201). */
const DRAIN_GHOST_LIGHT: RGB = [0.8, 0.1, 0.2];
const DRAIN_SIPHON_LIGHT: RGB = [1, 0, 0.1];
const DRAIN_SIPHON_MAX = 24;

/**
 * One BITMAP_DRAIN_LIFE_GHOST (ZzzEffectJoint.cpp:2670-2699, :6837-6867): from 100 cm behind the
 * caster's bone 18, sideways (+-90) and +-50 on every axis, speeding up 2 cm a tick and homing
 * the target's live xy at a height fixed at birth, turning as many degrees a tick as it moves cm.
 */
function drainGhost(scene: Scene, caster: Entity, target: Entity): Carrier {
  const yaw = deg(entityYaw(caster));
  const start = bonePos(caster, 18, new Vector3(), CAST_HEIGHT);
  // vDir = the matrix's +Y column: behind the caster.
  const ahead = forwardOf(entityYaw(caster));
  start.x += -ahead.x + cm(randInt(10) * 5);
  start.z += -ahead.z + cm(randInt(10) * 5);
  start.y += cm(randInt(10) * 5);
  const aimY = entityPos(target, 0, new Vector3()).y + cm(100 + (randInt(10) - 5) * 4);
  const a = [randInt(100) - 50, randInt(100) - 50, yaw + (Math.random() < 0.5 ? 90 : -90) + randInt(100) - 50];
  let v = 1 + randInt(10) * 0.2;
  const lt = 30 + randInt(20) - 10;
  const head = new TickPoint(start);
  const aim = new Vector3();
  const step = new Vector3();
  let done = false;
  effects.spawn('joint', scene, start, {
    head: head.at,
    seconds: ticks(lt),
    maxTails: 20 + randInt(10) - 5,
    width: cm(40 + randInt(60) - 30),
    colour: DRAIN_GHOST_LIGHT,
    texture: TEX.drainGhost,
    fadeTail: 10 / lt,
    until: () => done,
  });
  tickLoop(lt, () => {
    if (entityGone(target)) {
      done = true;
      return false;
    }
    const p = head.tick();
    p.addInPlace(muForward(a, cm(v), step));
    entityPos(target, 0, aim).y = aimY;
    humming(p, a, aim, v);
    v += 2;
  });
  const end = fxNow() + ticks(lt);
  return { at: head.at, done: () => done || fxNow() >= end };
}

/**
 * One BITMAP_JOINT_ENERGY sub45 siphon off a target bone (ZzzEffectJoint.cpp:213-247, :3235-3414):
 * a rising helix for 20 ticks (3 cm on, 10 degrees round, 6 cm up a tick), then homing the
 * caster 120 cm up at up to 30 cm a tick; flareRed at its head. Within 35 cm it is gone, into
 * pEnergy and the arrival light.
 */
function drainSiphon(scene: Scene, caster: Entity, target: Entity, bone: number, skill: number, arrive: (at: Vector3) => void, enh = false): Carrier {
  const start = bonePos(target, bone, new Vector3());
  const head = new TickPoint(start);
  const a = [0, 0, deg(entityYaw(target))];
  const aim = new Vector3();
  const step = new Vector3();
  let v = 3;
  let done = false;
  const until = (): boolean => done;
  effects.spawn('joint', scene, start, { head: head.at, seconds: ticks(120), maxTails: 8, width: cm(10), colour: DRAIN_SIPHON_LIGHT, texture: TEX.jointLaser, fadeTail: 0.01, until });
  spawnCard(scene, start, { texture: TEX.redFlare, colour: RGBS.white, size: cm(PX_RED_FLARE * 0.3), ticks: 120, follow: head.at, until });
  // Enhanced: a soft red halo round the head instead of a light on every siphon (the cast carries one for the bundle).
  if (enh) spawnCard(scene, start, { texture: TEX.flare, colour: DRAIN_HEAD_HALO, size: cm(PX_FLARE * 0.9), ticks: 120, follow: head.at, until });
  const light = enh ? null : lighting.skillTrail(scene, skill, lightFollow(head.at));
  tickLoop(120, i => {
    if (entityGone(caster)) done = true;
    if (done) {
      light?.stop();
      return false;
    }
    const p = head.tick();
    p.addInPlace(muForward(a, cm(v), step));
    if (120 - i > 100) {
      a[2] += 10;
      p.y += cm(6);
      return;
    }
    v = Math.min(30, v + 5);
    const was = a[2];
    const dist = humming(p, a, entityPos(caster, cm(120), aim), v);
    if (dist <= cm(35)) {
      done = true;
      light?.stop();
      arrive(p);
      return false;
    }
    if (dist <= cm(70) && Math.abs(was - a[2]) > 20 && v >= 20) v -= 10;
  });
  delay(ticks(120), () => light?.stop());
  return { at: head.at, done: until };
}

/**
 * Drain Life at AttackTime 15: the invisible MODEL_ALICE_DRAIN_LIFE (LT 70) on the caster
 * (ZzzEffect.cpp:867-874) - red glows round the caster for its life and round the target from
 * tick 10, ghost streaks for the first 5 ticks, and at LifeTime 64 a siphon off every other
 * target bone.
 */
const drainLifeStep = (enh: boolean): Step => atAttackTime((_at, c, skill) => {
  const { caster, target, scene } = c;
  if (!target || entityGone(caster) || entityGone(target)) return;
  playLandingSound(skill, entityPos(caster, 0, new Vector3()));
  let lastArrival = -1;
  const arrive = (p: Vector3): void => {
    // One pEnergy and one arrival light a tick: the original replays the same buffer per siphon.
    const now = Math.floor(fxNow() / TICK);
    if (now === lastArrival) return;
    lastArrival = now;
    playCombat('Sound/pEnergy', p);
    lighting.skillLand(scene, skill, p);
    if (enh) drainArrival(scene, caster);
  };
  if (enh) drainAuras(scene, caster, target);
  let ghostLit = !enh;
  tickLoop(70, i => {
    if (entityGone(caster) || entityGone(target)) return;
    const lt = 70 - i;
    const n = drainGlowCount();
    for (let k = 0; k < n; k++) drainGlow(scene, caster);
    if (lt <= 60) for (let k = 0; k < n; k++) drainGlow(scene, target);
    if (lt >= 66) {
      for (let k = drainGhostCount(); k > 0; k--) {
        const ghost = drainGhost(scene, caster, target);
        if (!ghostLit) {
          ghostLit = true;
          carrierLight(scene, DRAIN_GHOST_LIGHT, 0.8, ticks(40), ghost);
        }
      }
    }
    if (enh && lt < 64 && lt >= 34) drainMote(scene, target);
    if (lt === 64) {
      // Capped at DRAIN_SIPHON_MAX ribbons: a many-boned body would otherwise put 40+ lines up.
      const bones = boneCount(target);
      for (let b = 0, n = 0; b < bones && n < DRAIN_SIPHON_MAX; b++) {
        if (Math.random() >= 0.5) continue;
        const siphon = drainSiphon(scene, caster, target, b, skill, arrive, enh);
        if (enh && n === 0) carrierLight(scene, DRAIN_SIPHON_LIGHT, 0.8, ticks(120), siphon);
        n++;
      }
    }
  });
});
const drainLife = drainLifeStep(false);

// Chain Lightning (MoveHandlers.cpp:1978-2064, WSclient.cpp:5577-5629).

/** The hops' JOINT_THUNDER Light (0.4, 0.4, 1.0); hops 1-2 pass an unset vLight and are drawn in the same blue. */
const CHAIN_LIGHT: RGB = [0.4, 0.4, 1];
/** MODEL_CHAIN_LIGHTNING LT 20 (ZzzEffect.cpp:852-865). */
const CHAIN_TICKS = 20;
/** JOINT_THUNDER: MaxTails 50 steps of Velocity 50 cm, LT 2 (ZzzEffectJoint.cpp:1100-1110). */
const THUNDER_STEPS = 50;
const THUNDER_STEP = cm(50);

/**
 * A JOINT_THUNDER walk (ZzzEffectJoint.cpp:4767-5020): from `from`, each 50 cm step MoveHumming
 * turns the heading up to 50 degrees at the target and a fresh deviation (`deviate()` degrees on
 * pitch and yaw) bends that step alone; it ends within 1.5 steps of the target. The points the
 * walk does not use are laid along its last step. `end` gets where it stopped.
 */
function thunderPath(start: () => readonly [number, number], deviate: () => number, end?: (p: Vector3) => void): NonNullable<JointOptions['path']> {
  const a = [0, 0, 0];
  const p = new Vector3();
  const step = new Vector3();
  const d = [0, 0, 0];
  return (from, to, out, segments) => {
    const [pitch, yaw] = start();
    a[0] = pitch;
    a[1] = 0;
    a[2] = yaw;
    p.copyFrom(from);
    let k = 0;
    for (let j = 0; j < THUNDER_STEPS && k <= segments; j++) {
      const dist = humming(p, a, to, 50);
      out[k * 3] = p.x;
      out[k * 3 + 1] = p.y;
      out[k * 3 + 2] = p.z;
      k++;
      if (dist < THUNDER_STEP * 1.5) break;
      d[0] = a[0] + deviate();
      d[2] = a[2] + deviate();
      p.addInPlace(muForward(d, THUNDER_STEP, step));
    }
    end?.(p);
    if (k < 2) {
      // Born on the target: a straight stub.
      out[0] = from.x;
      out[1] = from.y;
      out[2] = from.z;
      out[3] = to.x;
      out[4] = to.y;
      out[5] = to.z;
      k = 2;
    }
    const b = (k - 2) * 3;
    const e = (k - 1) * 3;
    const n = segments + 1 - (k - 1);
    const ex = out[e];
    const ey = out[e + 1];
    const ez = out[e + 2];
    const bx = out[b];
    const by = out[b + 1];
    const bz = out[b + 2];
    for (let i = 0; i < n; i++) {
      const t = (i + 1) / n;
      const o = b + 3 + i * 3;
      out[o] = bx + (ex - bx) * t;
      out[o + 1] = by + (ey - by) * t;
      out[o + 2] = bz + (ez - bz) * t;
    }
  };
}

/** `(rand() % 1024 - 512) / Scale` degrees. */
const thunderDeviation = (widthCm: number) => (): number => (randInt(1024) - 512) / widthCm;

/**
 * What a width-50 JOINT_THUNDER leaves where it ends, each of its two ticks (:4981-5003): a
 * Thunder01 chip (BITMAP_ENERGY, LT 2, turning 20 degrees a tick), a white smoke puff one tick in
 * eight, and in the first half of each second one in sixteen a small sub28 fork into the target.
 */
function thunderEnd(scene: Scene, target: PointSource, at: Vector3): void {
  spawnCard(scene, at, { texture: TEX.thunder, colour: CHAIN_LIGHT, size: cm(PX_THUNDER * (randInt(8) + 6) * 0.1), ticks: 2, roll: Math.random() * Math.PI * 2, spin: rad(20) });
  if (randInt(8) === 0) {
    // BITMAP_SMOKE sub0: LT 16, Light = LifeTime / 8 white, rising +0.2 cm a tick faster, Scale +0.05.
    spawnCard(scene, at, { texture: TEX.smoke, colour: RGBS.white, size: cm(PX_SMOKE * (randInt(32) + 48) * 0.01), grow: cm(PX_SMOKE * 0.05), ticks: 16, brightness: age => Math.min(1, (16 - age) / 8), gravity: -cm(0.2), roll: Math.random() * Math.PI * 2 });
  }
  if (fxNow() % 1 < 0.5 && randInt(16) === 0) {
    const t = target(new Vector3());
    const from = new Vector3(t.x + jitterCm(50), t.y + jitterCm(60), t.z + jitterCm(50));
    effects.spawn('joint', scene, from, {
      to: target,
      colour: CHAIN_LIGHT,
      seconds: ticks(2),
      width: cm(6 + randInt(8)),
      segments: THUNDER_STEPS,
      path: thunderPath(() => [0, randInt(360)], () => randInt(256) - 128),
      reroll: 1,
      steady: true,
      fadeTail: 0.01,
      texture: TEX.jointThunder,
      textureScroll: 1,
    });
  }
}

/**
 * One Chain Lightning hop, MODEL_CHAIN_LIGHTNING sub `hop` (MoveHandlers.cpp:1978-2064): for 20
 * ticks a new pair of JOINT_THUNDER (Scale 50 and 10) every tick on each arc - hop 0 four arcs
 * off the two hands, pitched 60 up and turned 60 aside; hops 1-2 one arc from body to body, 80
 * cm up. Each joint lives 2 ticks, so two walks overlap on every arc. At LifeTime 15 each bone of
 * the target flares blue. Only subtypes 0-2 exist.
 */
export function playChainLightningHop(scene: Scene, skill: number, from: Entity, to: Entity, hop: number): void {
  if (hop > 2 || from === to || !from.transform || !to.transform) return;
  let done = false;
  const dead = (): boolean => done || entityGone(from) || entityGone(to) || !!to.dying;
  const aim = followEntity(to, cm(80));
  const arc = (source: PointSource, start: () => readonly [number, number]): void => {
    for (const width of [50, 10]) {
      for (const gen of [0, 1]) {
        const end = width === 50 ? (p: Vector3) => thunderEnd(scene, aim, p) : undefined;
        const bolt = (): void => {
          if (dead()) return;
          effects.spawn('joint', scene, source(new Vector3()), {
            from: source,
            to: aim,
            colour: CHAIN_LIGHT,
            seconds: ticks(CHAIN_TICKS),
            width: cm(width),
            segments: THUNDER_STEPS,
            path: thunderPath(start, thunderDeviation(width), end),
            reroll: ticks(2),
            steady: true,
            fadeTail: 0.01,
            texture: TEX.jointThunder,
            textureScroll: 1,
            until: dead,
          });
        };
        if (gen === 0) bolt();
        else delay(TICK, bolt);
      }
    }
  };
  if (hop === 0) {
    const yaw = (): number => deg(entityYaw(from));
    for (const [bone, side] of [[37, 60], [28, -60]] as const) {
      const hand: PointSource = out => bonePos(from, bone, out, CAST_HEIGHT);
      arc(hand, () => [-60, yaw()]);
      arc(hand, () => [0, yaw() + side]);
    }
  } else {
    arc(followEntity(from, cm(80)), () => [0, deg(entityYaw(to))]);
  }
  delay(ticks(CHAIN_TICKS + 1), () => (done = true));
  // `(int)LifeTime == 15`: BITMAP_LIGHT sub5 on every target bone, x0.9 light and x0.95 size a tick (ZzzEffectParticle.cpp:8041);
  // dropped once under 5% light instead of drawn unseen for the rest of its 50 ticks.
  const enh = tierIndex() >= ENHANCED_TIER;
  delay(ticks(5), () => {
    if (dead()) return;
    const bones = boneCount(to);
    const p = new Vector3();
    for (let b = 0; b < bones; b++) {
      spawnCard(scene, bonePos(to, b, p), { texture: TEX.flare, colour: [0.2, 0.2, 0.8], size: cm(PX_FLARE * (3 + (randInt(20) - 10) * 0.1)), ticks: 50, decay: 0.9, growMul: 0.95, minLight: 0.05 });
    }
    if (enh) chainStrike(scene, to, CHAIN_TICKS - 5);
  });
  // The width-50 walks light the ground under them every step: lights spaced along the hop.
  const a = entityPos(from, IMPACT_HEIGHT, new Vector3());
  const b = entityPos(to, IMPACT_HEIGHT, new Vector3());
  const n = Math.max(1, Math.round(Vector3.Distance(a, b) / 2));
  for (let i = 0; i < n; i++) {
    const t = (i + 0.5) / n;
    const at: PointSource = out => {
      entityPos(from, IMPACT_HEIGHT, a);
      entityPos(to, IMPACT_HEIGHT, b);
      return Vector3.LerpToRef(a, b, t, out);
    };
    lighting.skillLand(scene, skill, at(new Vector3()), lightFollow(at));
  }
}

/** Chain Lightning's hands on the ground clip only (ZzzCharacter.cpp:10743-10768), Light (0.4, 0.4, 0.8). */
const chainHands = handCrackle([37, 28], [0.4, 0.4, 0.8], 1.5, [PlayerAction.PLAYER_SKILL_CHAIN_LIGHTNING]);
const chainHandsLit = handCrackle([37, 28], [0.4, 0.4, 0.8], 1.5, [PlayerAction.PLAYER_SKILL_CHAIN_LIGHTNING], 0.7);

/** The chain wav again at AttackTime 15 (ZzzCharacter.cpp:5207-5212); the reply played it once already. */
const chainSoundAgain = atAttackTime((_at, c, skill) => {
  if (!entityGone(c.caster)) playCombat(SKILL_SOUNDS[skill] ?? null, entityPos(c.caster, 0, new Vector3()));
});

// Lightning Orb (ZzzEffect.cpp:6886-6965).

const ORB_CLIPS = [
  PlayerAction.PLAYER_SKILL_LIGHTNING_ORB,
  PlayerAction.PLAYER_SKILL_LIGHTNING_ORB_UNI,
  PlayerAction.PLAYER_SKILL_LIGHTNING_ORB_DINO,
  PlayerAction.PLAYER_SKILL_LIGHTNING_ORB_FENRIR,
] as const;

/** Lightning Orb's forearm, bone 27, Light (0.2, 0.2, 1.0), on all four clips (ZzzCharacter.cpp:10574-10590). */
const orbArm = handCrackle([27], [0.2, 0.2, 1], 0, ORB_CLIPS);
const orbArmLit = handCrackle([27], [0.2, 0.2, 1], 0, ORB_CLIPS, 0.7);

/** BITMAP_MAGIC sub0 (ZzzEffectParticle.cpp:756-763, :4987-4995): Magic_Ground1, LT 10, Scale -0.05 and Light -0.01 a tick. */
function magicParticle(scene: Scene, at: Vector3, colour: RGB, scale: number): void {
  spawnCard(scene, at, { texture: TEX.magicGround, colour, size: cm(PX_MAGIC * scale), grow: -cm(PX_MAGIC * 0.05), ticks: 10, brightness: age => 1 - 0.01 * age });
}

/** The sprites the orb and the falling shock draw at their position every frame: two Shiny02, two Magic_Ground1, two pin_lights. */
function carrierSprites(scene: Scene, at: PointSource, until: () => boolean, life: number, scale: number, shiny: RGB, magic: RGB, pin: RGB): void {
  const p = at(new Vector3());
  const roll = rad(fxNow() * 216);
  for (const [s, dir] of [[4, 1], [3, -1]] as const) spawnCard(scene, p, { texture: TEX.shiny2, colour: shiny, size: cm(PX_SHINY2 * s * scale), aspect: 2, ticks: life, follow: at, until, roll: roll * dir, spin: SPRITE_TURN * dir });
  for (const [s, dir] of [[1, 1], [0.5, -1]] as const) spawnCard(scene, p, { texture: TEX.magicGround, colour: magic, size: cm(PX_MAGIC * s * scale), ticks: life, follow: at, until, roll: roll * dir, spin: SPRITE_TURN * dir });
  for (let i = 0; i < 2; i++) spawnCard(scene, p, { texture: TEX.pinLights, colour: pin, size: cm(PX_PIN * 2 * scale), aspect: 8, ticks: life, follow: at, until, rerollEachTick: true });
}

/** SPARK+1 sub13 (ZzzEffectParticle.cpp:2198-2206, :6706-6715): Spark03, LT 30, drifting, light /1.05 and Scale -0.04 a tick. */
function orbSpark(scene: Scene, at: Vector3, yaw: number): void {
  const v = muTurn(randInt(8) - 4, randInt(4), randInt(4), yaw, new Vector3());
  spawnCard(scene, at, { texture: TEX.spark3, colour: RGBS.white, size: cm(PX_SPARK3 * (randInt(5) / 10 + 1)), grow: -cm(PX_SPARK3 * 0.04), ticks: 30, decay: 1 / 1.05, velocity: [v.x, v.y, v.z] });
}

/**
 * SMOKE sub40 / sub58 (ZzzEffectParticle.cpp:1408-1419, :1548-1558, :5560-5566, :5760-5766): smoke01
 * thrown 40-47 cm on a random heading pitched +-45, x0.4 a tick, LT 50, Scale 0.8-1.1 growing 0.05
 * a tick, `Light = colour x LifeTime / 50`.
 */
function throwSmoke(scene: Scene, at: Vector3, colour: RGB): void {
  const v = muForward([randInt(90) - 45, 0, randInt(360)], cm(randInt(8) + 40), new Vector3());
  spawnCard(scene, at, {
    texture: TEX.smoke,
    colour,
    size: cm(PX_SMOKE * (randInt(32) + 80) * 0.01),
    grow: cm(PX_SMOKE * 0.05),
    ticks: 50,
    lifeFade: true,
    offset: [jitterCm(32), cm(randInt(64) + 32), jitterCm(32)],
    velocity: [v.x, v.y, v.z],
    drag: 0.4,
    roll: Math.random() * Math.PI * 2,
  });
}

/**
 * MODEL_LIGHTNING_ORB sub1 where the orb met its target (LT 18, Light /1.08 a tick): shiny05,
 * pin_lights and a Thunder01 star while LifeTime >= 5, bouncing sparks for 4 ticks, shock waves
 * for 5, two wide MODEL_FENRIR_THUNDER every tick and blue smoke in the last 5.
 */
function orbBurst(scene: Scene, p: Vector3, enh = false): void {
  const at = p.clone();
  if (enh) orbBurstGrace(scene, at);
  const roll = rad(fxNow() * 216);
  const decay = 1 / 1.08;
  for (const [s, dir] of [[3, 1], [2, -1]] as const) spawnCard(scene, at, { texture: TEX.shiny5, colour: [0.1, 0.5, 1.5], size: cm(PX_SHINY5 * s), ticks: 14, roll: roll * dir, spin: SPRITE_TURN * dir });
  for (let i = 0; i < 2; i++) spawnCard(scene, at, { texture: TEX.pinLights, colour: [0.3, 0.3, 1], size: cm(PX_PIN * 4), aspect: 8, ticks: 14, decay, rerollEachTick: true });
  spawnCard(scene, at, { texture: TEX.thunder, colour: RGBS.white, size: cm(PX_THUNDER * 4), ticks: 14, decay, roll, spin: SPRITE_TURN });
  tickLoop(18, i => {
    const lt = 18 - i;
    const light = decay ** i;
    if (lt >= 15) {
      for (let k = 0; k < 5; k++) {
        // SPARK+1 sub20 (:2294-2305, :6810-6829): +-5 cm a tick, kicked 7.5-12 cm up and falling, bouncing at 0.3.
        const v = muTurn((randInt(40) - 20) * 0.25, (randInt(40) - 20) * 0.25, (randInt(10) + 15) * 0.5, randInt(360), new Vector3());
        spawnCard(scene, at, { texture: TEX.spark3, colour: RGBS.white, size: cm(PX_SPARK3 * (1 + randInt(10) * 0.02)), ticks: 60 + randInt(10), light, decay: 1 / 1.02, minLight: 0.05, velocity: [v.x, v.y, v.z], gravity: cm(0.75), bounce: [cm(3), 0.3, 2] });
      }
    }
    if (lt >= 14) {
      // BITMAP_SHOCK_WAVE sub0 (:3731-3741, :8694-8710): Scale 0.3 growing 0.8 a tick, LT 7, light /1.5.
      for (let k = 0; k < 2; k++) spawnCard(scene, at, { texture: TEX.shockwave, colour: [0.4, 0.3, 1], size: cm(PX_SHOCKWAVE * 0.3), grow: cm(PX_SHOCKWAVE * 0.8), ticks: 7, decay: 1 / 1.5 });
    }
    for (let k = 0; k < 2; k++) fenrirThunder(scene, at, [0.2, 0.2, 1], true);
    if (lt <= 5) for (let k = 0; k < 2; k++) throwSmoke(scene, at, [0.5, 0.5, 1]);
  });
}

/** The orb's tints; enhanced brings the rings and the trail under 1, where the graded buffer bleached them white. */
const ORB_CLASSIC: Record<'shiny' | 'magic' | 'pin' | 'trail', RGB> = { shiny: [0.1, 0.7, 1.5], magic: [0.1, 0.1, 1.5], pin: [0.5, 0.5, 1.5], trail: [0.4, 0.4, 1.5] };
const ORB_ENHANCED: typeof ORB_CLASSIC = { shiny: [0.1, 0.7, 1.5], magic: [0.1, 0.2, 1], pin: [0.4, 0.45, 1.2], trail: [0.18, 0.24, 1] };

/**
 * MODEL_LIGHTNING_ORB sub0 at AttackTime 15 (ZzzEffect.cpp:837-850): 100 cm up, 60 cm a tick
 * straight along the caster's facing for LT 20, drawing its sprites, a BITMAP_MAGIC and three
 * sparks a tick. Within 100 cm (xy) of the live target it bursts where it is (CheckTargetRange).
 */
const lightningOrbStep = (enh: boolean): Step => atAttackTime((_at, c, skill) => {
  const { caster, target, scene } = c;
  if (entityGone(caster)) return;
  playLandingSound(skill, entityPos(caster, 0, new Vector3()));
  const yaw = deg(entityYaw(caster));
  const orb = new TickPoint(entityPos(caster, cm(100), new Vector3()));
  const step = muForward([0, 0, yaw], cm(60), new Vector3());
  let alive = true;
  const until = (): boolean => !alive;
  const look = enh ? ORB_ENHANCED : ORB_CLASSIC;
  carrierSprites(scene, orb.at, until, 20, 1, look.shiny, look.magic, look.pin);
  if (enh) orbGrace(scene, orb.at, until);
  tickLoop(20, i => {
    const p = orb.tick().addInPlace(step);
    magicParticle(scene, p, look.trail, 1);
    for (let k = 0; k < 3; k++) orbSpark(scene, p, yaw);
    if (enh && i % 2 === 0) fenrirThunder(scene, p, look.magic, false);
    const t = target && !entityGone(target) && !target.dying ? target.transform : undefined;
    if (t) {
      if (Math.hypot(p.x - t.pos.x, p.z - t.pos.z) <= 1) {
        alive = false;
        orbBurst(scene, p, enh);
        return false;
      }
    }
    if (i === 19) alive = false;
  });
});
const lightningOrb = lightningOrbStep(false);

// Lightning Shock (MoveHandlers.cpp:2385-2543).

/** LIGHTNING_MEGA sub0 (ZzzEffectParticle.cpp:1826-1841, :6071-6088): LT 5, `Light = colour x Alpha`, Alpha 1 - 0.15 a tick from before its first frame. */
const megaLevel = (age: number): number => Math.max(0, 0.85 - 0.15 * age);
const MEGA_SHEETS = [TEX.lightningMega1, TEX.lightningMega2, TEX.lightningMega3];
function mega(scene: Scene, at: Vector3, colour: RGB, scale: number): void {
  spawnCard(scene, at, { texture: MEGA_SHEETS[randInt(3)], colour, size: cm(PX_MEGA * scale), ticks: 5, brightness: megaLevel, roll: Math.random() * Math.PI * 2 });
}

/**
 * The shock's ground, sub1 (ZzzEffect.cpp:916-971, MoveHandlers.cpp:2461-2508): two damage01mono
 * decals growing 0.1 -> 5.1 tiles in 10 ticks at the caster's yaw, three plancracks 20 cm up, and
 * for 12 ticks the crackle round the impact and out to 4 m, red smoke thrown and rising.
 */
function shockGround(scene: Scene, p: Vector3, yaw: number, enh = false): void {
  const at = p.clone();
  const ground = groundY(at.x, at.z);
  if (enh) shockGrace(scene, at, ground, yaw);
  for (const colour of [[1, 0.8, 0.5], [1, 0, 0]] as const) {
    effects.spawn('ring', scene, at, { texture: TEX.damageMono, colour, seconds: ticks(10), scale: 5.1, growFrom: 0.1 / 5.1, grow: 1, spinFrom: -yaw, fadeTail: 0.3 });
  }
  // MODEL_KNIGHT_PLANCRACK_A sub1 (ZzzEffect.cpp:4826-4833): Scale 1.0-1.3 + 0-0.45, LT 20, Alpha x0.9 a tick.
  const crack = new Vector3(at.x, ground + cm(20), at.z);
  for (let i = 0; i < 3; i++) {
    effects.spawn('model', scene, crack, { model: MODEL.knightPlanCrack, seconds: ticks(20), scale: randInt(4) * 0.1 + 1 + randInt(10) * 0.05, colour: [1, 0.4, 0.2], yaw: Math.random() * Math.PI * 2, flat: true, fadeTail: 1 });
  }
  const floor = new Vector3(at.x, ground + cm(10), at.z);
  const q = new Vector3();
  tickLoop(12, () => {
    for (let i = 0; i < 11; i++) mega(scene, q.set(at.x + jitterCm(35), at.y + jitterCm(35), at.z + jitterCm(35)), [1, 0.7, 0.4], (randInt(80) + 32) * 0.01);
    for (let i = 0; i < 6; i++) {
      muTurn(0, randInt(400), 0, yaw + randInt(360), q).addInPlace(at);
      q.y = groundY(q.x, q.z) + cm(20);
      mega(scene, q, [1, 0, 0], (randInt(60) + 22) * 0.01);
    }
    for (let i = 0; i < 2; i++) throwSmoke(scene, floor, [1, 0, 0]);
    if (randInt(2) === 0) {
      // SMOKE sub54 (:1528-1535, :5722-5734): LT = Scale x 8, rising (Scale + Gravity) x 1.5 a tick, light /1.02.
      const s = 2.8 + randInt(50) * 0.01;
      const g = (randInt(30) + 50) * 0.05;
      spawnCard(scene, floor, { texture: TEX.smoke, colour: [1, 0, 0], size: cm(PX_SMOKE * s), growMul: 1.01, ticks: Math.floor(2.8 * 8), decay: 1 / 1.02, minLight: 0.05, velocity: [0, cm((s + g) * 1.5), 0], gravity: cm(1.5 * (0.05 - 0.01 * s)), roll: Math.random() * Math.PI * 2 });
    }
  });
}

/**
 * Lightning Shock at once (AttackStage sets AttackTime 15 on the first tick, ZzzCharacter.cpp:3008):
 * MODEL_LIGHTNING_SHOCK sub0 280 cm over the caster, hovering until the clip passes frame 6 (or
 * LifeTime 15), then 20 cm on and 75 cm + an accelerating fall down a tick, crackling red, until
 * it is under the ground and opens it.
 */
const lightningShockStep = (enh: boolean): Step => (_at, c) => {
  const { caster, scene } = c;
  if (entityGone(caster)) return;
  const yaw = deg(entityYaw(caster));
  const shock = new TickPoint(entityPos(caster, cm(280), new Vector3()));
  let fall = 0;
  let gravity = 1;
  let alive = true;
  const until = (): boolean => !alive;
  const dir = new Vector3();
  const q = new Vector3();
  carrierSprites(scene, shock.at, until, 20, 0.8, [1, 0.4, 0.4], [1, 0.2, 0.2], [1, 0.4, 0.4]);
  if (enh) carrierLight(scene, SHOCK_LIGHT, 1, ticks(20), { at: shock.at, done: until }, { attack: ticks(2) });
  tickLoop(20, i => {
    const p = shock.tick();
    if ((caster.modelObject?.actionFrame() ?? 0) > 6 || 20 - i < 15) {
      p.addInPlace(muTurn(0, -20, -75 - fall, yaw, dir));
      gravity += 0.1;
      fall += gravity;
    }
    magicParticle(scene, p, [1, 0.3, 0.3], 0.8);
    for (let k = 0; k < 11; k++) {
      q.set(p.x + jitterCm(35), p.y + jitterCm(35), p.z + jitterCm(35));
      spawnCard(scene, q, { texture: TEX.flare, colour: [1, 0.2, 0.1], size: cm(PX_FLARE * 2.2), ticks: 1 });
      if (randInt(3) === 0) mega(scene, q, [1, 0.7, 0.4], (randInt(80) + 32) * 0.01);
    }
    for (let k = 0; k < 2; k++) {
      bonePos(caster, randInt(41), q);
      q.x += jitterCm(15);
      q.y += jitterCm(15);
      q.z += jitterCm(15);
      mega(scene, q, [1, 0.5, 0.4], (randInt(60) + 22) * 0.01);
    }
    if (p.y < groundY(p.x, p.z)) {
      alive = false;
      shockGround(scene, p, yaw, enh);
      return false;
    }
    if (i === 19) alive = false;
  });
};
const lightningShock = lightningShockStep(false);

// Enhanced and Ultra (the rows' `enhanced`): Drain Life, Chain Lightning, Lightning Orb and Lightning Shock
// with the light their art throws (`effectLight`), contact with the ground and a little secondary detail.
// Classic never gets here.

/** A moving piece of an effect: where it is and whether it is over. */
interface Carrier {
  at: PointSource;
  done: () => boolean;
}

/** A crackle's light: never steady. */
const CRACKLE_FLICKER = { min: 0.55, max: 1, steps: 3 };

/** A `curseLight` riding `follow`, released as soon as `alive` says no (or when its seconds run out). */
function sum1Light(scene: Scene, colour: RGB, extent: number, seconds: number, follow: PointSource, alive?: () => boolean, extra?: Partial<LightRecipe>): LightSource {
  let light: LightSource | null = null;
  const ride: PointSource = out => {
    if (light && alive && !alive()) light.stop();
    return follow(out);
  };
  light = curseLight(scene, colour, extent, seconds, follow(new Vector3()), ride, extra);
  return light;
}

/** A light a moving piece carries. */
const carrierLight = (scene: Scene, colour: RGB, extent: number, seconds: number, piece: Carrier, extra?: Partial<LightRecipe>): LightSource =>
  sum1Light(scene, colour, extent, seconds, piece.at, () => !piece.done(), extra);

/** `src` dropped onto the terrain, a hair above it. */
const onGround = (src: PointSource): PointSource => out => {
  src(out);
  out.y = groundY(out.x, out.z) + 0.04;
  return out;
};

/** A fixed point as a source. */
const heldAt = (p: Vector3): PointSource => out => out.copyFrom(p);

/** Up over `rise` ticks, down over the last `fall` of `n`. */
const swell = (n: number, rise: number, fall: number) => (age: number): number => Math.min(1, age / rise, (n - age) / fall);

/** A soft flare laid flat on the ground: the pool of colour an effect leaves under itself. */
function groundGlow(scene: Scene, at: PointSource, colour: RGB, size: number, n: number, until?: () => boolean): void {
  spawnCard(scene, at(new Vector3()), { texture: TEX.flare, colour, size, ticks: n, flat: true, brightness: swell(n, 4, n * 0.4), follow: at, until });
}

/** `n` Spark03 chips kicked up off `at`, falling and bouncing (SPARK+1 sub20's motion, as the orb's burst). */
function kickSparks(scene: Scene, at: Vector3, colour: RGB, n: number, kick = 1): void {
  const v = new Vector3();
  for (let k = 0; k < n; k++) {
    muTurn((randInt(40) - 20) * 0.25 * kick, (randInt(40) - 20) * 0.25 * kick, (randInt(10) + 15) * 0.5 * kick, randInt(360), v);
    spawnCard(scene, at, { texture: TEX.spark3, colour, size: cm(PX_SPARK3 * (0.8 + randInt(10) * 0.04)), ticks: 30 + randInt(20), decay: 1 / 1.04, minLight: 0.05, velocity: [v.x, v.y, v.z], gravity: cm(0.75), bounce: [cm(3), 0.3, 2] });
  }
}

// Drain Life, enhanced.

/** The siphon head's halo, the glows' red as a light, and the pool it leaves under a body. */
const DRAIN_HEAD_HALO: RGB = [0.55, 0.06, 0.1];
const DRAIN_AURA: RGB = [1, 0.2, 0.25];
const DRAIN_POOL: RGB = [0.22, 0.02, 0.04];

/**
 * The red the glows pool on the ground under both bodies, and the light they throw: round the caster
 * for the effect's 70 ticks, round the target from tick 10 (MoveHandlers.cpp:2085-2103).
 */
function drainAuras(scene: Scene, caster: Entity, target: Entity): void {
  for (const [body, from, n] of [[caster, 0, 70], [target, 10, 60]] as const) {
    delay(ticks(from), () => {
      if (entityGone(body)) return;
      const gone = (): boolean => entityGone(body);
      groundGlow(scene, followEntity(body, 0.04), DRAIN_POOL, 1.8, n, gone);
      sum1Light(scene, DRAIN_AURA, 0.8, ticks(n), followEntity(body, 1), () => !gone(), { attack: ticks(6), release: ticks(12) });
    });
  }
}

/** Life lifting off the target while the siphons rise: a red mote off a random bone, drifting up. */
function drainMote(scene: Scene, target: Entity): void {
  const bones = boneCount(target);
  if (!bones) return;
  const p = bonePos(target, randInt(bones), new Vector3());
  const n = 20 + randInt(10);
  spawnCard(scene, p, { texture: TEX.flare, colour: [1, 0.15, 0.2], size: cm(PX_FLARE * (0.3 + randInt(20) * 0.01)), ticks: n, velocity: [jitterCm(2), cm(3 + randInt(3)), jitterCm(2)], drag: 0.95, brightness: swell(n, 3, n * 0.6) });
}

/** A siphon reaching home: a short red bloom on the caster's chest (the original's arrival is a Scale 0 sprite). */
function drainArrival(scene: Scene, caster: Entity): void {
  const chest = followEntity(caster, cm(120));
  spawnCard(scene, chest(new Vector3()), { texture: TEX.flare, colour: [1, 0.3, 0.4], size: cm(PX_FLARE * 1.2), grow: cm(PX_FLARE * 0.25), ticks: 8, lifeFade: true, follow: chest });
}

// Chain Lightning, enhanced.

/**
 * Where a hop lands, with the bone glows: a blue-white strike on the chest, sparks off it, a shock ring and
 * a pool of blue on the ground, and the hop's light on the body for its remaining `n` ticks.
 */
function chainStrike(scene: Scene, to: Entity, n: number): void {
  const chest = followEntity(to, 1);
  const at = chest(new Vector3());
  const gone = (): boolean => entityGone(to);
  spawnCard(scene, at, { texture: TEX.flare, colour: [0.6, 0.65, 1], size: cm(PX_FLARE * 3), grow: cm(PX_FLARE * 0.3), ticks: 6, lifeFade: true, follow: chest });
  kickSparks(scene, at, [0.7, 0.75, 1], 6);
  const feet = followEntity(to, 0.04);
  spawnCard(scene, feet(new Vector3()), { texture: TEX.shockwave, colour: [0.25, 0.3, 0.9], size: cm(PX_SHOCKWAVE * 0.3), grow: cm(PX_SHOCKWAVE * 0.25), ticks: 8, lifeFade: true, flat: true, follow: feet });
  groundGlow(scene, feet, [0.12, 0.14, 0.5], 1.8, n, gone);
  sum1Light(scene, CHAIN_LIGHT, 1.3, ticks(n), chest, () => !gone(), { flicker: CRACKLE_FLICKER, release: ticks(6) });
}

// Lightning Orb, enhanced.

const ORB_LIGHT: RGB = [0.2, 0.55, 1];

/** The orb in flight: its light and the blue it throws on the ground under it. */
function orbGrace(scene: Scene, orb: PointSource, until: () => boolean): void {
  groundGlow(scene, onGround(orb), [0.05, 0.12, 0.4], 2, 20, until);
  sum1Light(scene, ORB_LIGHT, 1.5, ticks(20), orb, () => !until(), { release: ticks(3) });
}

/** The burst: a blue shock ring and pool on the ground under it, and its flickering light over its 18 ticks. */
function orbBurstGrace(scene: Scene, at: Vector3): void {
  const ground = onGround(heldAt(at))(new Vector3());
  spawnCard(scene, ground, { texture: TEX.shockwave, colour: [0.3, 0.35, 1], size: cm(PX_SHOCKWAVE * 0.4), grow: cm(PX_SHOCKWAVE * 0.35), ticks: 10, lifeFade: true, flat: true });
  groundGlow(scene, heldAt(ground), [0.1, 0.2, 0.6], 3, 18);
  sum1Light(scene, ORB_LIGHT, 2, ticks(18), heldAt(at), undefined, { flicker: CRACKLE_FLICKER, release: ticks(8) });
}

// Lightning Shock, enhanced.

const SHOCK_LIGHT: RGB = [1, 0.3, 0.15];

/**
 * The ground opening: its light and a hot red pool, the five BITMAP_MAGIC sub12 marks 150 cm out and 72
 * degrees apart and the MODEL_STONE sub13 thrown every tick (the original makes both at Scale 0, unseen;
 * ZzzEffect.cpp:936-948, MoveHandlers.cpp:2508), and embers kicked off the impact.
 */
function shockGrace(scene: Scene, at: Vector3, ground: number, yaw: number): void {
  const floor = new Vector3(at.x, ground + 0.04, at.z);
  groundGlow(scene, heldAt(floor), [0.35, 0.07, 0.02], 3.5, 24);
  sum1Light(scene, SHOCK_LIGHT, 2.5, ticks(20), heldAt(new Vector3(floor.x, floor.y + 0.5, floor.z)), undefined, { flicker: CRACKLE_FLICKER, release: ticks(10) });
  const q = new Vector3();
  for (let i = 0; i < 5; i++) {
    muTurn(0, 150, 0, yaw + i * 72, q).addInPlace(floor);
    q.y = groundY(q.x, q.z) + 0.05;
    spawnCard(scene, q, { texture: TEX.magicGround, colour: [0.7, 0.1, 0.02], size: cm(PX_MAGIC * 0.8), ticks: 12, flat: true, brightness: swell(12, 2, 6), roll: Math.random() * Math.PI * 2, spin: SPRITE_TURN });
  }
  kickSparks(scene, new Vector3(at.x, ground + cm(20), at.z), [1, 0.5, 0.2], 12, 1.4);
  tickLoop(12, () => {
    effects.spawn('debris', scene, floor, { model: randInt(2) === 0 ? MODEL.stone : MODEL.stone2, count: 1, colour: [0.55, 0.45, 0.4] });
  });
}

// ---- sum2 summons: 223 Explosion, 224 Requiem, 225 Pollution (SummonSystem.cpp CastSummonSkill) ------

/** The book's tier: `Weapon[1].Level` >= 11 is 2, >= 7 is 1, else 0 (SummonSystem.cpp:128-135). */
function bookTier(e: Entity): number {
  const lvl = weaponsOf(e)?.leftHand?.lvl ?? 0;
  return lvl >= 11 ? 2 : lvl >= 7 ? 1 : 0;
}

/** The facing yaw that walks from `from` to `to` (the inverse of `forwardOf`). */
const yawToward = (from: Vector3, to: Vector3): number => Math.atan2(to.x - from.x, -(to.z - from.z));

/** CreateCastingEffect's Lights: BITMAP_MAGIC sub9, CASTING_EFFECT1 / 11 / 111, 2 / 22 / 222 and 4 (SummonSystem.cpp:200-272). */
interface SummonCast {
  impact: RGB;
  outer: RGB;
  inner: RGB;
  burst: RGB;
}

const CAST_EXPLOSION: SummonCast = { impact: [1, 0.6, 0.4], outer: [1, 0.5, 0], inner: [1, 0.5, 0], burst: [1, 0.5, 0.8] };
const CAST_REQUIEM: SummonCast = { impact: [0.7, 0.7, 1], outer: [0, 0.7, 1], inner: [0, 0, 1], burst: [0.8, 0.5, 1] };
const CAST_POLLUTION: SummonCast = { impact: [0.6, 0.6, 0.9], outer: [0.6, 0.3, 0.9], inner: [0.8, 0.1, 0.6], burst: [0.9, 0.1, 1] };

/** BITMAP_MAGIC sub10's Alpha at tick `n`: +0.05 to 1, then -0.03 a tick from LT 20 (MoveHandlers.cpp:1386-1390). */
const castPoolAlpha = (n: number): number => (n < 24 ? Math.min(1, 0.05 * n) : 1 - 0.03 * (n - 24));
/** Ticks each of sub10's five flare01 layers is drawn: layer i drops out below LT 3i (ZzzEffect.cpp:9759-9771). */
const CAST_POOL_LAYERS = [44, 41, 38, 35, 32];

/**
 * CreateCastingEffect at the caster's feet (SummonSystem.cpp:200-272). BITMAP_MAGIC sub10: flare01 on
 * the terrain, 12 tiles, subtractive white, up to five layers deep (LT 44, ZzzEffect.cpp:1163-1168,
 * :9759-9771). Sub9: empact01 at 2.4 and 2.88 tiles in the first Light, turning -8 and +4 deg a tick,
 * full from the start and fading over the last 20 of its 40 ticks (:1157-1162, :9746-9752,
 * MoveHandlers.cpp:1373-1380). The CASTING_EFFECT models: 1 / 11 / 111 and 2 / 22 / 222 at Scale 0.9
 * (the `if (o->SubType = 0)` typo keeps the default), BlendMeshLight +0.05 a tick to 0.5 and -0.03 a
 * tick from LT 20, turning 3 deg a tick; 4 at LT 25 growing 0.6 a tick, up to 0.25 over 5 ticks and
 * dark by tick 13 (ZzzEffect.cpp:759-782, MoveHandlers.cpp:1133-1165). All lit terrain + Light.
 */
const summonCast = (k: SummonCast): Step => (_at, c) => {
  if (entityGone(c.caster)) return;
  const feet = entityPos(c.caster, 0, new Vector3());
  const yaw = entityYaw(c.caster);
  for (const life of CAST_POOL_LAYERS) {
    ring({ texture: TEX.flare, colour: RGBS.white, scale: 12, seconds: ticks(life), blend: 'subtract', spinFrom: (-yaw * 180) / Math.PI, alphaAt: p => castPoolAlpha(p * life) })(feet, c);
  }
  ring({ texture: TEX.empact, colour: k.impact, scale: 2.4, seconds: ticks(40), spin: -8 * 25, alphaAt: p => Math.min(1, (1 - p) * 2) })(feet, c);
  ring({ texture: TEX.empact, colour: k.impact, scale: 2.88, seconds: ticks(40), spin: 4 * 25, alphaAt: p => Math.min(1, (1 - p) * 2) })(feet, c);
  const outer = bodyLight(feet, k.outer);
  const inner = bodyLight(feet, k.inner);
  const circles: [string, RGB, number][] = [
    [MODEL.suhwanzin1, outer, -1],
    [MODEL.suhwanzin11, outer, 1],
    [MODEL.suhwanzin111, outer, -1],
    [MODEL.suhwanzin2, inner, 1],
    [MODEL.suhwanzin22, inner, -1],
    [MODEL.suhwanzin222, inner, 1],
  ];
  for (const [m, colour, turn] of circles) {
    effects.spawn('model', c.scene, feet, { model: m, seconds: ticks(37), scale: 0.9, colour, alpha: 0.5, fadeIn: 10 / 37, fadeTail: 17 / 37, spin: turn * degPerTick(3), yaw });
  }
  effects.spawn('model', c.scene, feet, { model: MODEL.suhwanzin4, seconds: ticks(13), scale: 1, grow: 1 + 0.6 * 13, colour: bodyLight(feet, k.burst), alpha: 0.25, fadeIn: 5 / 13, fadeTail: 8 / 13, yaw });
};

/** MODEL_SUMMONER_SUMMON_SAHAMUTT's Scale by book tier (ZzzEffect.cpp:783-795). */
const SAHAMUTT_SCALE = [0.35, 0.5, 0.7];
/** The bones its fire comes off, three FIRE_CURSEDLICH sub2 each a tick (MoveHandlers.cpp:1247-1258). */
const SAHAMUTT_FIRE_BONES = [13, 23, 39, 49, 3, 4, 5, 61];
/**
 * FIRE_CURSEDLICH sub2 (firehik02, 64 px): LT 8..19, Scale (0.2..0.49) x 5 / 4 / 3 shrinking 0.04..0.12 a
 * tick, rising 3.75..7.25 cm a tick, in `Alpha x 0.3` grey (ZzzEffectParticle.cpp:303-309, :4331-4336).
 * The colour is the peak Alpha's; the emission count follows the Alpha instead of each card's light.
 */
const SAHAMUTT_FIRE: ParticleRecipe = {
  texture: TEX.fireCursedLich,
  colour: [0.18, 0.18, 0.18],
  size: 0.9,
  sizeJitter: 0.55,
  life: ticks(19),
  lifeJitter: 0.58,
  box: [0.04, 0.04, 0.04],
  dir1: [0, 1, 0],
  dir2: [0, 1, 0],
  power: perTick(7.25),
  powerJitter: 0.48,
  endScale: 0.35,
  fade: [
    [0, 1],
    [0.85, 1],
    [1, 0],
  ],
  capacity: 640,
};
/** CreateBomb3 by tier (ZzzEffect.cpp:6373-6431): cards a tick, the chance of each, the spread and the height range, cm. */
const SAHAMUTT_BOMBS = [
  { cards: 1, chance: 1 / 3, spread: 15, low: 30, high: 110 },
  { cards: 1, chance: 4 / 5, spread: 40, low: 30, high: 150 },
  { cards: 2, chance: 9 / 10, spread: 75, low: 30, high: 160 },
];
/** BITMAP_SUMMON_SAHAMUTT_EXPLOSION: loungexflow's 4x4 cells, one a tick over its 16 ticks (ZzzEffectParticle.cpp:4272). */
const SAHAMUTT_BLAST_CELLS: SheetCells = { w: 64, h: 64, count: 16 };

/**
 * One CreateBomb3 at the Sahamutt's feet: up to two loungexflow cards (Width 256 cm x 0.15 x rand() % 10),
 * and with them a Magic_Ground2 flash in (1, 0.5, 0.2) (LT 10, Scale 1.05..1.08 growing 0.1 a tick,
 * light x 0.9 a tick, ZzzEffectParticle.cpp:928-933, :4138-4144) and five BITMAP_SPARK sub2. Its three
 * stones are Scale 0 and draw nothing. The original makes the flash and sparks even on a tick with no
 * card, at an unset `vBombPos`; here they come only with a card.
 */
function sahamuttBomb(c: SkillContext, at: Vector3, tier: number): void {
  const b = SAHAMUTT_BOMBS[tier];
  let last: Vector3 | null = null;
  for (let i = 0; i < b.cards; i++) {
    if (Math.random() >= b.chance) break;
    const p = new Vector3(at.x + cm(randInt(b.spread * 2) - b.spread), at.y + cm(b.low + randInt(b.high - b.low)), at.z + cm(randInt(b.spread * 2) - b.spread));
    last = p;
    const scale = 0.15 * randInt(10);
    if (scale > 0) effects.spawn('sprite', c.scene, p, { texture: TEX.sahamuttBlast, cells: SAHAMUTT_BLAST_CELLS, size: cm(256) * scale, seconds: ticks(16), fadeTail: 0 });
  }
  if (!last) return;
  effects.spawn('sprite', c.scene, last, { texture: TEX.magicGround2, colour: [1, 0.5, 0.2], size: cm(128) * 1.064, scaleRate: perTick(12.8), decay: 0.9, seconds: ticks(10), fadeTail: 0 });
  particles({ recipe: BOMB_SPARKS, count: 5 })(last, c);
}

// Enhanced and Ultra: the summons throw the light of their art and gain embers, soot and ground contact.
// Classic draws none of this.

/** An `effectLight` whose strength follows `level()` (a summon's Alpha, 0..1), riding `follow`. */
function levelLight(scene: Scene, colour: RGB, extent: number, seconds: number, at: Vector3, follow: PointSource, level: () => number, extra?: Partial<LightRecipe>): LightSource {
  const peak = Math.max(colour[0], colour[1], colour[2], 1e-3);
  const r = colour[0] / peak;
  const g = colour[1] / peak;
  const b = colour[2] / peak;
  const color = (out: { r: number; g: number; b: number }): { r: number; g: number; b: number } => {
    const k = Math.max(0, Math.min(1, level()));
    out.r = r * k;
    out.g = g * k;
    out.b = b * k;
    return out;
  };
  return curseLight(scene, colour, extent, seconds, at, follow, { ...extra, color });
}

/** The casting circle's light (the empact rings are 2.9 tiles across) and motes lifting off it. */
const summonCastGrace = (k: SummonCast): Step => (_at, c) => {
  if (entityGone(c.caster)) return;
  const feet = entityPos(c.caster, 0.05, new Vector3());
  effects.spawn('particles', c.scene, feet, { recipe: risingEmbersFor(k.outer, 1.3), rate: 24, seconds: ticks(30), height: 0.1 });
  curseLight(c.scene, k.outer, 1.5, ticks(40), feet, undefined, { attack: ticks(8), release: ticks(20), heightOffset: 0.5, floorGain: 0.35 });
};

const SAHAMUTT_TINT: RGB = [1, 0.45, 0.15];
/** The bone fire with its grey pulled to orange at a little less luminance: the grey washed to pale peach under the tone curve. */
const SAHAMUTT_FIRE_GRADED: ParticleRecipe = { ...SAHAMUTT_FIRE, colour: [0.24, 0.13, 0.05] };
/** Embers shed by the running Sahamutt. */
const SAHAMUTT_EMBERS: ParticleRecipe = {
  texture: TEX.flare,
  colour: [1, 0.55, 0.2],
  colourEnd: [0.6, 0.12, 0.02],
  size: 0.16,
  sizeJitter: 0.5,
  life: 0.7,
  lifeJitter: 0.4,
  box: [0.3, 0.3, 0.3],
  dir1: [-0.4, 0.6, -0.4],
  dir2: [0.4, 1, 0.4],
  power: 1.2,
  powerJitter: 0.5,
  gravity: 0.6,
  endScale: 0.3,
  capacity: 160,
};
/** Soot rolling up off the blasts, drawn as coverage. */
const SAHAMUTT_SOOT: ParticleRecipe = {
  texture: TEX.smoke,
  colour: [0.5, 0.5, 0.5],
  size: 1.1,
  sizeJitter: 0.3,
  life: 1.6,
  lifeJitter: 0.3,
  box: [0.5, 0.3, 0.5],
  dir1: [-0.15, 1, -0.15],
  dir2: [0.15, 1, 0.15],
  power: 0.9,
  spin: 0.8,
  endScale: 2.4,
  fade: [
    [0, 0],
    [0.2, 0.8],
    [1, 0],
  ],
  blend: 'dark',
  capacity: 96,
};

/** The Sahamutt's own light (its fire, at its Alpha) and the embers it sheds while it runs. */
function sahamuttGrace(c: SkillContext, b: SummonBody, gone: () => boolean, tier: number): void {
  const ride: PointSource = out => out.set(b.at.x, b.at.y + 0.5, b.at.z);
  effects.spawn('particles', c.scene, b.at, { recipe: SAHAMUTT_EMBERS, rate: 40, seconds: ticks(32), follow: ride, until: gone, rateScale: () => b.alpha / 0.6 });
  levelLight(c.scene, SAHAMUTT_TINT, SAHAMUTT_SCALE[tier] * 2, ticks(34), ride(new Vector3()), ride, () => b.alpha / 0.6, { release: ticks(4) });
}

/** The blasts' light for their 32 ticks, a glow on the ground under them and soot rolling up. */
function sahamuttBlastGrace(c: SkillContext, at: Vector3, tier: number): void {
  const p = at.clone();
  const extent = 1.2 + 0.3 * tier;
  effects.spawn('sprite', c.scene, p, { texture: TEX.flare, colour: scaleRGB(SAHAMUTT_TINT, 0.25), size: 2 + 0.6 * tier, seconds: ticks(40), fadeIn: 0.1, fadeTail: 0.5, flat: true });
  effects.spawn('particles', c.scene, p, { recipe: SAHAMUTT_SOOT, rate: 10 + 4 * tier, seconds: ticks(32), height: 0.6 });
  curseLight(c.scene, [1, 0.55, 0.2], extent, ticks(40), p, undefined, { attack: ticks(2), release: ticks(10), heightOffset: 0.8, flicker: { min: 0.75, max: 1.1, steps: 4 } });
}

/**
 * 223 Explosion (SummonSystem.cpp:136-155, MoveHandlers.cpp:1168-1261): MODEL_SUMMONER_SUMMON_SAHAMUTT
 * (LT 80) starts 1.5..4.5 tiles off the caster on each axis and runs on the terrain at the point:
 * action 0 at 0.5 keys a tick while its Alpha climbs to 0.3 (6 ticks), then action 1: Alpha +0.05 while
 * the frame is under 3, the run (Distance / 13 a tick over frames 4..10, / 45 over 10..12), and from
 * frame 11 (tick 28) Alpha -0.3 a tick and a CreateBomb3 every tick until LT 20, with explosion03 on
 * half of them. Drawn textured plus the RENDER_BRIGHT | CHROME7 pass, both at Alpha (ZzzObject.cpp:1698-1702).
 */
const sahamuttOf = (graded: boolean): Step => (at, c) => {
  if (entityGone(c.caster)) return;
  const tier = bookTier(c.caster);
  const world = storeRef().world;
  const start = entityPos(c.caster, 0, new Vector3());
  start.x += Math.random() < 0.5 ? cm(randInt(300) + 150) : -cm(randInt(250) + 150);
  start.z += Math.random() < 0.5 ? cm(randInt(300) + 150) : -cm(randInt(250) + 150);
  start.y = world?.getTerrainHeight(start.x, start.z) ?? at.y;
  const dx = at.x - start.x;
  const dz = at.z - start.z;
  const bone = new Vector3();
  let action = 0;
  let done = 0;
  let lit = false;
  const beast = effects.spawn('summon', c.scene, start, {
    model: MODEL.summonSahamutt,
    seconds: ticks(80),
    scale: SAHAMUTT_SCALE[tier],
    yaw: yawToward(start, at),
    alpha: 0,
    meshes: [{ draw: 'both' }, { draw: 'both' }],
    clip: 0,
    keysPerTick: 0.5,
    drive: (b, t) => {
      const u = t - 6;
      if (u >= 0 && action === 0) {
        action = 1;
        b.play(1, 0.5, false, 12);
      }
      b.alpha = u < 0 ? 0.05 * t : u < 6 ? 0.3 + 0.05 * u : u < 22 ? 0.6 : Math.max(0, 0.6 - 0.3 * (u - 22));
      const f = u < 8 ? 0 : u < 19 ? (u - 8) / 13 : 11 / 13 + (Math.min(u, 23) - 19) / 45;
      b.at.x = start.x + dx * f;
      b.at.z = start.z + dz * f;
      b.at.y = world?.getTerrainHeight(b.at.x, b.at.z) ?? at.y;
      if (graded && !lit) {
        lit = true;
        sahamuttGrace(c, b, () => !beast.alive, tier);
      }
      for (; done < Math.floor(t); done++) {
        const tick = done + 1;
        if (graded && tick === 28) sahamuttBlastGrace(c, b.at, tier);
        if (b.alpha > 0 && b.loaded) {
          for (const i of SAHAMUTT_FIRE_BONES) {
            const n = 5 * b.alpha;
            const count = Math.floor(n) + (Math.random() < n % 1 ? 1 : 0);
            if (count > 0 && b.bone(i, bone)) emitBurst(c.scene, graded ? SAHAMUTT_FIRE_GRADED : SAHAMUTT_FIRE, bone, count);
          }
        }
        if (tick >= 28 && tick <= 60) {
          sahamuttBomb(c, b.at, tier);
          if (Math.random() < 0.5) playCombat('Sound/SE_Ch_summoner_skill05_explosion03', b.at);
        }
      }
    },
  });
};

/** Neil's light: his white body and the red blade glow. */
const NEIL_TINT: RGB = [1, 0.2, 0.25];
/** The knives and ground rings on the point: white meshes with red ones. */
const NEIL_GROUND_TINT: RGB = [1, 0.45, 0.5];
/** Red chips thrown off the point as the knives land. */
const NEIL_SPARKS: ParticleRecipe = {
  texture: TEX.spark2,
  colour: [1, 0.35, 0.35],
  colourEnd: [0.7, 0, 0.05],
  size: 0.16,
  life: 0.5,
  lifeJitter: 0.3,
  power: 3.2,
  powerJitter: 0.4,
  gravity: -5,
  dir1: [-0.7, 0.4, -0.7],
  dir2: [0.7, 1, 0.7],
  spin: 6,
  capacity: 96,
};

/** The knives land (tick 23): a red flash on the point and chips thrown off it. */
function neilKnivesGrace(c: SkillContext, point: Vector3): void {
  effects.spawn('sprite', c.scene, point, { texture: TEX.flare, colour: [1, 0.25, 0.3], size: 1.8, seconds: ticks(8), fadeTail: 0.8, height: 0.6 });
  particles({ recipe: NEIL_SPARKS, count: 18 })(new Vector3(point.x, point.y + 0.4, point.z), c);
}

/** The ground rings (tick 29, 50 ticks): their light, a red glow under them and embers rising off them. */
function neilGroundGrace(c: SkillContext, point: Vector3, tier: number): void {
  const at = new Vector3(point.x, point.y + 0.05, point.z);
  effects.spawn('sprite', c.scene, at, { texture: TEX.flare, colour: [0.22, 0.03, 0.05], size: 2.6 + 0.4 * tier, seconds: ticks(50), fadeIn: 0.1, fadeTail: 0.4, flat: true });
  effects.spawn('particles', c.scene, at, { recipe: risingEmbersFor([1, 0.15, 0.2], 1.3), rate: 26, seconds: ticks(36), height: 0.1 });
  curseLight(c.scene, NEIL_GROUND_TINT, 1.5 + 0.3 * tier, ticks(50), at, undefined, { attack: ticks(4), release: ticks(20), heightOffset: 0.6, floorGain: 0.5 });
}

/** The nine bones Neil's red flare01 sprites sit on; 51 and 59 are also the blade blur's ends (ZzzObject.cpp:1719-1750). */
const NEIL_GLOW_BONES = [51, 52, 53, 54, 55, 56, 57, 58, 59];
const NEIL_KNIVES = [MODEL.neilKnife1, MODEL.neilKnife2, MODEL.neilKnife3];
const NEIL_GROUNDS = [MODEL.neilGround1, MODEL.neilGround2, MODEL.neilGround3];

/**
 * 224 Requiem (SummonSystem.cpp:158-174, ZzzEffect.cpp:797-806, MoveHandlers.cpp:1263-1303):
 * MODEL_SUMMONER_SUMMON_NEIL one tile before the caster, 10 cm up, LT 80, action 0 once at 0.35 keys a
 * tick, Alpha +0.04 a tick to 0.72 and -0.05 from LT 20. Meshes 0 / 2 bright while Alpha < 0.7 and
 * textured from there, mesh 1 bright red; nine red flare01 on bones 51-59 and a red blur from bone 51 to 59
 * through frames 0-10 (ZzzObject.cpp:1703-1753). Frame 8 (tick 23): NIFE1 (+2 at +7, +3 at +11) on the
 * point, LT 50, mesh 0 textured and mesh 1 bright red (EffectBehaviors.cpp:97-103). Frame 10 (tick 29):
 * GROUND1 60 cm before Neil and GROUND1 (+2, +3) on the point, LT 50, Alpha +0.3 a tick, both meshes
 * bright, mesh 1's U running -1 a second (ZzzObject.cpp:1761-1765), and requiem02.
 */
const requiemOf = (graded: boolean): Step => (at, c) => {
  if (entityGone(c.caster)) return;
  const tier = bookTier(c.caster);
  const yaw = entityYaw(c.caster);
  const f = forwardOf(yaw);
  const home = entityPos(c.caster, cm(10), new Vector3());
  home.x += f.x;
  home.z += f.z;
  const point = at.clone();
  let glows = false;
  let knives = false;
  let grounds = false;
  const neil = effects.spawn('summon', c.scene, home, {
    model: MODEL.summonNeil,
    seconds: ticks(80),
    yaw,
    alpha: 0,
    meshes: [{ draw: 'add' }, { draw: 'add', colour: [1, 0, 0] }, { draw: 'add' }],
    keysPerTick: 0.35,
    loop: false,
    drive: (b, t) => {
      b.alpha = t < 60 ? Math.min(0.72, 0.04 * t) : 0.72 - 0.05 * (t - 60);
      const d = b.alpha < 0.7 ? 'add' : 'alpha';
      b.draw(0, d);
      b.draw(2, d);
      if (!glows && b.loaded) {
        glows = true;
        const gone = (): boolean => !neil.alive;
        const on = (n: number): PointSource => out => (b.bone(n, out) ? out : out.copyFrom(b.at));
        for (const n of NEIL_GLOW_BONES) {
          effects.spawn('sprite', c.scene, b.at, { texture: TEX.flare, colour: [1, 0, 0], size: cm(64), seconds: ticks(80 - t), fadeTail: 0, follow: on(n), until: gone });
        }
        if (t < 28) effects.spawn('blur', c.scene, b.at, { follow: on(59), base: on(51), colour: [1, 0, 0], texture: TEX.motionBlurR, seconds: ticks(28.6 - t), until: gone });
        if (graded) levelLight(c.scene, NEIL_TINT, 1.2, ticks(80 - t), b.at.clone(), on(55), () => b.alpha / 0.72, { release: ticks(4), heightOffset: 0.6, floorGain: 0.35 });
      }
      if (!knives && t >= 23) {
        knives = true;
        if (graded) neilKnivesGrace(c, point);
        for (let i = 0; i <= tier; i++) {
          effects.spawn('summon', c.scene, point, {
            model: NEIL_KNIVES[i],
            seconds: ticks(50),
            yaw,
            meshes: [{ draw: 'alpha' }, { draw: 'add', colour: [1, 0, 0] }],
            loop: false,
            drive: (k, kt) => {
              k.alpha = kt < 30 ? 1 : 1 - 0.05 * (kt - 30);
            },
          });
        }
      }
      if (!grounds && t >= 29) {
        grounds = true;
        const ground = (m: string, p: Vector3): void => {
          effects.spawn('summon', c.scene, p, {
            model: m,
            seconds: ticks(50),
            yaw,
            alpha: 0,
            meshes: [{ draw: 'add' }, { draw: 'add', scrollU: -1 }],
            drive: (g, gt) => {
              g.alpha = gt < 30 ? Math.min(1.2, 0.3 * gt) : 1.2 - 0.05 * (gt - 30);
            },
          });
        };
        ground(MODEL.neilGround1, new Vector3(b.at.x + f.x * cm(60), b.at.y, b.at.z + f.z * cm(60)));
        for (let i = 0; i <= tier; i++) ground(NEIL_GROUNDS[i], point);
        playCombat('Sound/SE_Ch_summoner_skill06_requiem02', point);
        if (graded) neilGroundGrace(c, point, tier);
      }
    },
  });
};

/** JOINT_ENERGY sub48-53 ride these Lagul bones (ZzzEffectJoint.cpp:3161-3196); the blue shiny05 sit on 54-59 (ZzzEffect.cpp:8927-8936). */
const LAGUL_TRAIL_BONES = [24, 28, 32, 44, 48, 52];
const LAGUL_SHINY_BONES = [54, 55, 56, 57, 58, 59];
/** Spirit ribbons by book tier (SummonSystem.cpp:186-192) and the controller's odds a tick (MoveHandlers.cpp:1310). */
const LAGUL_RIBBONS = [1, 2, 4];
const LAGUL_ODDS = [5, 4, 3];

/**
 * BITMAP_SMOKE sub57 (smoke01, 64 px): LT 32, Scale `s x (1.48..1.79)` growing 0.05 a tick, rising on a
 * gravity that gains 0.1 cm a tick (53 cm over its life), light (0.5, 0.1, 0.8) x LT / 32 whatever it was
 * made with (ZzzEffectParticle.cpp:1355-1359, :5753-5758).
 */
function pollutionSmoke(c: SkillContext, p: Vector3, s: number): void {
  effects.spawn('sprite', c.scene, p, { texture: TEX.smoke, colour: [0.5, 0.1, 0.8], size: cm(64) * s * (1.48 + randInt(32) * 0.01), scaleRate: perTick(3.2), rise: cm(53) / ticks(32), seconds: ticks(32), fadeTail: 1 });
}
/**
 * BITMAP_TWINTAIL_WATER sub1 (water.jpg, 32 px): within 40 cm and 0..80 cm up, LT 20..29, Scale 0.5..0.81
 * shrinking 0.013 a tick, rising 2..2.9 cm a tick, light x 1/1.02 a tick (ZzzEffectParticle.cpp:1127-1143, :5255-5270).
 */
function pollutionDrop(c: SkillContext, p: Vector3, colour: RGB): void {
  const at = new Vector3(p.x + cm(randInt(80) - 40), p.y + cm(randInt(80)), p.z + cm(randInt(80) - 40));
  effects.spawn('sprite', c.scene, at, { texture: TEX.water, colour, size: cm(32) * (0.5 + randInt(32) * 0.01), scaleRate: -perTick(32 * 0.013), rise: perTick(2 + randInt(10) * 0.1), decay: 1 / 1.02, seconds: ticks(20 + randInt(10)), fadeTail: 0 });
}

/** The Lagul's light: its blue shiny05 and laser trails. */
const LAGUL_TINT: RGB = [0.5, 0.55, 1];
/** The cloud field's violet (the clouds.jpg decals and smoke). */
const POLLUTION_TINT: RGB = [0.6, 0.12, 1];
/** Violet motes drifting up out of the cloud field. */
const POLLUTION_MOTES: ParticleRecipe = {
  texture: TEX.flare,
  colour: [0.6, 0.2, 1],
  size: 0.22,
  sizeJitter: 0.5,
  life: 1.8,
  lifeJitter: 0.4,
  box: [2.2, 0.15, 2.2],
  dir1: [-0.1, 0.3, -0.1],
  dir2: [0.1, 0.7, 0.1],
  power: 0.5,
  endScale: 0.4,
  fade: [
    [0, 0],
    [0.25, 1],
    [0.7, 0.6],
    [1, 0],
  ],
  capacity: 128,
};

/** The cloud field's light for its 160 ticks, flickering with the decals, a violet pool under it and motes rising. */
function pollutionGrace(c: SkillContext, point: Vector3): void {
  const at = new Vector3(point.x, point.y + 0.05, point.z);
  effects.spawn('sprite', c.scene, at, { texture: TEX.flare, colour: scaleRGB(POLLUTION_TINT, 0.12), size: 5, seconds: ticks(160), fadeIn: 0.1, fadeTail: 0.2, flat: true });
  effects.spawn('particles', c.scene, at, { recipe: POLLUTION_MOTES, rate: 20, seconds: ticks(150), height: 0.1 });
  curseLight(c.scene, POLLUTION_TINT, 2.5, ticks(160), at, undefined, { attack: ticks(15), release: ticks(30), heightOffset: 0.8, floorGain: 0.25, flicker: { min: 0.8, max: 1.05, steps: 4 } });
}

/**
 * 225 Pollution (SummonSystem.cpp:175-195). At the point for 160 ticks, a controller that on one tick in
 * 5 / 4 / 3 (book tier) drops a violet smoke01 puff (Scale 3.5) within 2.5 tiles, and within 2 tiles a
 * clouds.jpg decal (2 tiles growing 0.03 a tick, LT 60, (0.6, 0.1, 1) x 1/1.05 a tick, flickering 0.8..1.1)
 * with a water drop (MoveHandlers.cpp:1306-1330, ZzzEffect.cpp:1137-1143, :9902-9907, MoveHandlers.cpp:1964-1974).
 * And 1 / 2 / 4 JOINT_SPIRIT sub24 (width 100, JointSpirit01, 40 tails, 10 cm a tick, LT 160) from 1.5
 * tiles round the point at world headings 90 deg apart, humming round the point 80 cm up (5 deg a tick
 * and damped +-3.2 / +-12.8 deg kicks), (0.7, 0.7, 0.9) in over 16 ticks and out over 30
 * (ZzzEffectJoint.cpp:903-924, :4138-4170). Each carries a MODEL_SUMMONER_SUMMON_LAGUL at Scale 100 / 70:
 * meshes 0 / 1 bright in terrain + (0, 0, 0.1), mesh 2 not drawn, Alpha 0 -> 0.75 over 15 ticks and
 * LT / 40 over the last 30 (MoveHandlers.cpp:1332-1339, ZzzObject.cpp:1767-1771); six blue shiny05 on bones
 * 54-59, a violet smoke (Scale 2) and a water drop off a random bone on one tick in five, and six
 * JointLaser01 trails (width 10, 3 tails) on bones 24-52 (ZzzEffect.cpp:808-827, :8922-8945). The width-20
 * twin of each ribbon never gets a Lagul (20 / 70 < 0.9) and dies on its first tick, so it is not drawn.
 */
const pollutionOf = (graded: boolean): Step => (at, c) => {
  if (entityGone(c.caster)) return;
  const tier = bookTier(c.caster);
  const point = at.clone();
  const odds = LAGUL_ODDS[tier];
  if (graded) pollutionGrace(c, point);
  repeat(160, TICK, (_p, cc) => {
    if (randInt(odds) !== 0) return;
    pollutionSmoke(cc, new Vector3(point.x + cm(randInt(500) - 250), point.y, point.z + cm(randInt(500) - 250)), 3.5);
    const spot = new Vector3(point.x + cm(randInt(400) - 200), point.y, point.z + cm(randInt(400) - 200));
    ring({ texture: TEX.cloud, colour: [0.6, 0.1, 1], scale: 2, grow: (2 + 0.03 * 60) / 2, seconds: ticks(60), spinFrom: randInt(360), alphaAt: p => 1.05 ** (-60 * p) * (0.8 + randInt(4) * 0.1) })(spot, cc);
    pollutionDrop(cc, spot, [0.6, 0.1, 1]);
  })(point, c);

  const seek = fixedPoint(new Vector3(point.x, point.y + cm(80), point.z));
  const lagulLight = bodyLight(point, [0, 0, 0.1]);
  for (let i = 0; i < LAGUL_RIBBONS[tier]; i++) {
    const start = new Vector3(point.x + cm(randInt(300) - 150), point.y, point.z + cm(randInt(300) - 150));
    const head = start.clone();
    const heading = new Vector3(Math.sin(rad(i * 90)), 0, Math.cos(rad(i * 90)));
    effects.spawn('joint', c.scene, start, {
      velocity: perTick(10),
      heading,
      steer: { seek, seekRate: rad(5), wander: { pitch: rad(3.2), yaw: rad(12.8) } },
      maxTails: 40,
      width: 1,
      texture: TEX.jointSpirit,
      colour: [0.7, 0.7, 0.9],
      seconds: ticks(160),
      fadeIn: 16 / 160,
      fadeTail: 30 / 160,
      track: h => head.copyFrom(h),
    });
    const prev = start.clone();
    const bone = new Vector3();
    let rigged = false;
    let done = 0;
    let body: SummonBody | null = null;
    if (graded) levelLight(c.scene, LAGUL_TINT, 0.9, ticks(160), head.clone(), out => out.copyFrom(head), () => (body ? body.alpha / 0.75 : 0), { release: ticks(4) });
    const lagul = effects.spawn('summon', c.scene, start, {
      model: MODEL.summonLagul,
      seconds: ticks(160),
      scale: 100 / 70,
      alpha: 0,
      meshes: [{ draw: 'add', colour: lagulLight }, { draw: 'add', colour: lagulLight }, { draw: 'hide' }],
      drive: (b, t) => {
        b.alpha = t <= 15 ? t / 20 : t < 130 ? 0.75 : (160 - t) / 40;
        body = b;
        b.at.copyFrom(head);
        if ((head.x - prev.x) ** 2 + (head.z - prev.z) ** 2 > 1e-8) b.yaw = yawToward(prev, head);
        prev.copyFrom(head);
        if (!b.loaded) return;
        if (!rigged) {
          rigged = true;
          const gone = (): boolean => !lagul.alive;
          const left = ticks(160 - t);
          const on = (n: number): PointSource => out => (b.bone(n, out) ? out : out.copyFrom(b.at));
          for (const n of LAGUL_SHINY_BONES) {
            effects.spawn('sprite', c.scene, b.at, { texture: TEX.shiny5, colour: [0.2, 0.3, 1], size: cm(64) * (100 / 70) * 0.3, seconds: left, fadeTail: 0, follow: on(n), until: gone });
          }
          for (const n of LAGUL_TRAIL_BONES) {
            effects.spawn('joint', c.scene, b.at, { head: on(n), maxTails: 3, width: cm(10), texture: TEX.jointLaser, colour: [0.5, 0.5, 0.9], seconds: left, fadeTail: 0, until: gone });
          }
        }
        for (; done < Math.floor(t); done++) {
          if (randInt(5) !== 0 || !b.bone(randInt(b.boneCount), bone)) continue;
          pollutionSmoke(c, bone, 2);
          pollutionDrop(c, bone, [0.7, 0.7, 1]);
        }
      },
    });
  }
};

export const summonerSkills: Partial<Record<number, SkillVisual>> = {
  // 214 Drain Life: MODEL_ALICE_DRAIN_LIFE at AttackTime 15 - red glows, ghost streaks from behind the caster, a
  // siphon off every other target bone homing back (drainLife).
  214: { impact: drainLife, enhanced: { impact: drainLifeStep(true) } },
  // 215 Chain Lightning: the hand crackle while the ground clip plays and the wav again at AttackTime 15; the
  // arcs come with the BF 0A hops (playChainLightningHop).
  215: { cast: seq(chainHands, chainSoundAgain), enhanced: { cast: seq(chainHandsLit, chainSoundAgain) } },
  // 216 Lightning Orb: the forearm crackle, then MODEL_LIGHTNING_ORB at AttackTime 15 (lightningOrb).
  216: { cast: orbArm, impact: lightningOrb, enhanced: { cast: orbArmLit, impact: lightningOrbStep(true) } },
  // 217 Thorns (Damage Reflection): the SLEEP-clip hand in (0.8,0.5,0.2), then 14 ticks after the reply the
  // circle at the caster and the ALICE_BUFFSKILL rings on the target, or on the caster without one (aliceCurse).
  217: {
    cast: summonerHand(CURSE_HAND_THORNS),
    impact: onCurseLanding(aliceCurse(ALICE_THORNS)),
    enhanced: { cast: seq(summonerHand(CURSE_HAND_THORNS), curseHandLight(CURSE_HAND_THORNS)), impact: onCurseLanding(seq(aliceCurse(ALICE_THORNS, true), aliceGrace(ALICE_THORNS))) },
  },
  // 219 Sleep (454 Str): the violet hand FX while the clip plays; 14 ticks after the reply the violet
  // circle at the caster and the ALICE rings, flares and homing streaks on the target (aliceCurse).
  219: {
    cast: summonerHand(CURSE_HAND_SLEEP),
    impact: onCurseLanding(aliceCurse(ALICE_SLEEP)),
    enhanced: { cast: seq(summonerHand(CURSE_HAND_SLEEP), curseHandLight(CURSE_HAND_SLEEP)), impact: onCurseLanding(seq(aliceCurse(ALICE_SLEEP), aliceGrace(ALICE_SLEEP))) },
  },
  // 220 Blind (OpenMU's 461 / 463): Sleep's construction drawn entirely subtractive - black smoke at the
  // hand, a black disc spreading under the caster, a black imploding vortex on the target.
  220: {
    cast: summonerHand(CURSE_HAND_BLIND),
    impact: onCurseLanding(aliceCurse(ALICE_BLIND)),
    enhanced: { impact: onCurseLanding(seq(aliceCurse(ALICE_BLIND), aliceGrace(ALICE_BLIND))) },
  },
  // 218 Berserker (469 / 470 / 472): the hand in (1,0.1,0.2), then 14 ticks after the reply the circle and the
  // rings on the caster in a violet glow, and the wav again (aliceCurse).
  218: {
    cast: summonerHand(CURSE_HAND_BERSERKER),
    impact: onCurseLanding(seq(aliceCurse(ALICE_BERSERKER), berserkerWav)),
    enhanced: {
      cast: seq(summonerHand(CURSE_HAND_BERSERKER), curseHandLight(CURSE_HAND_BERSERKER)),
      impact: onCurseLanding(seq(aliceCurse(ALICE_BERSERKER, true), aliceGrace(ALICE_BERSERKER), berserkerWav)),
    },
  },
  // 221 Weakness (459 Str) / 222 Enervation (Innovation, 460 Str): the hand FX, then 14 ticks later at the
  // caster's feet the ZIN circles and ripples, the three Suhwanzin circles and the glitter rain, and the sound.
  221: {
    cast: summonerHand(CURSE_HAND_WEAKNESS),
    impact: onCurseLanding(zinCurse(ZIN_WEAKNESS)),
    enhanced: { cast: seq(summonerHand(CURSE_HAND_WEAKNESS), curseHandLight(CURSE_HAND_WEAKNESS)), impact: onCurseLanding(seq(zinCurse(ZIN_WEAKNESS), zinGrace(ZIN_WEAKNESS))) },
  },
  222: {
    cast: summonerHand(CURSE_HAND_ENERVATION),
    impact: onCurseLanding(zinCurse(ZIN_ENERVATION)),
    enhanced: { cast: seq(summonerHand(CURSE_HAND_ENERVATION), curseHandLight(CURSE_HAND_ENERVATION)), impact: onCurseLanding(seq(zinCurse(ZIN_ENERVATION), zinGrace(ZIN_ENERVATION))) },
  },
  // 223 Explosion: the casting circle at the caster, then the Sahamutt runs from beside the caster to the
  // point, burning, and blasts it for 32 ticks (summonCast, sahamutt). The graded tiers also scorch the ground.
  223: {
    cast: summonCast(CAST_EXPLOSION),
    area: sahamuttOf(false),
    enhanced: { cast: seq(summonCast(CAST_EXPLOSION), summonCastGrace(CAST_EXPLOSION)), area: seq(sahamuttOf(true), after(ticks(28), seq(scorch(1), burn(1)))) },
  },
  // 224 Requiem: the casting circle, Neil before the caster swinging his blade, the knives and ground rings on
  // the point (summonCast, requiem).
  224: {
    cast: summonCast(CAST_REQUIEM),
    area: requiemOf(false),
    enhanced: { cast: seq(summonCast(CAST_REQUIEM), summonCastGrace(CAST_REQUIEM)), area: requiemOf(true) },
  },
  // 225 Pollution: the casting circle, and at the point for 160 ticks violet smoke, clouds and drops with the
  // Laguls riding their spirit ribbons round it (summonCast, pollution).
  225: {
    cast: summonCast(CAST_POLLUTION),
    area: pollutionOf(false),
    enhanced: { cast: seq(summonCast(CAST_POLLUTION), summonCastGrace(CAST_POLLUTION)), area: pollutionOf(true) },
  },
  // 230 Lightning Shock: MODEL_LIGHTNING_SHOCK falling red from 280 cm over the caster and opening the ground
  // (lightningShock). The five magic_ground cards and the stones get Scale 0 there and are not drawn.
  230: { area: lightningShock, enhanced: { area: lightningShockStep(true) } },
};
