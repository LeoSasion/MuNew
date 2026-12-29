/**
 * Blur - a weapon-swing trail: a ribbon stretched between the last N
 * positions of two moving points (hilt and tip), textured with the sword
 * sheet, fading from the newest sample to the oldest. The original's
 * `CreateBlur(o, bone, …)` / `RenderBlur` (ZzzEffectBlur.cpp): it stores
 * `MAX_BLURS` past frames of a bone's two ends and draws them as one strip.
 *
 * One updatable mesh per trail; positions rewritten every frame, UVs fixed.
 * Sampled every frame for `seconds`, then it fades out as the samples age.
 *
 * Driven by: `effects.spawn('blur', …)` from the melee skill rows and from
 * `ecs/systems/weaponTrailSystem.ts` (`CreateWeaponBlur`: every swing clip,
 * the table in `common/weaponBlur.ts`), with the weapon bone pair as
 * `follow` / `base`. Read by: nobody.
 */
import { Mesh, Vector3, VertexBuffer, VertexData, type Scene, type StandardMaterial } from '../libs/babylon/exports';
import type { TestScene } from '../scenes/testScene';
import {
  LiveList,
  additiveMaterial,
  fadeOut,
  type EffectBlend,
  type PointSource,
  type RGB,
} from './core';
import { uploadPrefix } from './strip';
import { RGBS, TEX } from './recipes';
import type { EffectHandle } from './layer';

// ---- 1. tuning -------------------------------------------------------------

/** Frames of history: the original keeps 10 blur slots. */
const SAMPLES = 10;

/** How long a swing is sampled: the attack clip's contact window. */
const DEFAULT_SECONDS = 0.5;

/** Tail length after sampling stops: the last samples fade over this. */
const FADE_SECONDS = 0.15;

// ---- 2. state + readers ----------------------------------------------------

export interface BlurOptions {
  /** The moving tip (weapon end). */
  follow: PointSource;
  /** The moving base (hilt / hand). Default: 0.6 tiles below the tip. */
  base?: PointSource;
  texture?: string;
  colour?: RGB;
  seconds?: number;
  /**
   * `add` (default) is `EnableAlphaBlend`; `subtract` is the
   * `EnableAlphaBlendMinus` pass RenderBlurs switches to once the owner has a
   * level - the trail darkens what is behind it instead of glowing.
   */
  blend?: EffectBlend;
  /** Stops sampling early when true (the swing clip was cut short). */
  until?: () => boolean;
  /**
   * The original's history instead of one sample a frame: 10 samples a tick along the blade's
   * path, at most 29 kept, the oldest dropped every tick (two once the trail is 15 ticks old),
   * an additive trail ramping from 1 at the newest sample to 1/N at the oldest
   * (ZzzCharacter.cpp:3996-4021, ZzzEffectBlurSpark.cpp:136-275).
   */
  tickHistory?: boolean;
}

const live = new LiveList();

/** How many trails are drawn (debug). */
export function blurCount(): number {
  return live.size;
}

const tip = new Vector3();
const hilt = new Vector3();

// ---- the original's history (`tickHistory`) ----------------------------------

const TICK = 1 / 25;
/** MAX_BLUR_TAILS 30, of which AddBlur fills 29. */
const TAILS = 29;
/** CreateWeaponBlur's `inter`: samples laid over each tick of the swing. */
const SUB_STEP = TICK / 10;
/** CreateBlur's `Short` LifeTime: past it MoveBlurs drops two samples a tick. */
const SHORT_LIFE = 15;

function stripIndices(count: number): Uint16Array {
  const indices = new Uint16Array((count - 1) * 6);
  for (let i = 0; i < count - 1; i++) {
    const a = i * 2;
    indices.set([a, a + 1, a + 2, a + 1, a + 3, a + 2], i * 6);
  }
  return indices;
}

// Shared read-only strip topology and fixed frame UVs. Histories stay private.
const tickIndices = stripIndices(TAILS);
const frameIndices = stripIndices(SAMPLES);
const staticUvs = new Float32Array(SAMPLES * 4);
for (let i = 0; i < SAMPLES; i++) {
  staticUvs[i * 4] = staticUvs[i * 4 + 2] = i / (SAMPLES - 1);
  staticUvs[i * 4 + 3] = 1;
}

function writePair(positions: Float32Array, offset: number): void {
  positions[offset] = hilt.x;
  positions[offset + 1] = hilt.y;
  positions[offset + 2] = hilt.z;
  positions[offset + 3] = tip.x;
  positions[offset + 4] = tip.y;
  positions[offset + 5] = tip.z;
}

function makeTrail(
  scene: Scene, material: StandardMaterial, positions: Float32Array, uvs: Float32Array,
  indices: Uint16Array, brightMesh: boolean, colours?: Float32Array | null
): Mesh {
  const mesh = new Mesh('fxBlur', scene);
  const data = new VertexData();
  data.positions = positions;
  data.uvs = uvs;
  if (colours) data.colors = colours;
  data.indices = indices;
  data.applyToMesh(mesh, true);
  // Partial draw ranges cease to be global submeshes. Transparent sorting still needs bounds.
  mesh.subMeshes[0].setBoundingInfo(mesh.getBoundingInfo());
  mesh.material = material;
  mesh.isPickable = false;
  mesh.alwaysSelectAsActiveMesh = true;
  mesh.doNotSyncBoundingInfo = true;
  mesh.metadata = { brightMesh };
  (scene as TestScene).look?.glow.addExcludedMesh(mesh);
  return mesh;
}

function spawnTicked(scene: Scene, opts: BlurOptions): EffectHandle {
  const seconds = opts.seconds ?? DEFAULT_SECONDS;
  const blend = opts.blend ?? 'add';
  const material = additiveMaterial(scene, opts.texture ?? TEX.swordBlur, opts.colour ?? RGBS.steel, blend);
  // RenderBlurs ramps a level-0 owner's (additive) trail and draws the dark one flat.
  const ramp = blend === 'add';

  const positions = new Float32Array(TAILS * 2 * 3);
  const uvs = new Float32Array(TAILS * 2 * 2);
  const colours = ramp ? new Float32Array(TAILS * 2 * 4).fill(1) : null;
  for (let i = 0; i < TAILS; i++) uvs[i * 4 + 3] = 1;
  const mesh = makeTrail(scene, material, positions, uvs, tickIndices, ramp, colours);

  // Samples newest first: hilt xyz, tip xyz.
  const samples = positions;
  let n = 0;
  const prevTip = new Vector3();
  const prevHilt = new Vector3();
  const read = (tipOut: Vector3, hiltOut: Vector3): void => {
    opts.follow(tipOut);
    if (opts.base) opts.base(hiltOut);
    else hiltOut.set(tipOut.x, tipOut.y - 0.6, tipOut.z);
  };
  const put = (offset: number, f: number): void => {
    samples[offset] = prevHilt.x + (hilt.x - prevHilt.x) * f;
    samples[offset + 1] = prevHilt.y + (hilt.y - prevHilt.y) * f;
    samples[offset + 2] = prevHilt.z + (hilt.z - prevHilt.z) * f;
    samples[offset + 3] = prevTip.x + (tip.x - prevTip.x) * f;
    samples[offset + 4] = prevTip.y + (tip.y - prevTip.y) * f;
    samples[offset + 5] = prevTip.z + (tip.z - prevTip.z) * f;
  };
  read(prevTip, prevHilt);
  tip.copyFrom(prevTip);
  hilt.copyFrom(prevHilt);
  put(0, 1);
  n = 1;

  let t = 0;
  let sampling = true;
  let sinceSample = 0;
  let tickClock = 0;
  let age = 0;
  let uploaded = 0;
  let moved = true;
  return live.push({
    update(dt) {
      t += dt;
      if (sampling && (t >= seconds || opts.until?.())) sampling = false;
      if (sampling && dt > 0) {
        read(tip, hilt);
        // Lay the samples that fall in this frame along the straight path from the last frame.
        const total = sinceSample + dt;
        const k = Math.floor(total / SUB_STEP);
        // Move surviving history once, then fill the new prefix newest first.
        const added = Math.min(k, TAILS);
        const kept = Math.min(n, TAILS - added);
        if (added) moved = true;
        if (added && kept) samples.copyWithin(added * 6, 0, kept * 6);
        for (let j = 0; j < added; j++) put(j * 6, ((k - j) * SUB_STEP - sinceSample) / dt);
        n = added + kept;
        sinceSample = total - k * SUB_STEP;
        prevTip.copyFrom(tip);
        prevHilt.copyFrom(hilt);
      }
      // MoveBlurs, once a tick.
      tickClock += dt;
      while (tickClock >= TICK) {
        tickClock -= TICK;
        age++;
        n = Math.max(0, n - (age >= SHORT_LIFE ? 2 : 1));
      }
      if (!sampling && n < 2) return false;

      mesh.visibility = n >= 2 && material.diffuseTexture ? 1 : 0;
      if (!mesh.visibility) return true;
      if (moved) {
        uploadPrefix(mesh, VertexBuffer.PositionKind, positions, n * 6);
        moved = false;
      }
      // The age ramp depends only on the number of samples. A shrinking
      // trail simply indexes a shorter prefix of the same positions.
      if (n !== uploaded) {
        mesh.subMeshes[0].indexCount = (n - 1) * 6;
        for (let j = 0; j < n; j++) {
          uvs[j * 4] = uvs[j * 4 + 2] = j / n;
          if (colours) {
            const b = (n - j) / n;
            colours.fill(b, j * 8, j * 8 + 3);
            colours.fill(b, j * 8 + 4, j * 8 + 7);
          }
        }
        uploadPrefix(mesh, VertexBuffer.UVKind, uvs, n * 4);
        if (colours) uploadPrefix(mesh, VertexBuffer.ColorKind, colours, n * 8);
        uploaded = n;
      }
      return true;
    },
    release() {
      mesh.dispose(false, false);
    },
  });
}

function spawn(scene: Scene, _at: Vector3, opts: BlurOptions): EffectHandle {
  if (opts.tickHistory) return spawnTicked(scene, opts);
  const seconds = opts.seconds ?? DEFAULT_SECONDS;
  const material = additiveMaterial(
    scene,
    opts.texture ?? TEX.swordBlur,
    opts.colour ?? RGBS.steel,
    opts.blend ?? 'add'
  );

  const positions = new Float32Array(SAMPLES * 2 * 3);
  const mesh = makeTrail(scene, material, positions, staticUvs, frameIndices, (opts.blend ?? 'add') === 'add');

  // Seed every sample at the first frame's pair so the strip has no tail to nowhere.
  opts.follow(tip);
  if (opts.base) opts.base(hilt);
  else hilt.set(tip.x, tip.y - 0.6, tip.z);
  for (let i = 0; i < SAMPLES; i++) writePair(positions, i * 6);

  let t = 0;
  /** When sampling stopped (planned `seconds`, or earlier through `until`). */
  let endAt = seconds;
  let sampling = true;
  return live.push({
    update(dt) {
      t += dt;
      if (sampling && (t >= seconds || opts.until?.())) {
        sampling = false;
        endAt = Math.min(t, seconds);
      }
      if (t >= endAt + FADE_SECONDS) return false;
      if (sampling) {
        opts.follow(tip);
        if (opts.base) opts.base(hilt);
        else hilt.set(tip.x, tip.y - 0.6, tip.z);
        // Shift history back one slot; slot 0 is the newest.
        positions.copyWithin(6, 0, (SAMPLES - 1) * 6);
        writePair(positions, 0);
      } else {
        // Sampling stopped: collapse the strip toward its newest edge.
        const k = 1 - (t - endAt) / FADE_SECONDS;
        for (let i = 1; i < SAMPLES; i++) {
          for (let c = 0; c < 6; c++) {
            positions[i * 6 + c] = positions[c] + (positions[i * 6 + c] - positions[c]) * k;
          }
        }
      }
      mesh.updateVerticesData(VertexBuffer.PositionKind, positions, false, false);
      // Until the sheet is in, the strip would draw as a solid wedge of the
      // tint (a subtractive one as its complement): hold it invisible.
      mesh.visibility = material.diffuseTexture
        ? fadeOut(t / (endAt + FADE_SECONDS), 0.3)
        : 0;
      return true;
    },
    release() {
      mesh.dispose(false, false);
    },
  });
}

export const blurLayer = live.layer('blur', spawn);
