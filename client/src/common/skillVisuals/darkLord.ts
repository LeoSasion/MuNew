import { earthQuake } from '../../camera';
import type { Entity } from '../../ecs/world';
import { effects } from '../../effects';
import {
  entityYaw, entityGone, delay, entityPos, fxNow, boneLocalPos, bonePos, effectTexture, type RGB,
  type ParticleRecipe, type PointSource,
} from '../../effects/core';
import type { ModelHandle } from '../../effects/model';
import { RGBS, TEX, MODEL, DUST, EXPLOSION_CELLS, STEEL_GLINTS } from '../../effects/recipes';
import type { StampsHandle } from '../../effects/stamps';
import { Vector3, Matrix, Quaternion, type Scene } from '../../libs/babylon/exports';
import { lighting } from '../../lighting';
import { playSfx, COMBAT_BUS } from '../../sound';
import { playCombat } from '../../sound/combat';
import type { Sounds } from '../../sound/recipes';
import { tierIndex } from '../lightingQuality';
import { warmGLTF } from '../modelLoader';
import { PlayerAction } from '../objects/enum';
import { storeRef } from '../storeRef';
import { TWFlags } from '../terrain/consts';
import { ENUM_WORLD } from '../types';
import { RIGHT_HAND_BONE, LEFT_HAND_BONE } from '../weaponAttachment';
import { GROUP_BOW, GROUP_SHIELD } from '../weaponClass';
import {
  atCaster, seq, after, ticks, TICK, cm, randInt, facing, groundAt, model, particles, ring, QUAKE_SCROLL,
  forwardOf, explosion, sprite, ringOf, perTick, CAST_HEIGHT, DEG, weaponsOf, ENHANCED_TIER, flash,
  type SkillVisual, type SkillContext, type Step,
} from './shared';

// ---- dl1 steps -------------------------------------------------------------------

/** The Dark Lord's strike clips; key 3 releases Force and Fire Burst (ZzzCharacter.cpp:2865-2883). */
const STRIKE_CLIPS: ReadonlySet<number> = new Set([PlayerAction.PLAYER_ATTACK_STRIKE, PlayerAction.PLAYER_ATTACK_RIDE_STRIKE, PlayerAction.PLAYER_FENRIR_ATTACK_DARKLORD_STRIKE]);
const STRIKE_KEY = 3;
/** AttackTime starts at 1 and fires at 15 (ZzzCharacter.cpp:4132-4140): 14 ticks at most. */
const STRIKE_MAX_TICKS = 14;
/** Moves an effect has made when drawn `t` seconds after its spawn: the first runs in the frame it is created. */
const movesAt = (t: number): number => 1 + t / TICK;
/** The caster's `Angle[2]` in degrees, for model.ts `angle`. */
const yawDegrees = (c: SkillContext): number => (entityYaw(c.caster) * 180) / Math.PI;

/**
 * `step` once the caster's strike clip passes key 3, or 14 ticks after the packet, whichever comes first,
 * with `sound` as it fires. The original needs a live target for any of it (ZzzCharacter.cpp:4811-4839).
 */
const strikeKey = (step: Step, sound: Sounds): Step => (at, c) => {
  if (!c.target?.transform) return;
  const p = at.clone();
  let waited = 0;
  const poll = (): void => {
    if (entityGone(c.caster)) return;
    const m = c.caster.modelObject;
    const struck = !!m && STRIKE_CLIPS.has(m.CurrentAction) && m.actionFrame() >= STRIKE_KEY;
    if (!struck && waited++ < STRIKE_MAX_TICKS) {
      delay(TICK, poll);
      return;
    }
    playCombat(sound, c.caster.transform!.pos);
    step(p, c);
  };
  poll();
};

/** A MODEL_WAVES scale after `n` moves: `Scale += Gravity`, `Gravity += dg`, capped (MoveHandlers.cpp:5277-5290). */
const wavesScale = (s0: number, dg: number, cap: number, n: number): number => Math.min(cap, s0 + 0.01 * n + (dg * n * (n - 1)) / 2);

/** Force's rings, streaks and lance sit 130 cm over the caster's feet (MODEL_WAVES +50 +80, PIERCING2 +130). */
const FORCE_HEIGHT = cm(130);
/** BITMAP_PIERCING sub0 lays 30 tails 20 cm apart straight ahead on its first tick (ZzzEffectJoint.cpp:6492-6505). */
const PIERCING_LENGTH = cm(29 * 20);

/** One BITMAP_PIERCING sub0: a static Piercing.jpg streak from `p` along `f`, width 70-109 cm, x1/1.4 a tick, LT 10. */
function piercingStreak(p: Vector3, f: Vector3, c: SkillContext): void {
  const far = new Vector3(p.x + f.x * PIERCING_LENGTH, p.y, p.z + f.z * PIERCING_LENGTH);
  // U runs from the caster (0) to the far end (1), the original's (NumTails - j) / (MaxTails - 1).
  effects.spawn('joint', c.scene, far, {
    to: p.clone(),
    jitter: 0,
    segments: 2,
    width: cm(70 + randInt(40)),
    colour: Math.random() < 0.5 ? [1, 0.8, 0.6] : RGBS.white,
    texture: TEX.pierce,
    seconds: ticks(10),
    intensity: t => Math.pow(1.4, -movesAt(t)),
  });
}

/**
 * Force / Force Wave at the strike (ZzzCharacter.cpp:5056-5063), all at the caster: 2x MODEL_WAVES sub1
 * (ZzzEffect.cpp:3207-3222), each laying 2 BITMAP_PIERCING streaks before its ±50 cm jitter, then
 * MODEL_PIERCING2 (:3248-3264) easing 1.2 m forward and dropping a MODEL_WAVES sub2 a tick for 5 ticks
 * (MoveHandlers.cpp:5360-5396). Vertical rings facing the heading, depth-tested, near white.
 */
const force: Step = (_at, c) => forceParts(c, 1.5);

/** Direction[1] from -60 by +12 a tick to 0: the lance is 48, 36, 24, 12 cm on after `n` moves, then held 1.2 m out. */
const forceReach = (n: number): number => (n >= 4 ? cm(120) : cm(60 * n - 6 * n * (n + 1)));

/** Force's parts; `ringFade` is the sub1 rings' per-tick BlendMeshLight divisor (1.5 in the original). */
function forceParts(c: SkillContext, ringFade: number): void {
  const yaw = yawDegrees(c);
  const f = facing(c);
  const p = entityPos(c.caster, FORCE_HEIGHT, new Vector3());
  for (let i = 0; i < 2; i++) {
    piercingStreak(p, f, c);
    piercingStreak(p, f, c);
    const s0 = 0.1 + randInt(50) / 100;
    const q = new Vector3(p.x + cm(randInt(100) - 50), p.y, p.z + cm(randInt(100) - 50));
    effects.spawn('model', c.scene, q, {
      model: MODEL.waves,
      seconds: ticks(14),
      angle: [90, 0, yaw],
      scaleAt: t => wavesScale(s0, 0.07, 2, movesAt(t)),
      intensity: t => Math.pow(ringFade, -movesAt(t)),
      fadeTail: 0,
    });
  }
  const t0 = fxNow();
  effects.spawn('model', c.scene, p, {
    model: MODEL.piercing2,
    seconds: ticks(9),
    scale: 2,
    angle: [0, 0, yaw],
    follow: out => {
      const d = forceReach(movesAt(fxNow() - t0));
      return out.set(p.x + f.x * d, p.y, p.z + f.z * d);
    },
    intensity: t => Math.pow(1.6, -Math.min(5, movesAt(t))),
    fadeTail: 0,
  });
  // While LT > 5 the lance drops one ring a tick where it stands, Scale 0.05 x LT.
  for (let m = 1; m <= 5; m++) {
    const d = forceReach(m - 1);
    const s0 = 0.05 * (11 - m);
    const ring = new Vector3(p.x + f.x * d, p.y, p.z + f.z * d);
    delay(ticks(m - 1), () =>
      effects.spawn('model', c.scene, ring, {
        model: MODEL.waves,
        seconds: ticks(14),
        angle: [90, 0, yaw],
        scaleAt: t => wavesScale(s0, 0.01, 1.5, movesAt(t)),
        intensity: t => Math.pow(1.5, -movesAt(t)),
        fadeTail: 0,
      })
    );
  }
}

/** Fire Burst's origin: bone 0 + (40, 0, 10) cm in its frame (ZzzCharacter.cpp:5071-5072). */
const FIRE_BURST_LOCAL = new Vector3(cm(40), 0, cm(10));
/** MODEL_PIER_PART sub0 LT 20: it is drawn after moves 0..18 (ZzzEffect.cpp:3384-3395). */
const DART_MOVES = 19;
/** `Direction (0, -26, 0)`: each homing step. */
const DART_STEP = cm(26);
/** TurnAngle2: `cur` toward `target` by at most `max` degrees, in [0, 360) (ZzzAI.cpp:120-127). */
const turnToward = (cur: number, target: number, max: number): number => {
  let d = (((target % 360) + 360) % 360) - (((cur % 360) + 360) % 360);
  if (d > 180) d -= 360;
  else if (d < -180) d += 360;
  const next = cur + Math.max(-max, Math.min(max, d));
  return ((next % 360) + 360) % 360;
};
/**
 * MoveHumming (ZzzAI.cpp:135-146): `heading` (MU degrees) turned toward `aim` by at most `turn` in yaw,
 * then in pitch; its unit direction written into `dir` (the `Direction (0, -d, 0)` it moves along).
 */
function hummingDir(heading: [number, number, number], pos: Vector3, aim: Vector3, turn: number, dir: Vector3): Vector3 {
  const dx = aim.x - pos.x;
  const dz = aim.z - pos.z;
  heading[2] = turnToward(heading[2], (Math.atan2(dx, -dz) * 180) / Math.PI, turn);
  heading[0] = turnToward(heading[0], 360 - (Math.atan2(aim.y - pos.y, Math.hypot(dx, dz)) * 180) / Math.PI, turn);
  const pitch = (heading[0] * Math.PI) / 180;
  const yaw = (heading[2] * Math.PI) / 180;
  return dir.set(Math.cos(pitch) * Math.sin(yaw), -Math.sin(pitch), -Math.cos(pitch) * Math.cos(yaw));
}
/** `to->BoundingBoxMax[2]`: 120 cm on a player (ZzzCharacter.cpp:11798); a monster's from its model's bounds. */
function targetTop(e: Entity): number {
  const m = e.modelObject;
  if (e.charAppearance || !m?.gltf || !e.transform) return cm(120);
  m.UpdateBoundings();
  const top = m.BoundingBoxLocal.maximumWorld.y - e.transform.pos.y;
  return top > 0.3 ? top : cm(120);
}

/**
 * One BITMAP_FIRE+1 sub0 off a ghost (ZzzEffectParticle.cpp:571-576, :4769-4777): Fire02 at Scale 0.8
 * growing by an accumulating 0.02, rising Gravity x 20 cm, streaming along the dart's heading at
 * 9.6-11.7 cm a tick x1.05, Light LT x 0.2 (clamped at 1), LT 12.
 */
function pierFire(c: SkillContext, at: Vector3, dir: Vector3, look?: PierLook): void {
  const v0 = cm((randInt(8) + 32) * 0.3);
  const t0 = fxNow();
  effects.spawn('sprite', c.scene, at, {
    texture: TEX.fire2,
    colour: look?.puff,
    size: cm(64) * (look?.puffSize ?? 1),
    seconds: ticks(11),
    roll: Math.random() * Math.PI * 2,
    follow: out => {
      const n = movesAt(fxNow() - t0);
      const d = (v0 * (Math.pow(1.05, n) - 1)) / 0.05;
      return out.set(at.x + dir.x * d, at.y + dir.y * d + cm(0.2 * n * (n + 1)), at.z + dir.z * d);
    },
    sizeAt: p => {
      const n = movesAt(p * ticks(11));
      return 0.8 + 0.01 * n * (n + 1);
    },
    // Light 0.2 x LT clamps at 1 until LT 5: a linear fade over the last 5 of its 11 drawn ticks.
    fadeTail: 5 / 11,
  });
}

/**
 * One MODEL_PIER_PART sub0 dart (MoveHandlers.cpp:5598-5640): per tick `Gravity - 1` steps, each a 50%
 * -20° pitch kick, MoveHumming toward the aim by up to `Velocity` degrees, 26 cm along the new heading,
 * and a sub1 ghost left there. Drawn at its tick positions, alpha-tested, only its steel spike.
 *
 * The ghosts (ZzzEffect.cpp:3397-3405, MoveHandlers.cpp:5664-5670) are the flame frame alone at Scale 0.5,
 * `Alpha = (20 - LT) / 5` so the first ticks' ones are cut away, x1/1.3 a tick over the dart's last ticks,
 * dying with it; each emits one Fire02 puff. They are stamps of one trail per dart (effects/stamps.ts).
 */
function pierDart(c: SkillContext, target: Entity, from: Vector3, yaw: number, aimHeight: number, look?: PierLook): Vector3 {
  const pos = from.clone();
  const aim = entityPos(target, aimHeight, new Vector3());
  const dir = new Vector3();
  const step = new Vector3();
  const heading: [number, number, number] = [0, 0, yaw];
  let velocity = 10;
  let gravity = 2;
  const dart = effects.spawn('model', c.scene, from, {
    model: MODEL.pierPart,
    seconds: ticks(DART_MOVES),
    scale: 1.2,
    hideMesh: 1,
    cutout: true,
    angle: heading,
    follow: out => out.copyFrom(pos),
    fadeTail: 0,
  }) as ModelHandle;
  const ghosts = effects.spawn('stamps', c.scene, from, {
    model: MODEL.pierPart,
    mesh: 1,
    scale: 0.5,
    seconds: ticks(DART_MOVES),
    intensity: t => Math.pow(1.3, -Math.max(0, t / TICK - 15)),
  }) as StampsHandle;
  let k = 0;
  const move = (): void => {
    const lifeTime = 20 - k;
    if (!entityGone(target)) entityPos(target, aimHeight, aim);
    for (let i = 1; i < gravity; i++) {
      if (Math.random() < 0.5) heading[0] += heading[0] < -90 ? 20 : -20;
      hummingDir(heading, pos, aim, velocity, dir);
      velocity += 0.4;
      if (lifeTime < 10) velocity += 0.1;
      pos.addInPlace(dir.scaleToRef(DART_STEP, step));
      pierFire(c, pos.clone(), dir.clone(), look);
      ghosts.add(pos, heading, Math.min(1, k / 5));
    }
    gravity = Math.fround(gravity + 0.1);
    dart.setAngle(heading);
    if (look) effects.spawn('particles', c.scene, pos, { recipe: DART_EMBERS, count: k === DART_MOVES - 1 ? 6 : 1 });
    if (++k < DART_MOVES) delay(TICK, move);
  };
  if (look) {
    effects.spawn('sprite', c.scene, from, { texture: TEX.flare, colour: look.head, size: 0.55, seconds: ticks(DART_MOVES), follow: out => out.copyFrom(pos), fadeTail: 0.2 });
  }
  move();
  return pos;
}

/**
 * Fire Burst at the strike (ZzzCharacter.cpp:5064-5085): 3 homing darts from bone 0 + (40, 0, 10) at
 * yaw +90 / 0 / -90, the first aimed at the target's BoundingBoxMax z and the others at half of it, plus
 * 2 MODEL_DARKLORD_SKILL cards there, Light (1, 0.6, 0.3), Scale 0.2, LT 10, turned (45, ±45, 0) in the
 * world (ZzzEffect.cpp:3449-3470). Nothing lands on the target.
 */
const fireBurst: Step = (_at, c) => {
  const target = c.target!;
  const o = boneLocalPos(c.caster, 0, FIRE_BURST_LOCAL, new Vector3(), 1);
  const yaw = yawDegrees(c);
  const top = targetTop(target);
  pierDart(c, target, o, yaw + 90, top);
  pierDart(c, target, o, yaw, top / 2);
  pierDart(c, target, o, yaw - 90, top / 2);
  for (const tilt of [45, -45]) {
    effects.spawn('model', c.scene, o, { model: MODEL.darkLordSkill, seconds: ticks(9), scale: 0.2, colour: [1, 0.6, 0.3], angle: [45, tilt, 0], fadeTail: 0 });
  }
};

// Enhanced and Ultra: the same parts, with the glow, sparks, ground contact and light the graded frame needs.

/** `strikeKey` for a graded look that lights itself: the row's key is taken at the packet, before another skill is dispatched. */
const litStrike = (make: (skill: number) => Step, sound: Sounds): Step => (at, c) => strikeKey(make(c.base), sound)(at, c);

/** Force's lavender (the Piercing streaks' violet over the cyan rings) and its sparks' hotter white. */
const FORCE_TINT: RGB = [0.72, 0.78, 1];
const FORCE_SPARK: RGB = [0.88, 0.85, 1];
/** Enhanced rings fade x1/1.65 a tick, not 1.5: at their 2x cap the slower fade reads as a milky wash on the graded frame. */
const FORCE_RING_FADE = 1.65;
/** Sparks thrown along the streaks, 6-13 tiles/s within ±14° of the facing. */
const FORCE_SPARKS = 12;

/**
 * Force on the graded tiers: the original's parts, plus a star flash where the lance leaves, a hot point
 * riding its head, sparks thrown down the streaks, a shock ring and dust at the feet, and the strike light.
 */
const forceGraded = (skill: number): Step => (_at, c) => {
  forceParts(c, FORCE_RING_FADE);
  const f = facing(c);
  const p = entityPos(c.caster, FORCE_HEIGHT, new Vector3());
  const feet = entityPos(c.caster, 0, new Vector3());
  effects.spawn('sprite', c.scene, p, { texture: TEX.impact, colour: FORCE_TINT, size: 1.7, seconds: ticks(6), growFrom: 0.5, grow: 1.2, fadeTail: 0.75 });
  const t0 = fxNow();
  effects.spawn('sprite', c.scene, p, {
    texture: TEX.flare,
    colour: FORCE_SPARK,
    size: 0.8,
    seconds: ticks(9),
    follow: out => {
      const d = forceReach(movesAt(fxNow() - t0));
      return out.set(p.x + f.x * d, p.y, p.z + f.z * d);
    },
    fadeTail: 0.6,
  });
  for (let i = 0; i < FORCE_SPARKS; i++) {
    const a = (Math.random() - 0.5) * 0.5;
    const cos = Math.cos(a);
    const sin = Math.sin(a);
    const v = 6 + Math.random() * 7;
    effects.spawn('sprite', c.scene, p, {
      texture: TEX.flare,
      colour: FORCE_SPARK,
      size: 0.1 + Math.random() * 0.08,
      seconds: 0.25 + Math.random() * 0.2,
      spread: 0.15,
      move: [(f.x * cos - f.z * sin) * v, 0.4 + Math.random() * 1.2, (f.z * cos + f.x * sin) * v],
      fadeTail: 0.6,
    });
  }
  effects.spawn('ring', c.scene, feet, { texture: TEX.shockwave, colour: [0.45, 0.45, 0.85], scale: 1.4, growFrom: 1, grow: 3.2, seconds: 0.45, fadeTail: 0.8 });
  effects.spawn('particles', c.scene, feet, { recipe: DUST, count: 5 });
  // The light stands over the middle of the art: the rings round the caster and the streaks 5.8 m ahead.
  lighting.skillStrike(c.scene, skill, { position: { x: p.x + f.x * 1.5, y: p.y, z: p.z + f.z * 1.5 } });
};

/** Fire Burst on the graded tiers: puffs, head glow and embers (`pierDart`). */
interface PierLook {
  /** The Fire02 puffs' tint and size factor. */
  puff: RGB;
  puffSize: number;
  /** A flare riding each dart's head. */
  head: RGB;
}
/**
 * The puffs keep the original's Fire02 but lean orange and a little smaller: ~48 additive puffs a dart at
 * white summed to a flat yellow-white fog over the target on the graded frame.
 */
const PIER_LOOK: PierLook = { puff: [1, 0.62, 0.34], puffSize: 0.85, head: [1, 0.7, 0.4] };
/** Hot chips shed by a dart each tick, and a handful where it burns out. */
const DART_EMBERS: ParticleRecipe = {
  texture: TEX.spark3,
  colour: RGBS.fire,
  colourEnd: RGBS.ember,
  size: 0.09,
  sizeJitter: 0.4,
  life: 0.4,
  lifeJitter: 0.3,
  power: 1.4,
  gravity: -2.5,
  spin: 4,
  capacity: 256,
};
const fireBurstGraded = (skill: number): Step => (_at, c) => {
  const target = c.target!;
  const o = boneLocalPos(c.caster, 0, FIRE_BURST_LOCAL, new Vector3(), 1);
  const yaw = yawDegrees(c);
  const top = targetTop(target);
  const darts = [
    pierDart(c, target, o, yaw + 90, top, PIER_LOOK),
    pierDart(c, target, o, yaw, top / 2, PIER_LOOK),
    pierDart(c, target, o, yaw - 90, top / 2, PIER_LOOK),
  ];
  for (const tilt of [45, -45]) {
    effects.spawn('model', c.scene, o, { model: MODEL.darkLordSkill, seconds: ticks(9), scale: 0.2, colour: [1, 0.6, 0.3], angle: [45, tilt, 0], fadeTail: 0 });
  }
  effects.spawn('sprite', c.scene, o, { texture: TEX.impact, colour: [1, 0.6, 0.3], size: 1.2, seconds: ticks(5), growFrom: 0.5, fadeTail: 0.7 });
  effects.spawn('particles', c.scene, o, { recipe: DART_EMBERS, count: 10 });
  // One light carried by the three darts: it starts on the cards at the caster and whirls in with them.
  const centre = { x: o.x, y: o.y, z: o.z };
  lighting.skillStrike(c.scene, skill, {
    position: centre,
    follow: out => {
      out.x = (darts[0].x + darts[1].x + darts[2].x) / 3;
      out.y = (darts[0].y + darts[1].y + darts[2].y) / 3;
      out.z = (darts[0].z + darts[1].z + darts[2].z) / 3;
    },
  });
};

/** The caster's local X for an MU yaw in degrees: right-angled to its forward `(sin y, -cos y)`. */
const sideOf = (yaw: number, out: Vector3): Vector3 => out.set(Math.cos((yaw * Math.PI) / 180), 0, Math.sin((yaw * Math.PI) / 180));
const forwardOfDeg = (yaw: number, out: Vector3): Vector3 => out.set(Math.sin((yaw * Math.PI) / 180), 0, -Math.cos((yaw * Math.PI) / 180));
const UP = new Vector3(0, 1, 0);

/** Head rise per move of a BITMAP_JOINT_FORCE (ZzzEffectJoint.cpp:2992-3006 moves by the old velocity before :6397-6405 adds). */
function forceHeads(v: number, d: number, d0: number, firstLt: number, moves: number): number[] {
  const out: number[] = [];
  let h = 0;
  for (let k = 0; k < moves; k++) {
    h += v;
    out.push(h);
    v += d;
    d += firstLt - k < firstLt ? 0.5 : d0;
  }
  return out;
}

/** Space Split's pillar, JOINT_FORCE sub2 (else branch, ZzzEffectJoint.cpp:2361-2369): V 8, Dir (5, _, 5), LT 15, MaxTails 12. */
const SPLIT_TAILS = 12;
const SPLIT_HEADS = forceHeads(8, 5, 5, 15, SPLIT_TAILS).map(cm);
/** It moves at LT 15..0 and dies below 0 (:6954-6957): 16 drawn ticks. */
const SPLIT_PILLAR_TICKS = 16;
/** MODEL_PIER_PART sub2 (ZzzEffect.cpp:3405-3415): LT 20, turn 50° +2.4 a tick, 40 cm a tick, from the feet - 20 cm. */
const SPLIT_MOVES = 20;
const SPLIT_STEP = cm(40);

/**
 * One Space Split pillar at `base` (the carrier's point + 10 cm), facing MU yaw `yaw`: Inferno.jpg on two
 * crossed sheets 150 cm wide, one tail laid a tick up to 12 (7.8 m), bright end at the base, x1/1.3 a tick
 * over its last 5 ticks (:6395-6411). On LT 15, 10, 5 and 0 a MODEL_SKILL_INFERNO sub6 at the base (:6417-6419):
 * only its ring4 mesh, Scale 0.2 +0.01, BlendMeshLight LT/5 x 0.1, LT 5, lighting (0.8, 0.3, 0.1) range 2
 * (ZzzEffect.cpp:1430-1439, MoveHandlers.cpp:2667-2673).
 */
function splitPillar(c: SkillContext, skill: number, base: Vector3, yaw: number, graded?: boolean): void {
  const points = SPLIT_HEADS.map(h => new Vector3(base.x, base.y + h, base.z));
  effects.spawn('tails', c.scene, base, {
    points,
    laid: t => movesAt(t),
    across: sideOf(yaw, new Vector3()),
    across2: forwardOfDeg(yaw, new Vector3()),
    width: cm(150),
    texture: TEX.inferno,
    colour: graded ? SPLIT_TINT : undefined,
    maxTails: SPLIT_TAILS,
    seconds: ticks(SPLIT_PILLAR_TICKS),
    intensity: t => Math.pow(1.3, -Math.max(0, Math.floor(movesAt(t)) - 11)),
  });
  for (let i = 0; i < 4; i++) {
    delay(ticks(5 * i), () => {
      // The fourth takes the joint's Light after its five x1/1.3 steps.
      const light = i === 3 ? Math.pow(1.3, -5) : 1;
      effects.spawn('model', c.scene, base, {
        model: MODEL.inferno,
        seconds: ticks(5),
        angle: [0, 0, yaw],
        hideMesh: 0,
        colour: [light, light, light],
        scaleAt: t => 0.2 + 0.01 * (t / TICK),
        intensity: t => Math.min(0.1, (6 - t / TICK) * 0.02),
        fadeTail: 0,
      });
      // The graded look carries one light along the path (spaceSplitGraded) in place of these 24.
      if (!graded) lighting.skillStrike(c.scene, skill, { position: { x: base.x, y: base.y, z: base.z } });
    });
  }
  if (graded) splitEruption(c, base);
}

/**
 * Space Split (Fire Blast) at the strike (ZzzCharacter.cpp:2980-2988, :5027-5030): one hidden MODEL_PIER_PART
 * sub2 carrier from the caster's feet - 20 cm, homing on the target's feet (MoveHandlers.cpp:5645-5664), a
 * pillar where it stands on every LT % 3 == 0 (LT 18..3: six, 3 ticks apart). Nothing lands on the target.
 */
const spaceSplit = (skill: number): Step => (_at, c) => {
  splitCarrier(c, skill);
};

/** The carrier's path and pillars; returns its live point. */
function splitCarrier(c: SkillContext, skill: number, graded?: boolean): Vector3 {
  const target = c.target!;
  const pos = entityPos(c.caster, -cm(20), new Vector3());
  const aim = entityPos(target, 0, new Vector3());
  const dir = new Vector3();
  const heading: [number, number, number] = [0, 0, yawDegrees(c)];
  let turn = 50;
  let k = 0;
  const move = (): void => {
    if (!entityGone(target)) entityPos(target, 0, aim);
    hummingDir(heading, pos, aim, turn, dir);
    turn += 2.4;
    pos.addInPlace(dir.scaleInPlace(SPLIT_STEP));
    if ((SPLIT_MOVES - k) % 3 === 0) splitPillar(c, skill, new Vector3(pos.x, pos.y + cm(10), pos.z), heading[2], graded);
    if (++k < SPLIT_MOVES) delay(TICK, move);
  };
  move();
  return pos;
}

// Space Split on the graded tiers: the same carrier and pillars, the pillars warmer, each erupting with a
// ground glow, a hot core and rising embers, and one fire light carried along the path.

/** Inferno.jpg is a pale cream; a little warmth keeps it reading as fire, not a white shaft, on the graded frame. */
const SPLIT_TINT: RGB = [1, 0.78, 0.55];
const SPLIT_GLOW: RGB = [1, 0.42, 0.14];
/** Embers thrown up a pillar as it erupts. */
const SPLIT_EMBERS: ParticleRecipe = {
  texture: TEX.spark3,
  colour: RGBS.fire,
  colourEnd: RGBS.ember,
  size: 0.16,
  sizeJitter: 0.4,
  life: 0.7,
  lifeJitter: 0.3,
  box: [0.35, 0.1, 0.35],
  dir1: [-0.25, 1, -0.25],
  dir2: [0.25, 1, 0.25],
  power: 4,
  powerJitter: 0.5,
  gravity: -2,
  spin: 4,
  capacity: 256,
};

/** A pillar's ground contact: a flat glow, a hot core at the base and embers, over its 16 ticks. */
function splitEruption(c: SkillContext, base: Vector3): void {
  const floor = new Vector3(base.x, groundAt(base.x, base.z, base.y) + 0.04, base.z);
  effects.spawn('sprite', c.scene, floor, { texture: TEX.flare, colour: SPLIT_GLOW, size: 2.2, seconds: ticks(SPLIT_PILLAR_TICKS), flat: true, growFrom: 0.5, fadeTail: 0.5 });
  effects.spawn('sprite', c.scene, floor, { texture: TEX.flare, colour: [1, 0.7, 0.45], size: 1.1, seconds: ticks(8), height: 0.35, growFrom: 0.6, fadeTail: 0.6 });
  effects.spawn('particles', c.scene, floor, { recipe: SPLIT_EMBERS, count: 12, height: 0.1 });
}

const spaceSplitGraded = (skill: number): Step => (_at, c) => {
  const pos = splitCarrier(c, skill, true);
  // One light rides the carrier over the newest pillar's base, from the strike until the last pillar fades.
  lighting.skillStrike(c.scene, skill, {
    position: { x: pos.x, y: pos.y + 1, z: pos.z },
    follow: out => {
      out.x = pos.x;
      out.y = pos.y + 1;
      out.z = pos.z;
    },
  });
};

/** Fire Scream's pairs (ZzzCharacter.cpp:4499-4533): yaw, and yaw ±10° moved ±80 cm along their own X. */
const SCREAM_PAIRS: readonly (readonly [number, number])[] = [
  [0, 0],
  [10, 80],
  [-10, -80],
];
/** MODEL_DARK_SCREAM(_FIRE) (ZzzEffect.cpp:1702-1731): LT 19, `Direction (0, -35, 0)`; moved 19 times, drawn after 18. */
const SCREAM_MOVES = 19;
const SCREAM_STEP = cm(35);
/** The ground streak, JOINT_FORCE sub7 (ZzzEffectJoint.cpp:2373-2386): V 10, Dir (3.5, _, 1), LT 20, MaxTails 13. */
const SCREAM_TAILS = 13;
const SCREAM_HEADS = forceHeads(10, 1, 3.5, 20, SCREAM_TAILS).map(cm);
/** It moves at LT 20..0: 21 drawn ticks. */
const SCREAM_STREAK_TICKS = 21;
/** A model's Scale after `n` moves: `Scale -= step`, 0 below 0.1 (MoveHandlers.cpp:4630-4640). */
const screamScale = (s0: number, step: number, n: number): number => {
  const s = s0 - step * n;
  return s < 0.1 ? 0 : s;
};

/**
 * One BITMAP_FLAME sub8 card (ZzzEffectParticle.cpp:592-607, :4838-4854): Flame01 at Scale `scale` - 0..0.19,
 * rising Gravity/2 and shrinking Gravity/95 a tick (Gravity = 1.8-2.8 x Scale), turning 2° a tick, 7 in 10
 * sliding along the path at -1..0.9 x Scale cm a tick, LT 33. A card born at Scale <= 0 dies at once.
 */
function screamFlame(c: SkillContext, at: Vector3, fwd: Vector3, scale: number, look?: ScreamLook): void {
  const s0 = scale - randInt(20) / 100;
  if (s0 <= 0) return;
  const gravity = (randInt(100) / 100 + 1.8) * s0;
  // Half the cards start half a Scale off in world x and y, and those turn the other way.
  const nudge = (randInt(2) / 2) * s0;
  const slide = randInt(10) >= 3 ? (randInt(20) / 10 - 1) * s0 : 0;
  // The graded cards stand on the ground instead of being cut in half by it (a hard line along the wall).
  const lift = look ? cm(64) * look.flameSize * s0 * look.flameLift : 0;
  const p0 = new Vector3(at.x + cm(nudge), at.y + lift, at.z + cm(nudge));
  const t0 = fxNow();
  effects.spawn('sprite', c.scene, p0, {
    texture: TEX.flame,
    colour: look?.flame,
    softEdge: !!look,
    size: cm(64) * (look?.flameSize ?? 1),
    seconds: ticks(32),
    spin: (nudge > 0 ? 2 : -2) * ((25 * Math.PI) / 180),
    follow: out => {
      const n = movesAt(fxNow() - t0);
      return out.set(p0.x - fwd.x * cm(slide * n), p0.y + cm((gravity / 2) * n), p0.z - fwd.z * cm(slide * n));
    },
    sizeAt: p => Math.max(0, s0 - (movesAt(p * ticks(32)) * gravity) / 95),
    fadeTail: look?.flameFade ?? 0,
  });
}

/** Any character but the caster and the hero within 1 m of `p`: CheckClientArrow's contact (ZzzEffect.cpp:6500-6503, :38-58). */
function screamContact(caster: Entity, p: Vector3): boolean {
  const world = storeRef().world;
  if (!world) return false;
  for (const e of world.netObjsQuery.entities) {
    if (e === caster || e.localPlayer || e.dying || !e.transform) continue;
    const dx = e.transform.pos.x - p.x;
    const dz = e.transform.pos.z - p.z;
    if (dx * dx + dz * dz <= 1) return true;
  }
  return false;
}

/**
 * One Fire Scream pair from `origin` along MU yaw `yaw`: after the arrow offset rotate(-10, -60, 135)
 * (ZzzEffect.cpp:1664-1667) MODEL_DARK_SCREAM_FIRE (motion blur streak + burst, additive, Scale 2.3 -0.14)
 * and, 20 cm ahead, MODEL_DARK_SCREAM (the claw sheet, alpha-tested, Scale 0.9 -0.04), both 35 cm a tick at
 * terrain + 3 and each dropping a flame card a tick; the claw dies on contact. At the start: the ground streak
 * and one BITMAP_BLUE_BLUR sub1 puff (PoundingBall, 20 cm on, 45 cm under the lifted claw, LT 30, Scale
 * 0.64-1.27 +0.19, rising 5 cm, Light LT/20; ZzzEffectParticle.cpp:943-950, :3988-3996).
 */
function screamPair(c: SkillContext, origin: Vector3, yaw: number, side: number, look?: ScreamLook): PointSource {
  const f = forwardOfDeg(yaw, new Vector3());
  const s = sideOf(yaw, new Vector3());
  const x0 = origin.x + s.x * cm(side - 10) + f.x * cm(60);
  const z0 = origin.z + s.z * cm(side - 10) + f.z * cm(60);
  const y0 = groundAt(x0, z0, origin.y);
  /** `d` tiles along the path, 3 cm over the ground there (re-pinned every tick). */
  const onGround = (d: number, out: Vector3): Vector3 => {
    out.set(x0 + f.x * d, 0, z0 + f.z * d);
    out.y = groundAt(out.x, out.z, y0) + cm(3);
    return out;
  };
  const t0 = fxNow();
  effects.spawn('model', c.scene, origin, {
    model: MODEL.darkScreamFire,
    seconds: ticks(SCREAM_MOVES - 1),
    angle: [0, 0, yaw],
    follow: out => onGround(SCREAM_STEP * movesAt(fxNow() - t0), out),
    scaleAt: t => screamScale(2.3, 0.14, movesAt(t)),
    fadeTail: 0,
  });
  const claw = effects.spawn('model', c.scene, origin, {
    model: MODEL.darkScream,
    seconds: ticks(SCREAM_MOVES - 1),
    angle: [0, 0, yaw],
    cutout: true,
    follow: out => onGround(cm(20) + SCREAM_STEP * movesAt(fxNow() - t0), out),
    scaleAt: t => screamScale(0.9, 0.04, movesAt(t)),
    fadeTail: 0,
  });

  // The streak: its tails where the head stood after moves 1..13, each on the ground there.
  const streak = SCREAM_HEADS.map(d => onGround(d, new Vector3()));
  effects.spawn('tails', c.scene, origin, {
    points: streak,
    laid: t => movesAt(t),
    across: s,
    across2: UP,
    width: cm(150),
    texture: TEX.inferno,
    maxTails: SCREAM_TAILS,
    seconds: ticks(SCREAM_STREAK_TICKS),
    intensity: t => Math.pow(1.3, -Math.max(0, Math.floor(movesAt(t)) - 16)),
  });
  const puff = new Vector3(x0 + f.x * cm(20), y0 + cm(3 + 20 - 45), z0 + f.z * cm(20));
  const s0 = (randInt(64) + 64) / 100;
  effects.spawn('sprite', c.scene, puff, {
    texture: TEX.powerWave,
    size: cm(64),
    seconds: ticks(29),
    roll: Math.random() * Math.PI * 2,
    follow: out => out.set(puff.x, puff.y + cm(5) * movesAt(fxNow() - t0), puff.z),
    sizeAt: p => s0 + 0.19 * movesAt(p * ticks(29)),
    // Light (30 - n) / 20 clamps at 1 until its last 20 ticks.
    fadeTail: 20 / 29,
  });

  // Per move: each live model drops a flame at its point before stepping on, at (Scale - 0.4) x 3.5,
  // and the claw then checks for contact (MoveHandlers.cpp:4642-4649).
  const at = new Vector3();
  let n = 0;
  let clawLive = true;
  const move = (): void => {
    n++;
    const before = SCREAM_STEP * (n - 1);
    if (clawLive) {
      screamFlame(c, onGround(cm(20) + before, at), f, (screamScale(0.9, 0.04, n) - 0.4) * 3.5, look);
      if (screamContact(c.caster, at)) {
        clawLive = false;
        claw.stop();
      }
    }
    screamFlame(c, onGround(before, at), f, (screamScale(2.3, 0.14, n) - 0.4) * 3.5, look);
    if (look && screamScale(2.3, 0.14, n) > 0) effects.spawn('particles', c.scene, at, { recipe: SCREAM_EMBERS, count: 2, height: 0.2 });
    if (n < SCREAM_MOVES) delay(TICK, move);
  };
  move();
  if (look) {
    // Ground contact: a flat fire glow under the fire model's burst, shrinking with it.
    effects.spawn('sprite', c.scene, origin, {
      texture: TEX.flare,
      colour: look.glow,
      size: 2.4,
      seconds: ticks(SCREAM_MOVES - 1),
      flat: true,
      height: 0.04,
      follow: out => onGround(SCREAM_STEP * movesAt(fxNow() - t0), out),
      sizeAt: p => 0.35 + screamScale(2.3, 0.14, movesAt(p * ticks(SCREAM_MOVES - 1))) / 2.3,
      fadeTail: 0.3,
    });
  }
  // The fire model's point, held where it stops.
  return out => onGround(SCREAM_STEP * Math.min(SCREAM_MOVES, movesAt(fxNow() - t0)), out);
}

/**
 * Fire Scream, 14 ticks after the packet (AttackTime 1 -> 15, ZzzCharacter.cpp:4132-4140), from where the
 * caster then stands: three pairs, and Darklord_firescream for everyone (:4547).
 */
const fireScream: Step = (_at, c) => {
  if (entityGone(c.caster)) return;
  const origin = entityPos(c.caster, 0, new Vector3());
  const yaw = yawDegrees(c);
  playCombat('Sound/Darklord_firescream', origin);
  for (const [turn, side] of SCREAM_PAIRS) screamPair(c, origin, yaw + turn, side);
};

// Fire Scream on the graded tiers: the same pairs, streaks and puffs; the flame cards lean orange, a little
// smaller and fade out instead of popping, embers rise off the fire, a glow rides under each burst, and one
// fire light follows the wall.

interface ScreamLook {
  flame: RGB;
  flameSize: number;
  flameFade: number;
  /** How far up a card is lifted, as a fraction of its edge at birth. */
  flameLift: number;
  glow: RGB;
}
/**
 * ~75 additive white Flame01 cards up to 3.9 m summed to a flat yellow-white wall on the graded frame
 * (78_port_enhanced); orange at 0.8 size they keep their shapes. Flame01 runs to its border, so the cards are
 * soft-edged and stand on the ground; the fade stands in for the x1/1.007 dimming.
 */
const SCREAM_LOOK: ScreamLook = { flame: [0.9, 0.44, 0.2], flameSize: 0.8, flameFade: 0.45, flameLift: 0.35, glow: [1, 0.4, 0.12] };
const SCREAM_EMBERS: ParticleRecipe = { ...SPLIT_EMBERS, box: [0.4, 0.15, 0.4], power: 2.5, life: 0.8 };

const fireScreamGraded = (skill: number): Step => (_at, c) => {
  if (entityGone(c.caster)) return;
  const origin = entityPos(c.caster, 0, new Vector3());
  const yaw = yawDegrees(c);
  playCombat('Sound/Darklord_firescream', origin);
  const heads = SCREAM_PAIRS.map(([turn, side]) => screamPair(c, origin, yaw + turn, side, SCREAM_LOOK));
  // The wall's light rides the centre fire a tile back over the burning flames, a tile up.
  const f = forwardOfDeg(yaw, new Vector3());
  const head = heads[0];
  lighting.skillStrike(c.scene, skill, {
    position: { x: origin.x, y: origin.y + 1, z: origin.z },
    follow: out => {
      const p = head(SCRATCH);
      out.x = p.x - f.x;
      out.y = p.y + 1;
      out.z = p.z - f.z;
    },
  });
};
const SCRATCH = new Vector3();

// ---- dl2 steps -------------------------------------------------------------------

/** A sound where the step lands, timed with the effect that plays it (a move handler's `PlayBuffer`). */
const sfx =
  (key: Sounds): Step =>
  at => {
    playSfx(key, at, { bus: COMBAT_BUS });
  };

/** `fn(i)` once a tick for `n` ticks on the effects clock, the first now. */
function everyTick(n: number, fn: (i: number) => void): void {
  let i = 0;
  const tick = (): void => {
    fn(i);
    if (++i < n) delay(TICK, tick);
  };
  tick();
}

/** Not a NOMOVE, NOGROUND or WATER tile: where the original lets a ground effect stand. */
function openGround(x: number, z: number): boolean {
  const flag = storeRef().world?.getTerrainFlag(Math.floor(x), Math.floor(z)) ?? 0;
  return (flag & (TWFlags.NoMove | TWFlags.NoGround | TWFlags.Water)) === 0;
}

/** An `Angle[2]` in MU degrees as a model node's yaw: the conversion mirrors, so the sign flips (common/renderAngles.ts). */
const muYaw = (deg: number): number => (-deg * Math.PI) / 180;

/** `at` + `AngleMatrix((0, 0, deg))` applied to `(0, r, 0)`, flat - the original's offset on a turned axis. */
function muRotated(at: Vector3, deg: number, r: number): Vector3 {
  const a = (deg * Math.PI) / 180;
  return new Vector3(at.x - Math.sin(a) * r, at.y, at.z + Math.cos(a) * r);
}

/** Ticks of a `life`-tick effect still to run at progress `p`. */
const ticksLeft = (p: number, life: number): number => life * (1 - p);

/** `step` once the caster's clip, one of `clips`, reaches key `frame` (an `AnimationFrame` gate); after `fallback` seconds if it never does. */
const atFrame = (clips: ReadonlySet<number>, frame: number, fallback: number, step: Step): Step => (at, c) => {
  const t0 = fxNow();
  const poll = (): void => {
    if (entityGone(c.caster)) return;
    const m = c.caster.modelObject;
    if ((m && clips.has(m.CurrentAction) && m.actionFrame() >= frame) || fxNow() - t0 >= fallback) step(at, c);
    else delay(TICK, poll);
  };
  poll();
};

/** A point that sinks 0.5 cm a tick once fewer than `below` of its `life` ticks are left (the EarthQuake models' `Position[2] -= 0.5`). */
function sinking(p: Vector3, life: number, below: number): PointSource {
  const t0 = fxNow();
  return out => {
    const left = life - (fxNow() - t0) / TICK;
    return out.set(p.x, p.y - (left < below ? cm(0.5) * (below - left) : 0), p.z);
  };
}

/**
 * Earthshake runs off the Dark Horse's action 3 (GOBoid.cpp:337-341, RenderDarkHorseSkill :727-769),
 * in ticks from its start: a BITMAP_SHOCK_WAVE every 400 ms, the ground stones on horse keys 8-9.5,
 * and MODEL_SKILL_FURY_STRIKE (Kind 2) on render 19, which bursts at its LifeTime 11 and cracks the
 * ground at 10 (MoveHandlers.cpp:2955-3065).
 */
const QUAKE_WAVES = [0, 10, 20, 30] as const;
/** The stone ticks and each ring's radius, `150 cm x (WeaponLevel / 2)` with WeaponLevel wrapped to 253 on render 19. */
const QUAKE_STONES: readonly (readonly [number, number])[] = [[24, 1.5], [25, 1.5], [26, 3], [27, 3]];
const QUAKE_BURST = 19 + 9;
/** The burst point: `(-25, -80)` off the fury's position, which its swing already put `sin 135 deg x 260 x cos 80 deg` = 32 cm ahead. */
const QUAKE_AHEAD = 0.8 + 0.32;
const QUAKE_SIDE = -0.25;
/** MODEL_GROUND_STONE's smoke, BITMAP_SMOKE sub11 at Scale 2: 128 cm growing 5 % a tick, fading over 50 ticks, sinking 1 cm a tick. */
const QUAKE_SMOKE: ParticleRecipe = {
  texture: TEX.smoke,
  colour: [1, 0.8, 0.6],
  size: cm(128),
  sizeJitter: 0,
  life: ticks(50),
  lifeJitter: 0,
  box: [0.32, 0.32, 0.32],
  dir1: [-1, -0.4, -1],
  dir2: [1, -0.4, 1],
  power: 0.4,
  powerJitter: 0.5,
  endScale: 2.25,
  capacity: 128,
};
/** Graded tiers: the stones' sub11 smoke at a dust brown; at the original's (1, 0.8, 0.6) the graded buffer washed the stones out under it. */
const QUAKE_DUST: ParticleRecipe = { ...QUAKE_SMOKE, colour: [0.24, 0.21, 0.18], spin: 0.6, capacity: 192 };
/** Graded tiers: the stones' DhorSS_R pulled toward orange; the tone curve took the original's white glow to a pale beige. */
const QUAKE_STONE_HOT: RGB = [1, 0.5, 0.28];
/** Graded tiers: the burst's dust skirt, thrown flat and out along the ground. */
const QUAKE_DUST_SKIRT: ParticleRecipe = {
  ...QUAKE_DUST,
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
};
/** Graded tiers: stone chips drawn opaque in rock colour; additive, as the original draws them, they read as white paper on the graded ground. */
const QUAKE_ROCK: RGB = [0.62, 0.56, 0.5];
/** Graded tiers: embers lifting off the glowing cracks and fins. */
const QUAKE_EMBERS: ParticleRecipe = {
  texture: TEX.spark2,
  colour: [1, 0.6, 0.25],
  colourEnd: [0.7, 0.15, 0.03],
  size: 0.12,
  sizeJitter: 0.4,
  life: 0.9,
  lifeJitter: 0.4,
  box: [0.3, 0.02, 0.3],
  dir1: [-0.3, 1, -0.3],
  dir2: [0.3, 1, 0.3],
  power: 1.1,
  powerJitter: 0.5,
  gravity: -0.5,
  capacity: 256,
};
/** Graded tiers: the hot chips the burst throws. */
const QUAKE_BURST_SPARKS: ParticleRecipe = {
  ...QUAKE_EMBERS,
  size: 0.16,
  life: 0.7,
  box: [0.2, 0.1, 0.2],
  dir1: [-1, 0.6, -1],
  dir2: [1, 1.4, 1],
  power: 4,
  gravity: -7,
  capacity: 128,
};
/** `BlendMeshLight = LifeTime / 30` (EarthQuake01/04/07); the GL clamps the colour at 1. */
const quakeFade = (life: number) => (p: number): number => Math.min(1, ticksLeft(p, life) / 30);
/** 02 / 05 / 08: `(life - LifeTime) * 0.1` over the first 10 ticks, then `LifeTime * 0.1`, clamped at 1 by the GL. */
const quakeGlow = (life: number) => (p: number): number => {
  const left = ticksLeft(p, life);
  return Math.min(1, left >= life - 10 ? (life - left) * 0.1 : left * 0.1);
};

/** MODEL_STONE1/2 chips (sub0, debris.ts) thrown `1 in n` a tick for `span` ticks from `from`, within 150 cm of `at` (EarthQuake02/05). */
const quakeChips = (at: Vector3, from: number, span: number, n: number, hd = false): Step => (_p, c) =>
  delay(ticks(from), () =>
    everyTick(span, () => {
      if (Math.random() * n >= 1) return;
      const p = muRotated(at, Math.random() * 360, cm(Math.random() * 150));
      const m = Math.random() < 0.5 ? MODEL.stone : MODEL.stone2;
      effects.spawn('debris', c.scene, p, hd ? { model: m, colour: QUAKE_ROCK, blendMesh: -1 } : { model: m });
    })
  );

/** MODEL_GROUND_STONE / 2 (ZzzEffect.cpp:3480-3516, MoveHandlers.cpp:5688-5712); `hd` is the graded tiers' dust and rock chips. */
function groundStone(at: Vector3, c: SkillContext, hd = false): void {
  if (!openGround(at.x, at.z)) return;
  const second = Math.random() < 0.5;
  model({
    model: second ? MODEL.groundStone2 : MODEL.groundStone,
    scale: (second ? 1 : 1.2) + Math.floor(Math.random() * 30) / 100,
    yaw: Math.random() * Math.PI * 2,
    seconds: ticks(40),
    holdLast: true,
    blendMesh: 1,
    // Alpha x 1/1.3 a tick over the last 8.
    life: p => Math.min(1, Math.pow(1.3, ticksLeft(p, 40) - 8)),
    ...(hd ? { colour: QUAKE_STONE_HOT } : {}),
  })(at, c);
  if (hd) particles({ recipe: QUAKE_DUST_SKIRT, count: 2 })(at, c);
  // LifeTime 36..33: a smoke puff and a MODEL_STONE sub10 chip a tick at +(60, -60, 50) cm.
  const chip = new Vector3(at.x + 0.6, at.y + 0.5, at.z - 0.6);
  delay(ticks(4), () =>
    everyTick(4, () => {
      particles({ recipe: hd ? QUAKE_DUST : QUAKE_SMOKE, count: 1, height: 0.63 })(chip, c);
      const m = Math.random() < 0.5 ? MODEL.stone : MODEL.stone2;
      effects.spawn('debris', c.scene, chip, { model: m, speedScale: 2, riseCm: [28, 16], scale: 0.87, ...(hd ? { colour: QUAKE_ROCK, blendMesh: -1 } : {}) });
    })
  );
}

/** Six stones 60 degrees apart from a random start, `radius` tiles out. */
const stoneRing = (radius: number, hd = false): Step => (at, c) => {
  let a = Math.random() * 360;
  for (let i = 0; i < 6; i++) {
    a += 60;
    groundStone(muRotated(at, a, radius), c, hd);
  }
};

/** BITMAP_SHOCK_WAVE sub0: a 20-tile terrain decal shrinking a tile a tick (ZzzEffect.cpp:3538-3545, MoveHandlers.cpp:5764-5769). */
const quakeWave: Step = ring({ texture: TEX.shockwave, colour: RGBS.white, seconds: ticks(20), scale: 20, grow: 0, maxScale: 20, fadeTail: 0.001 });

/** The crack chains at the fury's LifeTime 10: 5 chains, 4 rounds of 85-99 cm (MoveHandlers.cpp:3018-3064). */
const quakeCracks = (b: Vector3, hd = false): Step => (_at, c) => {
  const pos = [0, 1, 2, 3, 4].map(() => b.clone());
  const ang = [0, 0, 0, 0, 0];
  let count = 0;
  for (let j = 0; j < 4; j++) {
    const step = cm(85 + Math.floor(Math.random() * 15));
    if (j >= 3) count = Math.floor(Math.random() * 32768);
    for (let i = 0; i < 5; i++) {
      const turn = 50 + Math.floor(Math.random() * 30);
      ang[i] += count % 2 === 0 ? turn : -turn;
      const heading = ang[i] + i * (62 + Math.floor(Math.random() * 10));
      const p = muRotated(pos[i], heading, step);
      p.y = groundAt(p.x, p.z, b.y) + cm(3);
      pos[i] = p;
      const yaw = muYaw(heading + 270);
      model({ model: MODEL.earthQuake7, seconds: ticks(40), yaw, life: quakeFade(40), follow: sinking(p, 40, 10) })(p, c);
      model({ model: MODEL.earthQuake8, seconds: ticks(40), yaw, life: quakeGlow(40), scrollU: QUAKE_SCROLL, follow: sinking(p, 40, 15) })(p, c);
      // Graded tiers: embers off each glowing step while its glow is up.
      if (hd) after(ticks(4), particles({ recipe: QUAKE_EMBERS, rate: 4, seconds: ticks(26) }))(p, c);
    }
    count++;
  }
  sfx('Sound/eRageBlow_3')(b, c);
};

/** The fury's burst at its LifeTime 11 (MoveHandlers.cpp:2955-3016), `QUAKE_AHEAD` in front of the horse. */
const quakeBurstOf = (hd: boolean): Step => (_at, c) => {
  const f = forwardOf(entityYaw(c.caster));
  const feet = entityPos(c.caster, 0, new Vector3());
  const x = feet.x + f.x * QUAKE_AHEAD - f.z * QUAKE_SIDE;
  const z = feet.z + f.z * QUAKE_AHEAD + f.x * QUAKE_SIDE;
  const ground = groundAt(x, z, feet.y);
  explosion(RGBS.white, 0.5)(new Vector3(x, ground + cm(25), z), c);
  if (hd) {
    // Graded tiers: a hot core under the white card, thrown chips and a dust skirt.
    const core = new Vector3(x, ground + 0.3, z);
    sprite({ texture: TEX.flare, colour: [1, 0.6, 0.3], size: 3.2, seconds: ticks(14), grow: 1.3, growFrom: 0.5, fadeTail: 0.7 })(core, c);
    particles({ recipe: QUAKE_BURST_SPARKS, count: 26 })(core, c);
    ringOf(particles({ recipe: QUAKE_DUST_SKIRT, count: 1 }), 10, 1.2)(new Vector3(x, ground, z), c);
  }
  // Terrain + 25 - 27: the three centre pieces sit 2 cm into the ground.
  const b = new Vector3(x, ground - cm(2), z);
  model({ model: MODEL.earthQuake3, scale: 1.5, seconds: ticks(35), blendMesh: -1, alphaTest: true, life: () => 1, follow: sinking(b, 35, 13) })(b, c);
  model({ model: MODEL.earthQuake, scale: 1.5, seconds: ticks(35), life: quakeFade(35), follow: sinking(b, 35, 10) })(b, c);
  model({ model: MODEL.earthQuake2, scale: 1.5, seconds: ticks(20), life: quakeGlow(20), scrollU: QUAKE_SCROLL, follow: sinking(b, 20, 5) })(b, c);
  quakeChips(b, 11, 5, 10, hd)(b, c);
  // EarthQuake01 while LifeTime > 15 and a multiple of 3 (ZzzEffect.cpp:7109-7112).
  for (let lt = 33; lt > 15; lt -= 3) delay(ticks(35 - lt), () => earthQuake((Math.floor(Math.random() * 8) - 4) * 0.1));
  const sub = Math.floor(Math.random() * 100);
  for (let i = 0; i < 5; i++) {
    const p = muRotated(b, sub + i * 72, cm(100 + Math.floor(Math.random() * 150)));
    if (!openGround(p.x, p.z)) continue;
    p.y = groundAt(p.x, p.z, b.y) + cm(3);
    const scale = (40 + Math.floor(Math.random() * 50)) / 100;
    const yaw = muYaw(45 + Math.floor(Math.random() * 30) - 15);
    model({ model: MODEL.earthQuake4, scale, yaw, seconds: ticks(35), life: quakeFade(35), follow: sinking(p, 35, 10) })(p, c);
    model({ model: MODEL.earthQuake5, scale, yaw, seconds: ticks(40), life: quakeGlow(40), scrollU: QUAKE_SCROLL, follow: sinking(p, 40, 15) })(p, c);
    quakeChips(p, 11, 25, 15, hd)(p, c);
    if (hd) after(ticks(3), particles({ recipe: QUAKE_EMBERS, rate: 5, seconds: ticks(30) }))(p, c);
  }
  after(TICK, quakeCracks(b, hd))(b, c);
};

/** Earthshake's whole run, at the horse (the rider's feet). `hd`: the graded tiers' look, whose stone light waits on the first ring. */
const earthshakeOf = (hd: boolean): Step => (at, c) => {
  let lit = false;
  for (const k of QUAKE_WAVES) after(ticks(k), quakeWave)(at, c);
  for (const [k, radius] of QUAKE_STONES) {
    after(ticks(k), (p, cc) => {
      if (Math.random() < 0.5) {
        stoneRing(radius, hd)(p, cc);
        if (hd && !lit) lighting.skillCue(cc.scene, 62, 'stones', cc.caster);
        lit = true;
      }
      // Horse keys 8-9.5 jolt the camera every frame (GOBoid.cpp:762).
      earthQuake((Math.floor(Math.random() * 3) - 3) * 0.7);
    })(at, c);
  }
  after(ticks(QUAKE_BURST), quakeBurstOf(hd))(at, c);
};
const earthshake = earthshakeOf(false);

/** MODEL_CIRCLE sub2's `BlendMeshLight` at `left` ticks (MoveHandlers.cpp:3786-3796). */
const circleLight = (left: number): number => (left > 240 ? (250 - left) * 0.1 : left * 0.1);
/**
 * The emblem is `(0.5, 0.5, 1) x BlendMeshLight` clamped by the GL: white while that is 2 or more,
 * blue as it falls. Drawn as a white and a blue layer whose sum is exactly the clamped colour.
 */
const emblemWhite = (p: number): number => Math.min(1, Math.max(0, circleLight(ticksLeft(p, 250)) - 1));
const emblemBlue = (p: number): number => {
  const l = circleLight(ticksLeft(p, 250));
  return l >= 2 ? 0 : l >= 1 ? 2 - l : l;
};
/** MODEL_CIRCLE_LIGHT sub3: `(0.1, 0.1, 10) x min(0.5, BlendMeshLight)`, the blue clamped at 1 (MoveHandlers.cpp:3864-3872, ZzzObject.cpp:1490). */
const curtainLife = (p: number): number => Math.min(1, 10 * Math.min(0.5, circleLight(ticksLeft(p, 250))));
/** BITMAP_FLARE_BLUE sub0 (ZzzEffectParticle.cpp:167-172, :3951-3960): 13 cm, rising from 0-2 cm a tick by 0.4 a tick up to 8. */
const FLARE_BLUE_RISE: ParticleRecipe = {
  texture: TEX.flareBlue,
  colour: RGBS.white,
  size: cm(12.8),
  sizeJitter: 0,
  life: ticks(39),
  lifeJitter: 0.23,
  box: [1.4, 0, 1.4],
  dir1: [0, 1, 0],
  dir2: [0, 1, 0],
  power: perTick(2),
  powerJitter: 1,
  gravity: 1.8,
  capacity: 128,
};
/** BITMAP_LIGHT sub0 at bone 42 (ZzzEffectParticle.cpp:3161-3166, :7943-7966): flare01 32-64 cm, Light (0.3, 0.5, 1), rising 2.5 cm a tick, shrinking out. */
const TELEPORT_HAND: ParticleRecipe = {
  texture: TEX.flare,
  colour: [0.3, 0.5, 1],
  size: cm(48),
  sizeJitter: 0.33,
  life: ticks(19),
  lifeJitter: 0.47,
  box: [0.02, 0.02, 0.02],
  dir1: [-0.15, 1, -0.15],
  dir2: [0.15, 1, 0.15],
  power: perTick(2.5),
  powerJitter: 0,
  endScale: 0.1,
  capacity: 64,
};
/** Graded tiers: the motes at a size that reads at our camera (the original's 13 cm is a pixel), rising more gently. */
const FLARE_BLUE_RISE_HD: ParticleRecipe = { ...FLARE_BLUE_RISE, size: cm(26), sizeJitter: 0.4, gravity: 1.1, spin: 1.5 };
/** Graded tiers: a soft halo round the raised hand's glow. */
const TELEPORT_HALO: ParticleRecipe = { ...TELEPORT_HAND, colour: [0.12, 0.22, 0.5], size: 1.1, sizeJitter: 0.2, endScale: 0.6 };
/** Graded tiers: the blue chips a streak throws where it lands. */
const STREAK_SPLASH: ParticleRecipe = {
  texture: TEX.flareBlue,
  colour: RGBS.white,
  size: cm(22),
  sizeJitter: 0.4,
  life: 0.45,
  lifeJitter: 0.3,
  box: [0.05, 0, 0.05],
  dir1: [-1, 0.8, -1],
  dir2: [1, 1.6, 1],
  power: 1.6,
  powerJitter: 0.4,
  gravity: -4,
  capacity: 128,
};
const TELEPORT_CLIPS: ReadonlySet<number> = new Set([
  PlayerAction.PLAYER_ATTACK_TELEPORT,
  PlayerAction.PLAYER_ATTACK_RIDE_TELEPORT,
  PlayerAction.PLAYER_FENRIR_ATTACK_DARKLORD_TELEPORT,
]);
/** The held pose after key 5.5 runs at a tenth, about 3.6 s; the glow stops with the clip or here. */
const TELEPORT_HOLD_MAX = 6;

/** Every tick the teleport clip is past key 5.5, a blue BITMAP_LIGHT at bone 42 (ZzzCharacter.cpp:4121-4129). `hd`: a halo, and the hand's light cued. */
const teleportHandOf = (hd: boolean): Step => (_at, c) => {
  const t0 = fxNow();
  let seen = false;
  let lit = false;
  let i = 0;
  const tick = (): void => {
    if (entityGone(c.caster)) return;
    const m = c.caster.modelObject;
    const on = !!m && TELEPORT_CLIPS.has(m.CurrentAction);
    if (on) seen = true;
    else if (seen || fxNow() - t0 > 1) return;
    if (on && m && m.actionFrame() > 5.5) {
      const hand = bonePos(c.caster, 42, new Vector3());
      particles({ recipe: TELEPORT_HAND, count: 1 })(hand, c);
      if (hd && i++ % 3 === 0) particles({ recipe: TELEPORT_HALO, count: 1 })(hand, c);
      if (hd && !lit) lighting.skillCue(c.scene, 63, 'hand', c.caster);
      lit = true;
    }
    if (fxNow() - t0 < TELEPORT_HOLD_MAX) delay(TICK, tick);
  };
  tick();
};
const teleportHand = teleportHandOf(false);

/**
 * BITMAP_FLARE_BLUE joint sub19 (ZzzEffectJoint.cpp:1854-1860, :5525-5533): it waits LifeTime - 25
 * ticks 6 m up, then falls 35-54 cm a tick, 5 more every tick, for its last 25. Spawned when the
 * fall starts: a waiting joint draws nothing.
 */
function blueStreak(at: Vector3, c: SkillContext, hd = false): void {
  const p = muRotated(at, Math.random() * 360, cm(Math.random() * 200));
  const wait = Math.floor(Math.random() * 50);
  const d0 = 35 + Math.floor(Math.random() * 20);
  delay(ticks(wait), () => {
    const t0 = fxNow();
    const top = p.y + 6;
    // Graded tiers: the streak stops on the ground (the original's runs on under it) and splashes there.
    const floor = hd ? groundAt(p.x, p.z, p.y) : -Infinity;
    if (hd) {
      let k = 0;
      while (cm(k * d0 + 2.5 * k * (k + 1)) < top - floor) k++;
      delay(ticks(k), () => {
        const hit = new Vector3(p.x, floor + 0.05, p.z);
        sprite({ texture: TEX.flareBlue, colour: RGBS.white, size: 0.9, seconds: ticks(7), grow: 1.8, growFrom: 0.4, fadeTail: 0.6 })(hit, c);
        particles({ recipe: STREAK_SPLASH, count: 4 })(hit, c);
      });
    }
    effects.spawn('joint', c.scene, p, {
      head: out => {
        const k = (fxNow() - t0) / TICK;
        return out.set(p.x, Math.max(floor, top - cm(k * d0 + 2.5 * k * (k + 1))), p.z);
      },
      maxTails: 20,
      width: cm(40),
      seconds: ticks(25),
      colour: RGBS.white,
      texture: TEX.flareBlue,
      fadeTail: 0.04,
    });
  });
}

/** Party Teleport at AttackTime 6 (ZzzCharacter.cpp:4384-4389, ZzzEffect.cpp:2137-2185): the emblem, the blue curtain, the motes and the falling streaks, 10 s. */
const partyCircleOf = (hd: boolean): Step => (at, c) => {
  // Both circles take the caster's o->Angle, so the emblem turns with his facing.
  const yaw = -entityYaw(c.caster);
  seq(
    model({ model: MODEL.circle, texture: TEX.magicEmblem, yaw, seconds: ticks(250), life: emblemWhite }),
    model({ model: MODEL.circle, texture: TEX.magicEmblem, yaw, colour: [0.5, 0.5, 1], seconds: ticks(250), life: emblemBlue }),
    model({ model: MODEL.circle2, yaw, colour: [0.05, 0.05, 1], seconds: ticks(250), life: curtainLife, scrollU: QUAKE_SCROLL }),
    particles({ recipe: hd ? FLARE_BLUE_RISE_HD : FLARE_BLUE_RISE, rate: 12.5, seconds: ticks(220) }),
    (p, cc) => everyTick(210, () => {
      if (Math.random() < 0.5) blueStreak(p, cc, hd);
    }),
    sfx('Sound/eSummon')
  )(at, c);
  // Graded tiers: the emblem's blue pooled on the ground under it.
  if (hd) ring({ texture: TEX.flare, colour: [0.1, 0.16, 0.42], scale: 9, seconds: ticks(250), growFrom: 0.5, fadeTail: 0.08 })(at, c);
};
const partyCircle = partyCircleOf(false);

/** Party Teleport's sheets and meshes, fetched at the packet so the circle is not late on a first cast. */
const partyCircleWarm: Step = (_at, c) => {
  for (const t of [TEX.magicEmblem, TEX.flareBlue, TEX.flare]) void effectTexture(c.scene, t);
  const world = storeRef().world;
  if (world) for (const m of [MODEL.circle, MODEL.circle2]) void warmGLTF(m, world);
};

const DL_FLASH: ReadonlySet<number> = new Set([
  PlayerAction.PLAYER_SKILL_FLASH,
  PlayerAction.PLAYER_ATTACK_RIDE_ATTACK_FLASH,
  PlayerAction.PLAYER_FENRIR_ATTACK_DARKLORD_FLASH,
]);
/** BITMAP_GATHERING sub2 rides bone 33 + 10 cm (MoveHandlers.cpp:1611-1617). */
const GATHER_LOCAL = new Vector3(0, 0, cm(10));

/**
 * Electric Spike's charge, BITMAP_GATHERING sub2 (ZzzCharacter.cpp:10514-10520, MoveHandlers.cpp:1604-1658):
 * for 20 ticks, three one-frame Shiny02 cards at the hand a tick and, every other tick, three blue
 * JOINT_THUNDER sub3 arcs from a 120 cm sphere into it (ZzzEffectJoint.cpp:1123-1129).
 */
const sparkChargeOf = (hd: boolean): Step => (_at, c) => {
  const hand: PointSource = out => boneLocalPos(c.caster, 33, GATHER_LOCAL, out, CAST_HEIGHT);
  // Graded tiers: a violet core swelling in the hand under the cards, and chips thrown off it.
  if (hd) sprite({ texture: TEX.flare, colour: [0.3, 0.28, 0.75], size: 1, seconds: ticks(20), growFrom: 0.3, grow: 1.4, fadeTail: 0.35, follow: hand })(hand(new Vector3()), c);
  everyTick(20, i => {
    if (entityGone(c.caster)) return;
    const h = hand(new Vector3());
    for (let j = 0; j < 3; j++) {
      if (i % 2 === 0) {
        const pitch = Math.random() * Math.PI * 2;
        const yaw = Math.random() * Math.PI * 2;
        const from = new Vector3(h.x - Math.sin(yaw) * Math.cos(pitch) * 1.2, h.y + Math.sin(pitch) * 1.2, h.z + Math.cos(yaw) * Math.cos(pitch) * 1.2);
        // JOINT_THUNDER sub3 ends where the hand is at its creation (MoveHandlers.cpp:1639).
        effects.spawn('joint', c.scene, from, { to: h, colour: [0.5, 0.5, 1], width: cm(10), seconds: ticks(10), segments: 10, jitter: 0.15, texture: TEX.jointThunder, textureRepeats: 2, textureScroll: 1 });
      }
      if (hd && j === 0 && i % 2 === 0) particles({ recipe: SPIKE_CHIPS, count: 2 })(h, c);
      effects.spawn('sprite', c.scene, h, {
        texture: TEX.shiny2,
        size: cm(32) * (8 + Math.floor(Math.random() * 8)) * 0.2,
        aspect: 2,
        seconds: TICK,
        rotation: Math.random() * Math.PI * 2,
        fadeTail: 0.001,
      });
    }
  });
};

const sparkCharge = sparkChargeOf(false);

/** Graded tiers: blue-white chips the charge and the bolt's tip throw. */
const SPIKE_CHIPS: ParticleRecipe = {
  texture: TEX.flare,
  colour: [0.75, 0.7, 1],
  size: 0.12,
  sizeJitter: 0.4,
  life: 0.35,
  lifeJitter: 0.4,
  box: [0.05, 0.05, 0.05],
  dir1: [-1, -0.2, -1],
  dir2: [1, 1, 1],
  power: 3,
  powerJitter: 0.5,
  gravity: -3,
  capacity: 128,
};

/** Charge ticks for a caster with no flash clip: keys 1.3 and 1.5, at 0.4 a tick halved past key 1. */
const SPARK_CHARGE_FALLBACK: readonly number[] = [3, 4];
/** Ticks the poll waits on a clip that never leaves the window. */
const SPARK_CHARGE_MAX = 40;

/**
 * A charge on every tick the flash clip's key is in [1.2, 1.6) (ZzzCharacter.cpp:10514-10520): at the
 * Dark Lord's half rate over keys 1-3, two overlapping gatherings a tick apart. The Ready sound is one
 * channel (ZzzOpenData.cpp:4885), so the second PlayBuffer only restarts it: played once here.
 */
const sparkChargesOf = (hd: boolean): Step => (at, c) => {
  const t0 = fxNow();
  let seen = false;
  let fired = 0;
  const charge = hd ? sparkChargeOf(true) : sparkCharge;
  const fire = (): void => {
    charge(at, c);
    if (fired === 0 && hd) lighting.skillCue(c.scene, 65, 'charge', c.caster);
    if (fired++ === 0) atCaster(sfx('Sound/sDarkElecSpikeReady'), CAST_HEIGHT)(at, c);
  };
  const tick = (): void => {
    if (entityGone(c.caster)) return;
    const k = Math.round((fxNow() - t0) / TICK);
    const m = c.caster.modelObject;
    if (m && DL_FLASH.has(m.CurrentAction)) {
      seen = true;
      const f = m.actionFrame();
      if (f >= 1.6) return;
      if (f >= 1.2) fire();
    } else if (seen || k > SPARK_CHARGE_FALLBACK[SPARK_CHARGE_FALLBACK.length - 1]) {
      return;
    } else if (SPARK_CHARGE_FALLBACK.includes(k)) {
      fire();
    }
    if (k < SPARK_CHARGE_MAX) delay(TICK, tick);
  };
  tick();
};
const sparkCharges = sparkChargesOf(false);

/** BITMAP_FLARE_FORCE joints: 30 tails (ZzzEffectJoint.cpp:2496-2549). */
const FORCE_TAILS = 30;
/** Tails after `k` ticks of growth: 0, 2, 4... are added a tick (`MultiUse += 2`, :6608-6624). */
const forceReveal = (k: number): number => Math.min(FORCE_TAILS, k * (k - 1));
/** `Light x 1/1.3` a tick over the last 10. */
const forceLife = (life: number) => (p: number): number => Math.min(1, Math.pow(1.3, ticksLeft(p, life) - 10));
/** `Luminosity = (NumTails - 1 - j) / MaxTails * 2` per quad (:7251-7257): bright at the tip, black at the hand. */
const forceShade = (i: number): number => (2 * i) / FORCE_TAILS;

/**
 * The bolt at key 5.5 (ZzzCharacter.cpp:4390-4404, ZzzEffect.cpp:3418-3426): five FLARE_FORCE joints
 * from 90 cm ahead and 100 cm up. Tail n sits `n^2 + 2n` cm down the facing (steps 3, 5, 7... cm);
 * sub0 is the 250 cm straight ribbon, sub1-4 corkscrew round it at `80 - 2.5n` cm, turning -20 deg a
 * tail from below (sub1/2, after a 2-4 tick wait) and above (sub3/4, which overlap) (:6625-6668).
 */
const sparkBoltOf = (hd: boolean): Step => (_at, c) => {
  const f = forwardOf(entityYaw(c.caster));
  const fwd = new Vector3(f.x, 0, f.z);
  const right = new Vector3(-f.z, 0, f.x);
  const act = c.caster.modelObject?.CurrentAction;
  const lift = act === PlayerAction.PLAYER_ATTACK_RIDE_ATTACK_FLASH ? cm(80) : act === PlayerAction.PLAYER_FENRIR_ATTACK_DARKLORD_FLASH ? cm(40) : 0;
  const s = entityPos(c.caster, 1 + lift, new Vector3()).addInPlace(fwd.scale(0.9));
  const axis = (n: number): Vector3 => s.add(fwd.scale(cm(n * n + 2 * n)));
  const base = { texture: TEX.jointThunder, colour: [1, 0.8, 1] as RGB, reveal: forceReveal, uPerPoint: 1 / 14, scroll: 1, shade: forceShade, side: right };
  const main: Vector3[] = [];
  for (let n = 0; n < FORCE_TAILS; n++) main.push(axis(n));
  effects.spawn('path', c.scene, s, { ...base, points: main, width: cm(250), seconds: ticks(20), life: forceLife(20) });
  for (const sign of [1, 1, -1, -1]) {
    const wait = sign > 0 ? 2 + Math.floor(Math.random() * 3) : 0;
    const points: Vector3[] = [];
    for (let n = 0; n < FORCE_TAILS; n++) {
      const r = cm(80 - 2.5 * n) * sign;
      const t = ((180 - 20 * n) * Math.PI) / 180;
      points.push(axis(n).addInPlace(right.scale(Math.sin(t) * r)).addInPlaceFromFloats(0, Math.cos(t) * r, 0));
    }
    effects.spawn('path', c.scene, s, { ...base, points, width: 1, wait: ticks(wait), seconds: ticks(20 + wait), life: forceLife(20 + wait) });
  }
  sfx('Sound/sDarkElecSpike')(s, c);
  if (hd) sparkBoltHead(main, c);
};
const sparkBolt = sparkBoltOf(false);

/**
 * Graded tiers: the bolt's growing tip carries a white-violet head that rides the reveal out, sheds
 * chips as each run of tails appears, and flares where the bolt stops; its light is cued here.
 */
function sparkBoltHead(main: readonly Vector3[], c: SkillContext): void {
  lighting.skillCue(c.scene, 65, 'bolt', c.caster);
  const t0 = fxNow();
  const tip: PointSource = out => out.copyFrom(main[Math.max(0, forceReveal(Math.floor((fxNow() - t0) / TICK)) - 1)]);
  sprite({ texture: TEX.flare, colour: [0.8, 0.65, 1], size: 1.6, seconds: ticks(16), fadeTail: 0.5, follow: tip })(main[0], c);
  let shown = 0;
  everyTick(7, k => {
    const n = forceReveal(k);
    if (n > shown) particles({ recipe: SPIKE_CHIPS, count: 3 })(main[n - 1], c);
    if (n >= FORCE_TAILS && shown < FORCE_TAILS) {
      sprite({ texture: TEX.flare, colour: [0.9, 0.8, 1], size: 2.6, seconds: ticks(10), grow: 1.5, growFrom: 0.5, fadeTail: 0.7 })(main[n - 1], c);
      particles({ recipe: SPIKE_CHIPS, count: 14 })(main[n - 1], c);
    }
    shown = n;
  });
}

/** Keys 7-8, a tick each: two MODEL_DARKLORD_SKILL sub2 at the weapon's link bone, Light (0.8, 0.5, 1), angles (180, 45, 0) and (0, 0, yaw) (ZzzCharacter.cpp:10541-10551). */
const sparkAfterglow: Step = (_at, c) =>
  everyTick(3, i => {
    const m = c.caster.modelObject;
    const frame = m && DL_FLASH.has(m.CurrentAction) ? m.actionFrame() : 7 + i * 0.4;
    if (frame >= 8 || entityGone(c.caster)) return;
    const p = bonePos(c.caster, 33, new Vector3(), CAST_HEIGHT);
    const glow = { model: MODEL.darkLordSkill, colour: [0.8, 0.5, 1] as RGB, scale: 0.2, seconds: ticks(12), fadeTail: 0.001 };
    // The (180, ...) pitch only mirrors the flat card; its 45 degree tilt is the roll.
    model({ ...glow, roll: muYaw(45) })(p, c);
    model({ ...glow, yaw: -entityYaw(c.caster) })(p, c);
  });
// Add Critical (64), Removal Buff (72), Chaotic Diseier (238).

/**
 * An MU `o->Angle` in degrees as a model node's `pitch` / `yaw` / `roll`. `AngleMatrix` is
 * Rz.Ry.Rx; the model conversion swaps y and z, which turns it into Ry(-a2).Rz(-a1).Rx(-a0).
 */
function muAngle(a0: number, a1: number, a2: number): { pitch: number; yaw: number; roll: number } {
  const m = Matrix.RotationX(-a0 * DEG).multiply(Matrix.RotationZ(-a1 * DEG)).multiply(Matrix.RotationY(-a2 * DEG));
  const e = Quaternion.FromRotationMatrix(m).toEulerAngles();
  return { pitch: e.x, yaw: e.y, roll: e.z };
}

/** MODEL_DARKLORD_SKILL sub0 / sub1: `Angle (45, 45 - 90 x SubType, 0)` (ZzzEffect.cpp:3449-3470). */
const CRIT_ANGLES = [muAngle(45, 45, 0), muAngle(45, -45, 0)] as const;
const CRIT_TINT: RGB = [1, 0.6, 0.3];
const ARROWS = 15;
const BOLT = 7;
/** eBuff_Cloaking: the buff pulse skips a cloaked body (ZzzCharacter.cpp:10030). */
const CLOAKING = 18;

interface CritHand {
  bone: number;
  sub: 0 | 1;
  bow: boolean;
}

/**
 * Weapon[0] (right, link bone 33) and Weapon[1] (left, 42) with Add Critical's skips: no card at a
 * right hand holding arrows, or a left hand holding bolts or a shield (ZzzCharacter.cpp:4370-4381).
 * `held`: the buff pulse also skips an empty hand (:10039, :10052).
 */
function critHands(e: Entity, held: boolean): CritHand[] {
  const right = weaponsOf(e)?.rightHand ?? null;
  const left = weaponsOf(e)?.leftHand ?? null;
  const out: CritHand[] = [];
  if ((!held || right) && !(right?.group === GROUP_BOW && right.num === ARROWS)) out.push({ bone: RIGHT_HAND_BONE, sub: 0, bow: right?.group === GROUP_BOW });
  if ((!held || left) && !(left?.group === GROUP_BOW && left.num === BOLT) && left?.group !== GROUP_SHIELD) out.push({ bone: LEFT_HAND_BONE, sub: 1, bow: left?.group === GROUP_BOW });
  return out;
}

/** MODEL_DARKLORD_SKILL: KingS_R at Scale 0.2 in the Light (1, 0.6, 0.3), 10 ticks, left where it was made (ZzzObject.cpp:948-953). */
function critCard(scene: Scene, e: Entity, hand: CritHand): void {
  effects.spawn('model', scene, bonePos(e, hand.bone, new Vector3(), CAST_HEIGHT), {
    model: MODEL.darkLordSkill,
    colour: CRIT_TINT,
    scale: 0.2,
    seconds: ticks(10),
    fadeTail: 0.001,
    ...CRIT_ANGLES[hand.sub],
  });
}

/** Graded tiers: hot chips the critical card throws off the hand. */
const CRIT_SPARKS: ParticleRecipe = {
  texture: TEX.spark2,
  colour: [1, 0.72, 0.38],
  colourEnd: [0.8, 0.25, 0.05],
  size: 0.1,
  sizeJitter: 0.4,
  life: 0.45,
  lifeJitter: 0.4,
  box: [0.04, 0.04, 0.04],
  dir1: [-1, -0.2, -1],
  dir2: [1, 1.2, 1],
  power: 2.2,
  powerJitter: 0.5,
  gravity: -3,
  capacity: 128,
};
/** Graded tiers: embers lifting off the buff's burning helices. */
const CRIT_EMBERS: ParticleRecipe = { ...CRIT_SPARKS, size: 0.08, life: 0.6, box: [0.15, 0.1, 0.15], dir1: [-0.3, 1, -0.3], dir2: [0.3, 1, 0.3], power: 0.6, gravity: 0.4, capacity: 256 };

/** Graded tiers: a hot core under the card at the hand and a spray of chips. */
function critHandFlare(scene: Scene, e: Entity, hand: CritHand): void {
  const follow: PointSource = out => bonePos(e, hand.bone, out, CAST_HEIGHT);
  const p = follow(new Vector3());
  effects.spawn('sprite', scene, p, { texture: TEX.flare, colour: [1, 0.55, 0.25], size: 0.9, seconds: ticks(10), growFrom: 0.4, grow: 1.3, fadeTail: 0.6, follow });
  effects.spawn('particles', scene, p, { recipe: CRIT_SPARKS, count: 10 });
}

/** Graded tiers: a warm glow in the hand under each pulse's helices, and embers lifting off them. */
function critPulseGlow(scene: Scene, e: Entity, hand: CritHand): void {
  const follow: PointSource = out => bonePos(e, hand.bone, out, CAST_HEIGHT);
  const p = follow(new Vector3());
  effects.spawn('sprite', scene, p, { texture: TEX.flare, colour: [0.55, 0.3, 0.12], size: 0.75, seconds: ticks(HELIX_MOVES), growFrom: 0.6, fadeTail: 0.45, follow });
  effects.spawn('particles', scene, p, { recipe: CRIT_EMBERS, rate: 14, seconds: ticks(HELIX_MOVES - 2), follow });
}

/** The skill at AttackTime 15, 14 ticks after the packet: a card at each hand and SOUND_CRITICAL (ZzzCharacter.cpp:4366-4383). `hd`: a hot core and sparks at each card. */
const critCastOf = (hd: boolean): Step => after(ticks(14), (at, c) => {
  if (entityGone(c.caster)) return;
  for (const hand of critHands(c.caster, false)) {
    critCard(c.scene, c.caster, hand);
    if (hd) critHandFlare(c.scene, c.caster, hand);
  }
  atCaster(sfx('Sound/sDarkCritical'))(at, c);
});
const critCast = critCastOf(false);

/** FLARE_FORCE sub5-7 move 16 times, one tail more each (ZzzEffectJoint.cpp:2551-2573, :6532-6592). */
const HELIX_MOVES = 16;
/** `Light x 1/1.5` a move once LifeTime is under 7. */
const helixLight = (k: number): number => (k >= 9 ? Math.pow(1.5, 8 - k) : 1);
/** Centimetres along the link bone's Y of axis point `i`: from +20, stepping back 4 cm growing 0.1 a point; a bow takes no step. */
const helixAlong = (i: number, bow: boolean): number => (bow ? 20 : 20 - 4 * (i + 1) - 0.05 * i * (i + 1));

const helixLocal = new Vector3();
const helixAxis = new Vector3();

/** A bone's frame axis `local` in the world, unit (the tail matrix `BoneTransform[0]`). */
function boneAxis(e: Entity, bone: number, local: Vector3, out: Vector3): boolean {
  const node = e.modelObject?.gltf?.skeleton?.bones[bone + 1]?.getTransformNode();
  if (!node) return false;
  Vector3.TransformNormalToRef(local, node.getWorldMatrix(), out);
  out.normalize();
  return true;
}

/**
 * One FLARE_FORCE sub5/6/7 on a hand, laid anew every move: point i steps down the link bone and
 * sits 30 cm out, the radius shrinking 0.15 cm a point over the whole joint's life, turned about the
 * world X axis from SubType x 90 deg by +-40 deg a point. Fire04, 20 cm wide, Light (1, 0.8, 1).
 */
function critHelix(scene: Scene, e: Entity, hand: CritHand, sub: 5 | 6 | 7): void {
  const points = Array.from({ length: HELIX_MOVES }, () => new Vector3());
  const turn = sub % 2 ? 40 : -40;
  effects.spawn('path', scene, bonePos(e, hand.bone, new Vector3(), CAST_HEIGHT), {
    points,
    texture: TEX.fire4,
    colour: [1, 0.8, 1],
    width: cm(20),
    seconds: ticks(HELIX_MOVES),
    life: p => helixLight(Math.floor(p * HELIX_MOVES)),
    rebuild: (t, pts, _widths, axes) => {
      if (entityGone(e)) return 0;
      const k = Math.min(HELIX_MOVES - 1, Math.floor(t / TICK));
      let r = 30 - (0.15 * k * (k + 1)) / 2;
      let a = sub * 90;
      for (let i = 0; i <= k; i++) {
        a += turn;
        const p = boneLocalPos(e, hand.bone, helixLocal.set(0, cm(helixAlong(i, hand.bow)), 0), pts[i], CAST_HEIGHT);
        // Rx(a) applied to (0, 0, r): MU (0, -r sin a, r cos a), MU y being this client's z.
        p.y += cm(r * Math.cos(a * DEG));
        p.z -= cm(r * Math.sin(a * DEG));
        r -= 0.15;
      }
      if (boneAxis(e, 0, helixAxis.set(1, 0, 0), axes.side)) boneAxis(e, 0, helixAxis.set(0, 0, 1), axes.up);
      return k + 1;
    },
  });
}

/** The BITMAP_FLARE (Flare.jpg, 64 px x `Light / 2`) each helix leaves on every second axis point, one per helix, stacked. */
function critFlares(scene: Scene, e: Entity, hand: CritHand): void {
  for (let i = 0; i < HELIX_MOVES; i += 2) {
    const along = cm(helixAlong(i, hand.bow));
    const follow: PointSource = out => boneLocalPos(e, hand.bone, helixLocal.set(0, along, 0), out, CAST_HEIGHT);
    const life = HELIX_MOVES - i;
    delay(ticks(i), () => {
      if (entityGone(e)) return;
      effects.spawn('sprite', scene, follow(new Vector3()), { texture: TEX.flareBig, colour: [1, 0.8, 1], size: cm(32), count: 3, seconds: ticks(life), fadeTail: Math.min(1, 7 / life), follow });
    });
  }
}

/**
 * Critical Damage's body look, every 1.2 s while it holds and the body is not cloaked
 * (ZzzCharacter.cpp:10029-10066): at each hand holding an item, BITMAP_FLARE_FORCE sub1 (three
 * helices, ZzzEffect.cpp:3431-3436) and, 1 time in 20, the MODEL_DARKLORD_SKILL card; SOUND_CRITICAL.
 */
export function critPulse(scene: Scene, e: Entity): void {
  if (!e.charAppearance || e.buffs?.has(CLOAKING) || entityGone(e)) return;
  const card = Math.floor(Math.random() * 20) === 0;
  // PKKey is the weapon type, and it stays set once a bow was seen (right hand first).
  let bow = false;
  const hd = tierIndex() >= ENHANCED_TIER;
  for (const hand of critHands(e, true)) {
    bow = bow || hand.bow;
    const h = { ...hand, bow };
    for (const sub of [5, 6, 7] as const) critHelix(scene, e, h, sub);
    critFlares(scene, e, h);
    if (card) critCard(scene, e, h);
    if (hd) critPulseGlow(scene, e, h);
  }
  if (hd) lighting.skillCue(scene, 64, 'pulse', e);
  playSfx('Sound/sDarkCritical', entityPos(e, CAST_HEIGHT, new Vector3()), { bus: COMBAT_BUS });
}

/** Removal Buff fires once the caster's clip passes key 3.5, or at AttackTime 15 (ZzzCharacter.cpp:2927-2931). */
const REMOVAL_CLIPS: ReadonlySet<number> = new Set([
  PlayerAction.PLAYER_SKILL_VITALITY,
  PlayerAction.PLAYER_ATTACK_RIDE_ATTACK_MAGIC,
  PlayerAction.PLAYER_SKILL_RIDER,
  PlayerAction.PLAYER_SKILL_RIDER_FLY,
  PlayerAction.PLAYER_FENRIR_ATTACK_MAGIC,
]);
/** The six MODEL_SPEARSKILL joints: Angle[2], height over the feet in cm, SubType (ZzzCharacter.cpp:4323-4338). */
const REMOVAL_BANDS = [
  [45, 100, 5],
  [135, 90, 6],
  [225, 80, 7],
  [90, 80, 5],
  [180, 70, 6],
  [270, 60, 7],
] as const;
const REMOVAL_TINTS: Record<5 | 6 | 7, RGB> = { 5: [1, 1, 0.8], 6: [1, 0.8, 1], 7: [0.8, 1, 1] };
/** LifeTime 60: 61 moves of three tails; 30 tails kept. */
const REMOVAL_MOVES = 61;
const REMOVAL_TAILS = 30;
/** `Light x 1/1.2` a move once LifeTime is under 10. */
const removalLight = (k: number): number => (k > 50 ? Math.pow(1.2, 50 - k) : 1);

interface RemovalPath {
  /** Every tail the joint lays, in cm off its start: x, z, climb, width. */
  x: Float32Array;
  z: Float32Array;
  y: Float32Array;
  w: Float32Array;
  /** The tail on which Weapon reaches 40 (the shock wave), and Angle[2] then. */
  ring: number;
  /** The tail on which the band first swings through the caster (Weapon 0 to 1). */
  flip: number;
  ringYaw: number;
}

/**
 * MODEL_SPEARSKILL sub5-7's path (ZzzEffectJoint.cpp:1597-1630, :4344-4391), three substeps a move:
 * yaw +10, radius x0.95 from 800 cm until it flips to -30 (Weapon 1-19, width held at 40), then the
 * start climbs 5 cm a substep, and past Weapon 40 the radius runs out 20 cm and the width grows 15
 * a substep while the yaw falls back 5. The width loses 5 a move throughout.
 */
function removalPath(yaw0: number): RemovalPath {
  const n = 1 + REMOVAL_MOVES * 3;
  const path: RemovalPath = { x: new Float32Array(n), z: new Float32Array(n), y: new Float32Array(n), w: new Float32Array(n), ring: -1, ringYaw: 0, flip: -1 };
  let a = yaw0;
  let d = 800;
  let weapon = 0;
  let s = 170;
  let climb = 0;
  let i = 0;
  const put = (): void => {
    path.x[i] = -Math.sin(a * DEG) * d;
    path.z[i] = Math.cos(a * DEG) * d;
    path.y[i] = climb;
    path.w[i] = Math.abs(s);
    i++;
  };
  put();
  for (let k = 0; k < REMOVAL_MOVES; k++) {
    for (let j = 0; j < 3; j++) {
      a += 10;
      put();
      if (weapon === 0) {
        d *= 0.95;
        if (d < 10) d = -10;
      }
      if (weapon > 40) {
        d -= 20;
        a -= 5;
        s += 15;
      }
      if (d < 0) {
        if (weapon === 0) path.flip = i - 1;
        if (weapon === 40) {
          path.ring = i - 1;
          path.ringYaw = a;
        }
        weapon++;
        if (weapon < 20) {
          d = -30;
          s = 40;
        } else climb += 5;
      }
    }
    s -= 5;
  }
  return path;
}

const REMOVAL_PATHS = REMOVAL_BANDS.map(([yaw]) => removalPath(yaw));

/**
 * Graded tiers: the widest a band grows, in cm. The original's run out to 7 m, and Flare02's haze
 * over that height washed the graded view into flat grey sheets with straight ends.
 */
const REMOVAL_WIDTH_HD = 160;
/** Graded tiers: tails over which a band's ends fade, so it tapers instead of ending on the sheet's straight edge. */
const REMOVAL_ROOT_FADE = 9;
const REMOVAL_HEAD_FADE = 4;
const removalEndFade = (i: number): number => Math.min(1, (i + 1) / REMOVAL_ROOT_FADE, (REMOVAL_TAILS - i) / REMOVAL_HEAD_FADE);
/** Graded tiers: glints the band heads shed. */
const REMOVAL_GLINTS: ParticleRecipe = {
  texture: TEX.flare,
  colour: [0.95, 0.92, 1],
  colourEnd: [0.5, 0.45, 0.7],
  size: 0.16,
  sizeJitter: 0.5,
  life: 0.55,
  lifeJitter: 0.4,
  box: [0.1, 0.15, 0.1],
  dir1: [-0.3, 0.2, -0.3],
  dir2: [0.3, 0.8, 0.3],
  power: 0.5,
  powerJitter: 0.5,
  gravity: 0.3,
  capacity: 384,
};
/** Graded tiers: the glints the shock rings throw out flat as they leave. */
const REMOVAL_RING_GLINTS: ParticleRecipe = { ...REMOVAL_GLINTS, size: 0.2, life: 0.7, box: [0.2, 0.05, 0.2], dir1: [-1, 0.05, -1], dir2: [1, 0.35, 1], power: 5, gravity: -1, capacity: 128 };

/**
 * Removal Buff's six bands round where the caster stands: Flare02 (REPEAT) additive, a single
 * vertical face (RENDER_FACE_ONE is the tail's Z pair), the last 30 tails. Sub5 / sub6 each drop a
 * BITMAP_SHOCK_WAVE sub3 when Weapon reaches 40: 1 to 31 tiles over 15 ticks, the band's Light.
 * `hd`: the graded tiers' tapered, width-capped bands with a glint at each head, the flash where they
 * swing through the caster, the rings' glints, and the light cues.
 */
const removalBandsOf = (hd: boolean): Step => (_at, c) => {
  const feet = entityPos(c.caster, 0, new Vector3());
  if (hd) lighting.skillCue(c.scene, 72, 'bands', c.caster);
  REMOVAL_BANDS.forEach(([, height, sub], b) => {
    const path = REMOVAL_PATHS[b];
    const tint = REMOVAL_TINTS[sub];
    const n = path.x.length;
    const head = new Vector3(feet.x + cm(path.x[0]), feet.y + cm(height), feet.z + cm(path.z[0]));
    effects.spawn('path', c.scene, feet, {
      points: Array.from({ length: REMOVAL_TAILS }, () => new Vector3()),
      texture: TEX.flare2,
      colour: tint,
      uPerPoint: 1 / (REMOVAL_TAILS - 1),
      faces: 'vertical',
      seconds: ticks(REMOVAL_MOVES),
      life: p => removalLight(Math.floor(p * REMOVAL_MOVES)),
      ...(hd ? { shade: removalEndFade } : {}),
      rebuild: (t, pts, widths) => {
        // The first move runs as the joint is made; its substeps are spread over each tick.
        const made = Math.min(n, 4 + Math.floor((3 * t) / TICK));
        const count = Math.min(REMOVAL_TAILS, made);
        for (let j = 0; j < count; j++) {
          const i = made - count + j;
          pts[j].set(feet.x + cm(path.x[i]), feet.y + cm(height + path.y[i]), feet.z + cm(path.z[i]));
          widths[j] = cm(hd ? Math.min(path.w[i], REMOVAL_WIDTH_HD) : path.w[i]);
        }
        if (hd) head.copyFrom(pts[count - 1]);
        return count;
      },
    });
    if (hd) {
      const follow: PointSource = out => out.copyFrom(head);
      effects.spawn('sprite', c.scene, head, { texture: TEX.flare, colour: [tint[0] * 0.55, tint[1] * 0.55, tint[2] * 0.55], size: 0.8, seconds: ticks(REMOVAL_MOVES - 6), fadeTail: 0.25, follow });
      effects.spawn('particles', c.scene, head, { recipe: REMOVAL_GLINTS, rate: 18, seconds: ticks(REMOVAL_MOVES - 8), follow });
    }
    if (sub !== 7) {
      after(ticks(Math.floor((path.ring - 1) / 3)), ring({ texture: TEX.shockwave, colour: tint, scale: 1, grow: 31, maxScale: 31, seconds: ticks(15), spinFrom: -path.ringYaw, fadeTail: 0.001 }))(feet, c);
    }
  });
  if (hd) {
    // The bands swing through the caster: a pale flash at his chest and a soft pool under him.
    const chest = new Vector3(feet.x, feet.y + 1, feet.z);
    after(ticks(Math.floor((REMOVAL_PATHS[0].flip - 4) / 3)), sprite({ texture: TEX.flare, colour: [0.8, 0.76, 0.9], size: 2.2, seconds: ticks(14), growFrom: 0.3, grow: 1.2, fadeTail: 0.7 }))(chest, c);
    ring({ texture: TEX.flare, colour: [0.22, 0.2, 0.28], scale: 5, seconds: ticks(REMOVAL_MOVES), growFrom: 0.4, fadeTail: 0.3 })(feet, c);
    // The first shock ring: its glints thrown out flat, and the light's wide flash.
    after(ticks(Math.floor((REMOVAL_PATHS[0].ring - 1) / 3)), (p, cc) => {
      lighting.skillCue(cc.scene, 72, 'ring', cc.caster);
      sprite({ texture: TEX.flare, colour: [0.9, 0.86, 1], size: 3, seconds: ticks(10), growFrom: 0.4, grow: 1.6, fadeTail: 0.7, height: 0.4 })(p, cc);
      particles({ recipe: REMOVAL_RING_GLINTS, count: 36, height: 0.3 })(p, cc);
    })(feet, c);
  }
  // SOUND_BMS_MAGIC_REMOVAL is loaded on the Battle Castle map only (MapManager.cpp:251-276).
  if (storeRef().world?.mapIndex === ENUM_WORLD.WD_30BATTLECASTLE) sfx('Sound/battlecastle/sDMagicCancel')(feet, c);
};

const removalBuff: Step = atFrame(REMOVAL_CLIPS, 3.5, ticks(14), removalBandsOf(false));
const removalBuffHd: Step = atFrame(REMOVAL_CLIPS, 3.5, ticks(14), removalBandsOf(true));

/**
 * Chaotic Diseier's body: 5 BITMAP_SHINY+6 sub3 for 24 ticks, each drawing a one-frame dark shiny05
 * (64 px x 2, Light 0.5) at a random bone 20 cm along the facing every tick (ZzzEffect.cpp:1251-1260,
 * :6825-6832). One card per emitter that jumps to a new bone each tick.
 */
const chaoticStars: Step = (_at, c) => {
  const t0 = fxNow();
  for (let s = 0; s < 5; s++) {
    let tick = -1;
    let bone = 0;
    const follow: PointSource = out => {
      const k = Math.floor((fxNow() - t0) / TICK);
      if (k !== tick) {
        tick = k;
        const n = (c.caster.modelObject?.gltf?.skeleton?.bones.length ?? 0) - 1;
        bone = n > 0 ? Math.floor(Math.random() * n) : 0;
      }
      bonePos(c.caster, bone, out, CAST_HEIGHT);
      const f = forwardOf(entityYaw(c.caster));
      out.x += f.x * cm(20);
      out.z += f.z * cm(20);
      return out;
    };
    effects.spawn('sprite', c.scene, follow(new Vector3()), { texture: TEX.shiny5, blend: 'subtract', colour: [0.5, 0.5, 0.5], size: cm(128), seconds: ticks(24), fadeTail: 0.001, follow });
  }
};

/**
 * BITMAP_SMOKE sub59 off each ribbon head every move: 41-81 cm, +0.09 scale a tick, LT 40, rising 6-9 cm a
 * tick, subtracting smoke01 x `LT / 40 x 0.9` (ZzzEffectParticle.cpp:1481-1486, :5646-5649). Drawn as black
 * over smoke02's alpha, held to 0.2: smoke01 peaks at 0.28 luminance where smoke02's alpha reaches 0.89.
 */
const CHAOS_SMOKE: ParticleRecipe = {
  texture: TEX.smokeAlpha,
  softEdge: true,
  colour: [0, 0, 0],
  size: cm(61),
  sizeJitter: 0.33,
  life: ticks(40),
  lifeJitter: 0,
  box: [0, 0, 0],
  dir1: [0, 1, 0],
  dir2: [0, 1, 0],
  power: perTick(7.6),
  powerJitter: 0.2,
  gravity: 0,
  endScale: 4.8,
  blend: 'alpha',
  alpha: 0.2,
  capacity: 384,
};
/** Graded tiers: black ash flecks the ribbon heads shed, drifting down. */
const CHAOS_ASH: ParticleRecipe = {
  ...CHAOS_SMOKE,
  size: 0.14,
  sizeJitter: 0.5,
  life: 0.9,
  lifeJitter: 0.4,
  box: [0.15, 0.2, 0.15],
  dir1: [-0.4, -0.2, -0.4],
  dir2: [0.4, 0.3, 0.4],
  power: 0.4,
  powerJitter: 0.5,
  gravity: -0.6,
  spin: 3,
  endScale: 0.6,
  alpha: 0.8,
  capacity: 256,
};
/** Graded tiers: the dark wake each MODEL_DESAIR drags. */
const CHAOS_WAKE: ParticleRecipe = { ...CHAOS_SMOKE, size: 0.4, sizeJitter: 0.3, life: 0.5, lifeJitter: 0.3, power: 0.15, endScale: 2.2, spin: 1, alpha: 0.3, capacity: 256 };
/** Graded tiers: the bomb's dark smoke thrown out low along the ground. */
const CHAOS_BURST: ParticleRecipe = {
  ...CHAOS_SMOKE,
  size: 0.6,
  sizeJitter: 0.35,
  life: 0.9,
  lifeJitter: 0.3,
  box: [0.1, 0.05, 0.1],
  dir1: [-1, 0.05, -1],
  dir2: [1, 0.3, 1],
  power: 2.2,
  powerJitter: 0.4,
  gravity: 0,
  spin: 1.2,
  endScale: 3,
  alpha: 0.35,
  capacity: 128,
};
/** Graded tiers: black chips the bomb throws up. */
const CHAOS_BURST_ASH: ParticleRecipe = { ...CHAOS_ASH, size: 0.12, life: 0.8, box: [0.1, 0.1, 0.1], dir1: [-1, 0.8, -1], dir2: [1, 1.8, 1], power: 3, gravity: -5, capacity: 128 };
/** BITMAP_2LINE_GHOST sub0 keeps 26 tails (ZzzEffectJoint.cpp:602-622). */
const GHOST_TAILS = 26;
/** MODEL_DESAIR sheds its two feathers on LifeTime 50, 40 ... 10 (EffectBehaviors.cpp:31-46). */
const DESAIR_DROPS = [2, 12, 22, 32, 42] as const;

/** MODEL_FEATHER sub2/3 (ZzzEffect.cpp:4692-4730, :8350-8395): dark, +-40 cm off the bird, any angle, 100 ticks, alpha, light and size x0.97 a tick. */
function chaoticFeather(c: SkillContext, at: Vector3): void {
  const jitter = (): number => cm((Math.floor(Math.random() * 20) - 10) * 4);
  const angle = (): number => Math.floor(Math.random() * 360);
  model({
    model: MODEL.feather,
    blend: 'subtract',
    colour: RGBS.white,
    scale: 1.4 * (1 + (Math.floor(Math.random() * 20) - 10) * 0.03),
    grow: Math.pow(0.97, 100),
    alpha: 0.6 + Math.floor(Math.random() * 10) * 0.02,
    seconds: ticks(100),
    life: p => Math.pow(0.97, 200 * p),
    spin: (Math.floor(Math.random() * 10) - 5) * 25 * DEG,
    ...muAngle(angle(), angle(), angle()),
  })(new Vector3(at.x + jitter(), at.y + jitter(), at.z + jitter()), c);
}

/**
 * One BITMAP_2LINE_GHOST sub0 (ZzzEffectJoint.cpp:602-622, :3707-3719): from the caster +-119 cm
 * along the world X and 49-108 cm up, it flies the caster's facing at 40-59 cm a tick for 67 or 75
 * ticks, weaving +10 deg a tick while `LifeTime % 16 <= 7` and -10 after; 2line_gost, dark,
 * 21-220 cm wide. Two in three carry a MODEL_DESAIR (Light 0.5 on the ribbon).
 */
function chaoticGhost(c: SkillContext, feet: Vector3, yaw: number, hd = false): void {
  const life = Math.random() < 0.5 ? 67 : 75;
  const moves = life + 1;
  const v = cm(40 + Math.floor(Math.random() * 20));
  const width = cm(20 + Math.floor(Math.random() * 200) + 1);
  const carrier = Math.floor(Math.random() * 3) < 2;
  const xs = new Float32Array(moves + 1);
  const zs = new Float32Array(moves + 1);
  xs[0] = feet.x + cm(-119 + Math.floor(Math.random() * 240));
  zs[0] = feet.z;
  const y = feet.y + cm(49 + Math.floor(Math.random() * 60));
  let a = yaw;
  for (let k = 0; k < moves; k++) {
    xs[k + 1] = xs[k] + Math.sin(a) * v;
    zs[k + 1] = zs[k] - Math.cos(a) * v;
    a += ((life - k) % 16 <= 7 ? 10 : -10) * DEG;
  }
  const t0 = fxNow();
  // The first move runs as the joint is made.
  const head: PointSource = out => {
    const f = Math.min(moves, 1 + (fxNow() - t0) / TICK);
    const k = Math.min(moves - 1, Math.floor(f));
    const u = f - k;
    return out.set(xs[k] + (xs[k + 1] - xs[k]) * u, y, zs[k] + (zs[k + 1] - zs[k]) * u);
  };
  const at = head(new Vector3());
  const shade = carrier ? 0.5 : 1;
  effects.spawn('joint', c.scene, at, { head, maxTails: GHOST_TAILS, width, colour: [shade, shade, shade], blend: 'subtract', texture: TEX.twoLineGhost, seconds: ticks(moves), fadeTail: 0.01 });
  effects.spawn('particles', c.scene, at, { recipe: CHAOS_SMOKE, rate: 25, seconds: ticks(moves), follow: head });
  if (hd) effects.spawn('particles', c.scene, at, { recipe: CHAOS_ASH, rate: 8, seconds: ticks(moves - 6), follow: head });
  if (!carrier) return;
  if (hd) effects.spawn('particles', c.scene, at, { recipe: CHAOS_WAKE, rate: 22, seconds: ticks(50), follow: head });
  // MODEL_DESAIR: LT 52, Scale 1.4, RENDER_DARK at Light 1, on the ribbon's head and heading (EffectRegistry.cpp:48-53, ZzzObject.cpp:1507-1511).
  model({ model: MODEL.desair, scale: 1.4, seconds: ticks(52), blend: 'subtract', colour: RGBS.white, follow: head, yaw: -yaw, aim: true, aimYaw: Math.PI, fadeTail: 0.001 })(at, c);
  for (const k of DESAIR_DROPS) {
    delay(ticks(k), () => {
      const p = head(new Vector3());
      chaoticFeather(c, p);
      chaoticFeather(c, p);
    });
  }
}

/** The eight ribbons, heading where the caster faces. `hd`: ash off each head and a wake behind each bird. */
const chaoticGhostsOf = (hd: boolean): Step => (_at, c) => {
  const feet = entityPos(c.caster, 0, new Vector3());
  const yaw = entityYaw(c.caster);
  for (let i = 0; i < 8; i++) chaoticGhost(c, feet, yaw, hd);
};
const chaoticGhosts = chaoticGhostsOf(false);

/**
 * CreateBomb sub6's BITMAP_SPARK sub10 (ZzzEffectParticle.cpp:2060-2079, :6558-6600, :9283-9285): a dark
 * Clud64 puff 38-67 cm, thrown 6-21 cm a tick up and up to 9 sideways, falling 2 cm a tick faster
 * each tick and bouncing at 0.6, at a coverage of `LifeTime / 16 / 1.02`. The bounce's
 * `LifeTime -= 4` is not ported.
 */
function cludPuff(c: SkillContext, at: Vector3): void {
  const life = 24 + Math.floor(Math.random() * 16);
  const turn = Math.floor(Math.random() * 360) * DEG;
  const side = (Math.floor(Math.random() * 60) - 30) * 0.1 * 3;
  const vx = cm(-Math.sin(turn) * side);
  const vz = cm(Math.cos(turn) * side);
  let g = 6 + Math.floor(Math.random() * 16);
  const xs = new Float32Array(life + 1);
  const ys = new Float32Array(life + 1);
  const zs = new Float32Array(life + 1);
  xs[0] = at.x;
  ys[0] = at.y;
  zs[0] = at.z;
  for (let k = 0; k < life; k++) {
    let y = ys[k] + cm(g);
    g -= 2;
    const ground = groundAt(xs[k], zs[k], -Infinity);
    if (y < ground) {
      y = ground;
      g = -g * 0.6;
    }
    xs[k + 1] = xs[k] + vx;
    ys[k + 1] = y;
    zs[k + 1] = zs[k] + vz;
  }
  const t0 = fxNow();
  const follow: PointSource = out => {
    const f = Math.min(life, (fxNow() - t0) / TICK);
    const k = Math.min(life - 1, Math.floor(f));
    const u = f - k;
    return out.set(xs[k] + (xs[k + 1] - xs[k]) * u, ys[k] + (ys[k + 1] - ys[k]) * u, zs[k] + (zs[k + 1] - zs[k]) * u);
  };
  const size = cm(64 * (4 + Math.floor(Math.random() * 4)) * 0.1 * 1.5);
  // glColor clamps the coverage at 1, so it only fades over the last 16 ticks.
  effects.spawn('sprite', c.scene, at, { texture: TEX.clud, blend: 'subtract', cover: 1, size, seconds: ticks(life), fadeTail: Math.min(1, (16 * 1.02) / life), follow });
}

/**
 * CreateBomb(target, true, 6), made only by the caster's own client at his selected target
 * (ClassAttack.cpp:762; the WSclient copies are subtype 0 and never reached): 20 dark Clud64 puffs and
 * a grey (0.3) BITMAP_EXPLOTION_MONO, 80 cm up, which plays SOUND_EXPLOTION01 (ZzzEffect.cpp:6275-6346).
 */
const chaoticBombOf = (hd: boolean): Step => (_at, c) => {
  if (!c.caster.localPlayer || !c.target || entityGone(c.target)) return;
  const p = entityPos(c.target, cm(80), new Vector3());
  // Graded tiers: the grey card at 0.16; at the original's 0.3 the tone curve lifted it into a white fog ball over the dark puffs.
  const grey = hd ? 0.16 : 0.3;
  sprite({ texture: TEX.explosionMono, colour: [grey, grey, grey], size: cm(256), seconds: ticks(20), cells: EXPLOSION_CELLS, fadeTail: 0.25 })(p, c);
  for (let j = 0; j < 20; j++) cludPuff(c, p);
  if (hd) {
    const ground = new Vector3(p.x, groundAt(p.x, p.z, p.y - cm(80)) + 0.15, p.z);
    particles({ recipe: CHAOS_BURST, count: 14 })(ground, c);
    particles({ recipe: CHAOS_BURST_ASH, count: 22 })(p, c);
  }
  sfx('Sound/eExplosion')(p, c);
};
const chaoticBomb = chaoticBombOf(false);

/**
 * Iron Defense (323 / 521 / 524): nothing in Classic, the original predates it. The graded tiers keep
 * the old stand-in steel flash at the chest (smaller), with a soft steel halo behind it, glints thrown off the
 * body and a steel ring running out along the ground from the feet.
 */
const IRON_DEFENSE: SkillVisual = {
  enhanced: {
    impact: seq(
      // Shiny01's bars run to its border, so at the stand-in's 1.4 they read as a cut-off cross; 0.9 keeps them short.
      flash(TEX.shiny, RGBS.steel, 0.9, 0.5),
      sprite({ texture: TEX.flare, colour: [0.5, 0.53, 0.65], size: 2, seconds: 0.7, growFrom: 0.5, grow: 1.2, fadeTail: 0.6 }),
      particles({ recipe: STEEL_GLINTS, count: 22 }),
      ring({ texture: TEX.shockwave, colour: [0.8, 0.84, 1], scale: 0.8, grow: 4, seconds: 0.6, fadeTail: 0.6 })
    ),
  },
};

export const darkLordSkills: Partial<Record<number, SkillVisual>> = {
  // 60 Force / 66 Force Wave (and 509): at the strike key, caster-anchored rings, streaks and lance; sDarkSpear.
  60: { impact: strikeKey(force, 'Sound/sDarkSpear'), enhanced: { impact: litStrike(forceGraded, 'Sound/sDarkSpear') } },
  66: {
    impact: strikeKey(force, 'Sound/sDarkSpear'),
    area: strikeKey(force, 'Sound/sDarkSpear'),
    enhanced: { impact: litStrike(forceGraded, 'Sound/sDarkSpear'), area: litStrike(forceGraded, 'Sound/sDarkSpear') },
  },
  // 61 Fire Burst (and 508 / 514): at the strike key, three homing darts with their ghost trails and two
  // starburst cards at the caster; eFirebustBoom from the darts.
  61: { impact: strikeKey(fireBurst, 'Sound/eFirebustBoom'), enhanced: { impact: litStrike(fireBurstGraded, 'Sound/eFirebustBoom') } },
  // 62 Earthshake (512 / 516): on the Dark Horse's action 3 - shock rings every 10 ticks, rings of
  // MODEL_GROUND_STONE on horse keys 8-9.5, the fury's burst 1.1 tiles ahead at tick 28 and five crack
  // chains at 29 (GOBoid.cpp:727-769, MoveHandlers.cpp:2940-3170).
  62: { area: atCaster(earthshake, 0), enhanced: { area: atCaster(earthshakeOf(true), 0) } },
  // 63 Party Teleport (Summon): the held hand's blue BITMAP_LIGHT after key 5.5, and at AttackTime 6
  // MODEL_CIRCLE sub2 + MODEL_CIRCLE_LIGHT sub3 for 250 ticks (ZzzCharacter.cpp:4121-4129, :4384-4389).
  63: {
    area: atCaster(seq(partyCircleWarm, teleportHand, after(ticks(6), partyCircle)), 0),
    enhanced: { area: atCaster(seq(partyCircleWarm, teleportHandOf(true), after(ticks(6), partyCircleOf(true))), 0) },
  },
  // 64 Add Critical (Increase Critical Damage; 511/515/517/522): at AttackTime 15 a MODEL_DARKLORD_SKILL at each weapon's
  // link bone and SOUND_CRITICAL (ZzzCharacter.cpp:4366-4383). The lasting look is BUFF_VISUALS[5].
  64: { impact: critCast, area: critCast, enhanced: { impact: critCastOf(true), area: critCastOf(true) } },
  // 65 Electric Spike (519): a charge every tick of keys 1.2-1.6 (BITMAP_GATHERING sub2 + SOUND_ELEC_STRIKE_READY), the five
  // FLARE_FORCE joints at 5.5 with SOUND_ELEC_STRIKE, two MODEL_DARKLORD_SKILL at the weapon on keys 7-8
  // (ZzzCharacter.cpp:4390-4404, :10509-10553). Fallback times for a caster with no clip are the keys at 0.4.
  65: {
    area: seq(
      sparkCharges,
      atFrame(DL_FLASH, 5.5, ticks(19), sparkBolt),
      atFrame(DL_FLASH, 7, ticks(23), sparkAfterglow)
    ),
    enhanced: {
      area: seq(
        sparkChargesOf(true),
        atFrame(DL_FLASH, 5.5, ticks(19), sparkBoltOf(true)),
        atFrame(DL_FLASH, 7, ticks(23), sparkAfterglow)
      ),
    },
  },
  // 72 Removal Buff (Abolish Magic): six MODEL_SPEARSKILL sub5-7 bands spiralling in on the caster, rising and bursting
  // out, and four BITMAP_SHOCK_WAVE sub3, at clip key 3.5 (ZzzCharacter.cpp:2927-2931, :4295-4341).
  72: { impact: removalBuff, area: removalBuff, enhanced: { impact: removalBuffHd, area: removalBuffHd } },
  // 74 Space Split (Fire Blast): at the strike, a hidden MODEL_PIER_PART sub2 homing on the target and dropping six
  // inferno pillars (spaceSplit). BattleCastle/sCDarkAttack plays there, on every map like rows 44-46.
  74: { impact: litStrike(spaceSplit, 'Sound/battlecastle/sCDarkAttack'), enhanced: { impact: litStrike(spaceSplitGraded, 'Sound/battlecastle/sCDarkAttack') } },
  // 78 Fire Scream (DL): 14 ticks after the packet, 3 pairs MODEL_DARK_SCREAM + _FIRE at yaw and yaw ±10 moved ±80 cm
  // sideways, each with a ground streak, a puff and a flame card a tick (fireScream). Caster-anchored: 518 / 520 may
  // arrive as a targeted packet.
  78: {
    area: after(ticks(STRIKE_MAX_TICKS), fireScream),
    enhanced: { area: (at, c) => after(ticks(STRIKE_MAX_TICKS), fireScreamGraded(c.base))(at, c) },
  },
  // 238 Chaotic Diseier (523): the dark stars on the body, eight dark 2line_gost ribbons with their birds, feathers and
  // smoke flying the facing, and on the caster's own screen the dark bomb at his target (ClassAttack.cpp:698-775,
  // WSclient.cpp:4971-5025). SOUND_SKILL_CAOTIC is SKILL_SOUNDS[238].
  238: { area: seq(chaoticStars, chaoticGhosts, chaoticBomb), enhanced: { area: seq(chaoticStars, chaoticGhostsOf(true), chaoticBombOf(true)) } },
  // 323/521/524 Iron Defense: the reference client predates it (no AT_SKILL, no effect, no sound), so Classic draws
  // nothing. The old stand-in flash waits under `enhanced` for the improve phase.
  323: IRON_DEFENSE,
  521: IRON_DEFENSE,
  524: IRON_DEFENSE,
};
