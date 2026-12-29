/**
 * Sprite - a few additive billboard cards that appear at a point, grow, drift
 * and fade. The original's `CreateEffect(BITMAP_*, …)` for a flash, an impact
 * star, a spark cluster: each card lives a fixed number of ticks, scales
 * with `Scale` and fades through `Alpha` (ZzzEffect.cpp `MoveEffect`).
 *
 * Driven by: `effects.spawn('sprite', …)` from the skill table and anything
 * that wants a flash. Read by: nobody; it is fire-and-forget.
 */
import { StandardMaterial, Vector3, type Scene } from '../libs/babylon/exports';
import {
  LiveList,
  setupEffectMaterial,
  TICK,
  acquireCard,
  additiveMaterial,
  darkCardGain,
  effectTexture,
  reportTextureError,
  luma,
  releaseCard,
  setCardCell,
  fadeOut,
  hash,
  lerp,
  pointSource,
  type Card,
  type EffectBlend,
  type PointSource,
  type RGB,
  type SheetCells,
} from './core';
import { RGBS } from './recipes';
import type { EffectHandle } from './layer';

// ---- 1. tuning -------------------------------------------------------------

/** Default lifetime: MU's usual 20-tick effect at 25 Hz. */
const DEFAULT_SECONDS = 0.8;

/** Default card edge in tiles: 60 cm, a hand-sized flash. */
const DEFAULT_SIZE = 0.6;

/** Fraction of the life spent growing from `grow.from` to the full size. */
const GROW_FRACTION = 0.3;

// ---- 2. state + readers ----------------------------------------------------

export interface SpriteOptions {
  /** `Effect/…` sheet (recipes.ts `TEX`). */
  texture: string;
  colour?: RGB;
  /** Card edge in tiles. */
  size?: number;
  /** Lifetime in seconds. */
  seconds?: number;
  /** How many cards; more than one are jittered by `spread`. */
  count?: number;
  /** Random offset radius in tiles around `at` for each card. */
  spread?: number;
  /** Tiles per second upward drift (negative = fall). */
  rise?: number;
  /** World drift in tiles/s (the original's `Direction` per tick): a wave running along the facing. */
  move?: readonly [number, number, number];
  /** Size multiplier at the end of life (1 = constant, 2 = doubles). */
  grow?: number;
  /** Size multiplier at birth, before growing in over the first 30 %. */
  growFrom?: number;
  /**
   * Every `every` seconds each card takes a new random rotation and, with `size`, a new size multiplier in
   * [min, max]: a sprite the original makes afresh each tick with `rand() % 360` and a rolled `Scale`.
   */
  reroll?: { every: number; size?: readonly [number, number] };
  /** Radians per second the card turns on its axis. */
  spin?: number;
  /** Follow a moving point instead of staying where spawned. */
  follow?: PointSource;
  /** Tiles above `at` (or above the followed point) the cards sit. */
  height?: number;
  /** Non-billboard flat card laid on the ground (an impact ring). */
  flat?: boolean;
  /** Fade tail as a fraction of life (default 0.35). */
  fadeTail?: number;
  /** Fade in from nothing over this fraction of life (the original's `Alpha += k` ramps). Default 0. */
  fadeIn?: number;
  /** Card height as a multiple of its width: a non-square sheet (pin_lights 16x128 is 8). Default 1. */
  stretch?: number;
  /** Light multiplied by this every tick (`Light *= 1 / 1.1`), on top of the fades. Default 1. */
  decay?: number;
  /** Tiles a second added to the edge from birth (`Scale += k` a tick); replaces `grow` / `growFrom`. */
  scaleRate?: number;
  /** A new random roll every frame, the per-frame `CreateSprite(..., rand() % 360)`. */
  randomRoll?: boolean;
  /** Ends the cards early (the clip that carried them ended). */
  until?: () => boolean;
  /**
   * The texture is a sheet: play its cells once over the life, one card = one
   * cell (BITMAP_EXPLOTION's `Frame = (20 − LifeTime) / 2`). Without this the
   * whole sheet is one image - right for a single-frame flare, wrong for a
   * sheet with white filler cells.
   */
  cells?: SheetCells;
  /**
   * Additive only: a flipbook of separate sheets played over the first `until` of the life (0..1),
   * the last one held after - BITMAP_FIRECRACKER0001..0007. `texture` is then unused.
   */
  frames?: { textures: readonly string[]; until: number };
  /**
   * `add` (default) is `EnableAlphaBlend`: the sheet × `colour` added to the frame. `subtract`
   * is `RENDER_DARK`: a black card with the sheet as its coverage, drawn
   * `(SRC_ALPHA, ONE_MINUS_SRC_ALPHA)` for the reason model.ts `subtractMaterial` gives - a
   * subtraction caps at the sheet's own levels, coverage can saturate. Evil Spirit's ghosts.
   */
  blend?: EffectBlend;
  /**
   * Dark cards: the multiplier on the sheet's luminance that is the coverage. Default
   * `luma(colour) × darkCardGain`; above 1 the body goes fully black and only the edges stay soft.
   */
  cover?: number;
  /** Size multiplier at progress 0..1; wins over `grow` / `growFrom` (a `Scale = sin(LifeTime)` pulse). */
  sizeAt?: (p: number) => number;
  /** A fixed turn of the card on its axis, radians (the original's `Rotation` rolled at birth). */
  roll?: number;
  /** Card height over width, for a sheet that is not square (Shiny02 is 32x64). */
  aspect?: number;
  /** The card's turn in the view plane, radians (the original's `Rotation`), when it does not `spin`. */
  rotation?: number;
  /** Fade the card to nothing towards its border (a sheet whose art runs to its edge). Additive cards only. */
  softEdge?: boolean;
  /** Additive cards: fade each cell (or the whole sheet) to nothing just before its edge; wins over `softEdge`. */
  soft?: boolean;
  /** A brightness at progress 0..1, multiplied into the fade (a `Light` that changes over the life). */
  intensity?: (p: number) => number;
}

const live = new LiveList();

/** How many sprite cards are alive (debug). */
export function spriteCount(): number {
  return live.size;
}

// Reuse the quad's metadata instead of allocating offsets and parallel arrays.
interface SpriteState {
  x: number;
  y: number;
  z: number;
  phase: number;
  rollScale: number;
}

const STILL = [0, 0, 0] as const;
const tmp = new Vector3();
let seed = 0;

// Only concurrent spawns share a dark sheet. Exact coverage avoids changing
// fades. The last user evicts it, even when loading is still in flight.
interface DarkSheet {
  material: StandardMaterial;
  users: number;
  key: string;
}
const darkSheets = new WeakMap<Scene, Map<string, DarkSheet>>();

function darkSheet(scene: Scene, texture: string, cover: number): DarkSheet {
  let sheets = darkSheets.get(scene);
  if (!sheets) darkSheets.set(scene, (sheets = new Map()));
  const key = `${cover}|${texture}`;
  const cached = sheets.get(key);
  if (cached) {
    cached.users++;
    return cached;
  }
  const material = setupEffectMaterial(new StandardMaterial('fxCardDark', scene));
  material.alpha = cover;
  const sheet = { material, users: 1, key };
  sheets.set(key, sheet);
  void effectTexture(scene, texture).then(tex => {
    if (!sheet.users) return;
    tex.getAlphaFromRGB = true;
    material.opacityTexture = tex;
  }).catch(reportTextureError);
  return sheet;
}

/** Spawn helper other entries call directly (the game master aura). */
export function spawnSprite(
  scene: Scene,
  at: Vector3,
  opts: SpriteOptions
): EffectHandle {
  const colour = opts.colour ?? RGBS.white;
  const dark = opts.blend === 'subtract'
    ? darkSheet(scene, opts.texture, opts.cover ?? luma(colour) * darkCardGain(scene))
    : null;
  const material = dark?.material ?? additiveMaterial(scene, opts.texture, colour, 'add', opts.soft ? opts.cells ?? true : opts.softEdge ? 'card' : undefined);
  const flip = !dark && opts.frames ? opts.frames.textures.map(tex => additiveMaterial(scene, tex, colour)) : null;
  const flipUntil = opts.frames?.until ?? 1;
  const seconds = opts.seconds ?? DEFAULT_SECONDS;
  const size = opts.size ?? DEFAULT_SIZE;
  const count = Math.max(1, opts.count ?? 1);
  const spread = opts.spread ?? 0;
  const rise = opts.rise ?? 0;
  const [dx, dy, dz] = opts.move ?? STILL;
  const grow = opts.grow ?? 1;
  const growFrom = opts.growFrom ?? 1;
  const spin = opts.spin ?? 0;
  const height = opts.height ?? 0;
  const tail = opts.fadeTail ?? 0.35;
  const cells = opts.cells;
  const reroll = opts.reroll;
  let nextRoll = 0;
  const source = opts.follow ?? pointSource(at);
  const fadeIn = opts.fadeIn ?? 0;
  const stretch = opts.stretch ?? 1;
  const decay = opts.decay ?? 1;
  const scaleRate = opts.scaleRate;
  const until = opts.until;

  const cards: Card[] = [];
  for (let i = 0; i < count; i++) {
    const card = acquireCard(scene, flip ? flip[0] : material, !opts.flat);
    if (opts.flat) card.rotation.x = Math.PI / 2;
    if (opts.roll !== undefined) {
      if (opts.flat) card.rotation.y = opts.roll;
      else card.rotation.z = opts.roll;
    }
    cards.push(card);
    const s = seed++;
    const state: SpriteState = card.metadata;
    if (spread) {
      state.x = (hash(s) - 0.5) * 2 * spread;
      state.y = hash(s + 0.5) * spread * 0.5;
      state.z = (hash(s + 0.25) - 0.5) * 2 * spread;
    } else state.x = state.y = state.z = 0;
    state.phase = spin ? hash(s + 0.75) * Math.PI * 2 : 0;
    state.rollScale = 1;
  }

  let t = 0;
  // -1 until the sheet is loaded and a cell has actually been applied.
  let frame = -1;
  return live.push({
    update(dt) {
      t += dt;
      const p = t / seconds;
      if (p >= 1 || until?.()) return false;
      if (cells) {
        const f = Math.min(cells.count - 1, Math.floor(p * cells.count));
        if (f !== frame) {
          let applied = true;
          for (const c of cards) applied = setCardCell(c, cells, f) && applied;
          if (applied) frame = f;
        }
      }
      let shown = material;
      if (flip) {
        shown = flip[Math.min(flip.length - 1, Math.floor((p / flipUntil) * flip.length))];
        for (const c of cards) c.material = shown;
      }
      // Until the sheet is in, the card would be a solid square of the tint: hold it invisible.
      const ready = (dark ? shown.opacityTexture : shown.diffuseTexture) ? 1 : 0;
      source(tmp);
      const grown = p < GROW_FRACTION ? lerp(growFrom, 1, p / GROW_FRACTION) : lerp(1, grow, (p - GROW_FRACTION) / (1 - GROW_FRACTION));
      const s = scaleRate === undefined ? size * (opts.sizeAt ? opts.sizeAt(p) : grown) : Math.abs(size + scaleRate * t);
      // The original's `Alpha`: the card's colour fades to black (core.ts
      // `ADDITIVE_ALPHA_MODE`); it used to shrink instead.
      let vis = ready * fadeOut(p, tail);
      if (fadeIn > 0 && p < fadeIn) vis *= p / fadeIn;
      if (decay !== 1) vis *= decay ** (t / TICK);
      if (opts.intensity) vis *= Math.max(0, Math.min(1, opts.intensity(p)));
      if (reroll && t >= nextRoll) {
        nextRoll = t + reroll.every;
        for (let i = 0; i < cards.length; i++) {
          const state: SpriteState = cards[i].metadata;
          state.phase = Math.random() * Math.PI * 2;
          if (reroll.size) state.rollScale = lerp(reroll.size[0], reroll.size[1], Math.random());
          cards[i].rotation.z = state.phase;
        }
      }
      const x = tmp.x + dx * t;
      const y = tmp.y + height + rise * t + dy * t;
      const z = tmp.z + dz * t;
      for (let i = 0; i < cards.length; i++) {
        const c = cards[i];
        const state: SpriteState = c.metadata;
        c.position.set(x + state.x, y + state.y, z + state.z);
        const sizeNow = s * state.rollScale;
        c.scaling.set(sizeNow, sizeNow * (opts.aspect ?? stretch), sizeNow);
        c.visibility = vis;
        if (opts.randomRoll) c.rotation.z = Math.random() * Math.PI * 2;
        else if (opts.rotation !== undefined && !spin && !opts.flat) c.rotation.z = opts.rotation;
        else if (spin) {
          if (opts.flat) c.rotation.y = state.phase + spin * t;
          else c.rotation.z = state.phase + spin * t;
        }
      }
      return true;
    },
    release() {
      for (const c of cards) releaseCard(scene, c);
      cards.length = 0;
      if (dark && --dark.users === 0) {
        darkSheets.get(scene)?.delete(dark.key);
        material.dispose(false, false);
      }
    },
  });
}

export const spriteLayer = live.layer('sprite', spawnSprite);
