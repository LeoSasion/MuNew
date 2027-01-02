/**
 * Monster glow - the additive cards a monster carries on its own bones for as
 * long as it is in scope: Bahamut's anglerfish lure, the light in each of
 * Vepar's hands, the Lost Tower Shadow's whole luminous body.
 *
 * The original draws these from `RenderCharacter` every frame
 * (ZzzCharacter.cpp:11005-11036, :11099-11132) through `RenderLight` (:8243):
 * one `CreateSprite` on a skinned bone, warm amber, breathing
 * `sinf(WorldTime * 0.002f) * 0.3f + 0.7f`. `CreateSprite` sizes a card in
 * texture pixels x `Scale` and the world is centimetres
 * (zzzeffectsprite.cpp:73), which is the `px * scale / TILE_CM` below.
 *
 * Drawn as `SpriteManager` sprites rather than `core.ts` cards for one
 * reason: the Shadow is 39 cards on its own, and Lost Tower spawns them in
 * packs. One manager per texture batches every glow on the map into one draw
 * call each.
 *
 * Driven by: `ecs/systems/characterEffectsSystem.ts`. Read by: nobody. The light
 * these throw on the floor is the lighting layer's
 * (`lighting/characters.ts`), which carries the matching rows.
 */
import {
  Color4,
  Sprite,
  type SpriteManager,
  Vector3,
  type Scene,
} from '../libs/babylon/exports';
import { TILE_CM } from '../common/terrain/consts';
import { EffectSheets } from '../common/effectSheets';
import type { Entity } from '../ecs/world';
import { boneLocalPos, entityGone, spriteLevel } from './core';
import { TEX } from './recipes';
import { DEAD_HANDLE, type EffectHandle, type EffectLayer } from './layer';

// ---- 1. tuning -------------------------------------------------------------

/** Sprites one manager holds. A Shadow takes 39; a map full of them fits. */
const MAX_SPRITES_PER_MANAGER = 1024;

/** `RenderLight`'s breathing, in radians per second (`WorldTime` is ms). */
const BREATH_SPEED = 0.002 * 1000;

/** ...and its shape: `sin(t) * 0.3 + 0.7`, so 0.4 at the trough. */
const BREATH_AMOUNT = 0.3;
const BREATH_BASE = 0.7;

/** `RenderLight`'s colour before the breath: `(L, 0.6L, 0.4L)` (:8250). */
const RENDER_LIGHT_RGB = [1, 0.6, 0.4] as const;

/**
 * The textures a glow is drawn with, with the pixel size `CreateSprite`
 * multiplies by `Scale`. Shiny03 is the 8:1 flare bar, Spark02 the 4x4
 * pinpoint that sits in its middle.
 */
const GLOW_TEXTURES = {
  /** BITMAP_SPARK (Spark02): the hot core. */
  core: { file: TEX.spark2, px: [4, 4] },
  /** BITMAP_SHINY+2 (Shiny03): the wide, thin flare bar. */
  bar: { file: TEX.shiny3, px: [128, 16] },
  /** BITMAP_LIGHTNING+1 (lightning2): the ragged halo around a held light. */
  halo: { file: TEX.lightning2, px: [128, 128] },
  /** BITMAP_SHINY+1 (Shiny02): the Shadow's body wisp. */
  wisp: { file: TEX.shiny2, px: [32, 64] },
  /** BITMAP_MAGIC+1 (Magic_Ground2): Poison Shadow's body haze. */
  haze: { file: TEX.magicGround2, px: [128, 128] },
  /** BITMAP_LIGHT (flare01): the plain round glow. */
  flare: { file: TEX.flare, px: [64, 64] },
  /** BITMAP_SHINY+3 (eye01, 32x16): `RenderEye`'s glowing eye (:8463). */
  eye: { file: TEX.eye, px: [32, 16] },
} as const;

type GlowTexture = keyof typeof GLOW_TEXTURES;

/**
 * `CreateSprite`'s `SubType` picks the blend (zzzeffectsprite.cpp:151-166):
 * 0 is `EnableAlphaBlend`, `(ONE, ONE)`; 1 is `EnableAlphaBlendMinus`,
 * `(ZERO, ONE_MINUS_SRC_COLOR)` - `dst * (1 - src)`, which is Babylon's
 * `ALPHA_SUBTRACT` exactly. The Shadow is the one glow drawn that way, and
 * that is the whole monster: it takes light out of the frame.
 */
type GlowBlend = 'add' | 'subtract';

/** One `CreateSprite` call: which sheet, at which `Scale`, blended how. */
type GlowCard = {
  readonly tex: GlowTexture;
  readonly scale: number;
  readonly blend?: GlowBlend;
};

export type MonsterGlow = {
  /**
   * MU bone indices the cards hang on, or `'body'` for the Shadow's "every
   * bone that is not a dummy" walk.
   */
  readonly bones: readonly number[] | 'body';
  /** Bone ranges `'body'` leaves out, inclusive (:11109-11112). */
  readonly skip?: readonly (readonly [number, number])[];
  /** Offset in the bone's own frame, tiles (the original's `x, y, z` / 100). */
  readonly local?: readonly [number, number, number];
  /** One offset per bone instead, aligned with `bones` (`RenderEye`'s +5 / -5). */
  readonly locals?: readonly (readonly [number, number, number])[];
  readonly cards: readonly GlowCard[];
  /** Peak colour. Defaults to `RenderLight`'s amber. */
  readonly colour?: readonly [number, number, number];
  /** `RenderLight` breathes; the hand-written cases hold a fixed luminosity. */
  readonly breathe?: boolean;
  /** The breath's base: `RenderLight` 0.7, `RenderEye` 0.8 (:8467). */
  readonly breathBase?: number;
  /** Fixed luminosity when `breathe` is false (the case's `Luminosity`). */
  readonly luminosity?: number;
};

/**
 * `RenderEye(o, Left, Right, fSize)` (:8463-8479): one `eye01` card 5 cm out
 * along each eye bone's own x, greyscale, breathing `sin(t*0.002)*0.3+0.8`.
 */
function renderEye(left: number, right: number, size = 1): MonsterGlow {
  return {
    bones: [left, right],
    locals: [
      [0.05, 0, 0],
      [-0.05, 0, 0],
    ],
    cards: [{ tex: 'eye', scale: size }],
    colour: [1, 1, 1],
    breathe: true,
    breathBase: 0.8,
  };
}

/** `RenderLight(o, tex, scale, bone, x, y, z)` for one or more bones. */
function renderLight(
  bones: readonly number[],
  cards: readonly GlowCard[],
  local?: readonly [number, number, number]
): MonsterGlow {
  return { bones, cards, local, breathe: true };
}

/**
 * Keyed by NPC/monster type number (`MonstersDatabase`). Every row is a
 * transcription; the file:line is the original's site.
 */
export const MONSTER_GLOWS: Partial<Record<number, readonly MonsterGlow[]>> = {
  // 4 Elite Bull Fighter (MODEL_BULL_FIGHTER, `c->Level == 1`) and 30 Death
  // Cow (MODEL_DEATH_COW): eyes on bones 22 / 23 (:11206-11209).
  4: [renderEye(22, 23)],
  30: [renderEye(22, 23)],
  // 71 Crust, 74 Mega Crust, 301 Alpha Crust, 496 Golden Crust (MODEL_CRUST):
  // eyes on 26 / 27 at twice the size (:11212).
  71: [renderEye(26, 27, 2)],
  // 45 Bahamut / 51 Great Bahamut (MODEL_BAHAMUT): the lure on bone 9, :11028.
  45: [renderLight([9], [{ tex: 'core', scale: 4 }, { tex: 'bar', scale: 3 }], [0, 0, 0.05])],
  // 46 Vepar / 81 Golden Vepar (MODEL_VEPAR): one in each hand, :11009.
  46: [renderLight(
    [30, 39],
    [
      { tex: 'halo', scale: 0.5 },
      { tex: 'core', scale: 4 },
      { tex: 'bar', scale: 2 },
    ],
    [0, 0, -0.05]
  )],
  // 48 Lizard King / 80 Golden Lizard King (MODEL_LIZARD): four spikes,
  // :11017, and the eyes on 42 / 43, :11227.
  48: [
    renderLight([26, 31, 36, 41], [{ tex: 'core', scale: 2 }, { tex: 'bar', scale: 1 }]),
    renderEye(42, 43),
  ],
  // 49 Hydra (MODEL_HYDRA): one big flare over the head, :11005.
  49: [renderLight([63], [{ tex: 'halo', scale: 1 }, { tex: 'bar', scale: 4 }], [0, 0, 0.2])],
  // 36 Shadow (MODEL_SHADOW, `c->Level == 0`): `SubType 1`, so the body is
  // drawn *out* of the frame rather than into it - the name is literal
  // (:11123). The skipped bones are the floating Box01-14 shards, which stay
  // solid. :11099-11132.
  36: [{
    bones: 'body',
    skip: [
      [15, 20],
      [27, 32],
    ],
    cards: [{ tex: 'wisp', scale: 2.5, blend: 'subtract' }],
    colour: [1, 1, 1],
    breathe: false,
    luminosity: 1,
  }],
  // 39 Poison Shadow (MODEL_SHADOW, `c->Level == 1`): the same body, green.
  39: [{
    bones: 'body',
    skip: [
      [15, 20],
      [27, 32],
    ],
    cards: [{ tex: 'haze', scale: 0.8 }],
    colour: [0.2, 0.7, 0.1],
    breathe: false,
    luminosity: 1,
  }],
  // 27 Scorpion (MODEL_CHAIN_SCORPION): the tail lamp, `Luminosity` 0.8 flat
  // (ZzzCharacter.cpp:6032-6039).
  27: [{
    bones: [7],
    cards: [{ tex: 'flare', scale: 1 }],
    colour: [1, 0.4, 0.2],
    breathe: false,
    luminosity: 0.8,
  }],
  // 235 Priest Sevina (MODEL_NPC_SEVINA), :11034.
  235: [renderLight([6], [{ tex: 'flare', scale: 2.5 }])],
  // 238 Chaos Goblin (MODEL_MIX_NPC), :11031.
  238: [renderLight([32], [{ tex: 'flare', scale: 1.5 }])],
};

// The golden line shares the model, and the original shares the render case
// with it: MODEL_VEPAR and MODEL_LIZARD are the same `o->Type` either way.
MONSTER_GLOWS[51] = MONSTER_GLOWS[45];
MONSTER_GLOWS[80] = MONSTER_GLOWS[48];
MONSTER_GLOWS[81] = MONSTER_GLOWS[46];
MONSTER_GLOWS[74] = MONSTER_GLOWS[71];
MONSTER_GLOWS[301] = MONSTER_GLOWS[71];
MONSTER_GLOWS[496] = MONSTER_GLOWS[71];

/** The glows a character type carries, if any - one per `RenderLight` / `RenderEye` group. */
export function monsterGlowFor(npcType: number): readonly MonsterGlow[] | undefined {
  return MONSTER_GLOWS[npcType];
}

// ---- 2. state + readers ----------------------------------------------------

// Keep the original group and fog policy for glows attached to bones.
const sheets = new EffectSheets(MAX_SPRITES_PER_MANAGER, reset);

function managerFor(scene: Scene, tex: GlowTexture, blend: GlowBlend): SpriteManager | null {
  const name = `monsterGlow:${tex}:${blend}`;
  const pool = sheets.peek(scene, name);
  if (pool) return pool.manager;
  const { file, px } = GLOW_TEXTURES[tex];
  void sheets.load(scene, name, { file, size: px[0], height: px[1] }, blend, 0, false);
  return null;
}

type LiveGlow = {
  readonly scene: Scene;
  readonly entity: Entity;
  readonly glow: MonsterGlow;
  readonly bones: readonly number[];
  readonly sprites: (Sprite | undefined)[];
  pending: (SpriteManager | null)[] | null;
  hidden: boolean;
  readonly rgb: readonly [number, number, number];
  clock: number;
  stopped: boolean;
};

const live = new Set<LiveGlow>();

/** How many monsters are glowing (debug). */
export function monsterGlowCount(): number {
  return live.size;
}

/** How many sprites that costs (debug). */
export function monsterGlowSpriteCount(): number {
  let n = 0;
  for (const g of live) n += g.sprites.length;
  return n;
}

function skipped(glow: MonsterGlow, bone: number): boolean {
  for (const [from, to] of glow.skip ?? []) if (bone >= from && bone <= to) return true;
  return false;
}

/**
 * The bones the cards hang on. `'body'` resolves against the loaded skeleton
 * - the original's `for (i < b->NumBones) if (!b->Bones[i].Dummy)`. The
 * converter keeps a dummy as a joint named `bone_<i>_Dummy`
 * (tools/bmdToGlb.ts:312), which is that test.
 */
function bonesOf(glow: MonsterGlow, entity: Entity): readonly number[] {
  if (glow.bones !== 'body') return glow.bones;

  const bones = entity.modelObject?.gltf?.skeleton?.bones;
  if (!bones) return [];

  const out: number[] = [];
  // The GLB adds a root, so MU bone `i` is `bones[i + 1]` (core.ts `bonePos`).
  for (let i = 0; i + 1 < bones.length; i++) {
    if (skipped(glow, i)) continue;

    const bone = bones[i + 1];
    if (!bone.getTransformNode()) continue;
    if (bone.name.endsWith('_Dummy')) continue;

    out.push(i);
  }
  return out;
}

const origin = [0, 0, 0] as const;
const tmpLocal = new Vector3();
const tmpWorld = new Vector3();
const tint = new Color4();

function place(g: LiveGlow): void {
  const hidden = g.entity.modelObject?.OutOfView === true;
  if (hidden && g.hidden && !g.pending) return;
  const { glow, sprites, bones } = g;
  const { cards } = glow;
  const lumi = glow.breathe
    ? Math.sin(g.clock * BREATH_SPEED) * BREATH_AMOUNT + (glow.breathBase ?? BREATH_BASE)
    : (glow.luminosity ?? 1);
  const [r, gr, b] = g.rgb;
  let colour: Color4 | undefined;
  let bone: number | undefined;
  let offset: MonsterGlow['local'];

  // One lookup per card type while a sheet loads, regardless of the number
  // of bones. Keep insertion order, including cards that share a manager.
  const managers = g.pending;
  if (managers) {
    let ready = true;
    for (let i = 0; i < cards.length; i++) {
      const c = cards[i];
      managers[i] ??= managerFor(g.scene, c.tex, c.blend ?? 'add');
      if (!managers[i]) ready = false;
    }
    if (ready) g.pending = null;
  }
  for (let i = 0, k = 0; i < bones.length; i++) {
    const local = glow.locals?.[i] ?? glow.local ?? origin;
    for (let j = 0; j < cards.length; j++, k++) {
      let sprite = sprites[k];
      if (!sprite) {
        const manager = managers?.[j];
        if (!manager) continue;
        const { tex, scale } = cards[j];
        const { px } = GLOW_TEXTURES[tex];
        sprites[k] = sprite = new Sprite('monsterGlow', manager);
        sprite.isPickable = false;
        sprite.width = (px[0] * scale) / TILE_CM;
        sprite.height = (px[1] * scale) / TILE_CM;
        sprite.isVisible = !hidden;
      } else {
        if (hidden !== g.hidden) sprite.isVisible = !hidden;
        if (hidden) continue;
      }
      if (!hidden) {
        if (bones[i] !== bone || offset !== local) {
          bone = bones[i];
          offset = local;
          tmpLocal.set(local[0], local[1], local[2]);
          boneLocalPos(g.entity, bone, tmpLocal, tmpWorld);
        }
        sprite.position.copyFrom(tmpWorld);
      }
      sprite.color.copyFrom(colour ??= spriteLevel(g.scene, tint.set(r * lumi, gr * lumi, b * lumi, 1)));
    }
  }
  g.hidden = hidden;
}

function drop(g: LiveGlow): void {
  for (const sprite of g.sprites) sprite?.dispose();
  g.sprites.length = 0;
  g.pending = null;
}

/**
 * Command: light a monster's own body. The handle ends it - the system stops
 * it when the monster dies or leaves; a map change ends every one.
 */
export function glowMonster(
  scene: Scene,
  entity: Entity,
  glow: MonsterGlow
): EffectHandle {
  const bones = bonesOf(glow, entity);
  if (scene.isDisposed || !bones.length) return DEAD_HANDLE;

  const g: LiveGlow = {
    scene,
    entity,
    glow,
    bones,
    sprites: new Array(bones.length * glow.cards.length),
    pending: new Array(glow.cards.length),
    hidden: false,
    rgb: glow.colour ?? RENDER_LIGHT_RGB,
    clock: 0,
    stopped: false,
  };

  // A first sheet load on a new scene clears the previous scene's live set.
  place(g);
  live.add(g);

  return {
    get alive() {
      return live.has(g);
    },
    stop() {
      g.stopped = true;
    },
  };
}

function update(_map: number, dt: number): void {
  for (const g of live) {
    if (g.stopped || g.scene.isDisposed || entityGone(g.entity)) {
      drop(g);
      live.delete(g);
      continue;
    }

    g.clock += dt;
    place(g);
  }
}

function reset(): void {
  for (const g of live) drop(g);
  live.clear();
  sheets.clear();
}

// ---- 3. the layer ----------------------------------------------------------

export interface MonsterGlowOptions {
  entity: Entity;
  glow: MonsterGlow;
}

export const monsterGlowLayer: EffectLayer<MonsterGlowOptions, 'monsterGlow'> = {
  name: 'monsterGlow',
  update,
  reset,
  spawn: (scene, _at, opts) => glowMonster(scene, opts.entity, opts.glow),
};
