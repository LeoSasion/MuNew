import {
  RawTexture,
  Texture,
  type Scene,
} from '../libs/babylon/exports';
import { TERRAIN_SIZE } from './terrain/consts';
import { TERRAIN_INDEX, TERRAIN_INDEX_REPEAT } from './terrain/utils';
import { dynamicLightGain } from './lightingQuality';

export type TerrainLightColor = { r: number; g: number; b: number };

export type TerrainLightEmitter = {
  /**
   * World position, held by reference and read every frame: the footprint is
   * measured from the float x / z like the original's `AddTerrainLight`, so a
   * carried light slides with the body instead of stepping per tile.
   */
  readonly position: { readonly x: number; readonly y: number; readonly z: number };
  readonly range: number;
  readonly falloff?: number;
  readonly floorGain?: number;
  color(elapsedMs: number): TerrainLightColor;
};

const CHANNELS = 3;

let baked: Float32Array | null = null;

let primary: Float32Array | null = null;

let floor: Float32Array | null = null;

/**
 * The dynamic light standing on each tile at full strength - the same sum as
 * the delta in `primary`, but without the share the point-light pool has
 * taken over. `requestBodyTerrainLight` is its only reader; see it for why a
 * body needs the part of the light the ground gets per pixel.
 */
let bodyLift: Float32Array | null = null;

const DELTA_ENCODE = 127.5;

/**
 * Where the encode stops being linear, as a fraction of the byte range.
 *
 * Below this the floor light is written through untouched. Above it the sum
 * bends toward the ceiling along an exponential and never reaches it, so two
 * candelabra whose pools overlap read as brighter than one and not as a flat
 * plateau. A hard clamp is what forced the emitters to be tuned as tight hot
 * cores in the first place - see the note in devias/candleObject.ts - because
 * any generous tail summed straight into the ceiling and erased the gradient
 * the pools were supposed to read against.
 */
const DELTA_KNEE = 0.55;
const DELTA_LINEAR = 255 * DELTA_KNEE;
const DELTA_ROOM = 255 - DELTA_LINEAR;
let deltaBytes: Uint8Array | null = null;
let deltaDirty = false;

// The map also preserves registration order for additive and negative lights.
type LampState = {
  emitter: TerrainLightEmitter;
  tile: number;
  radial?: { x: number; z: number; power: number; weights: Float64Array };
};
const emitterTiles = new Map<TerrainLightEmitter, LampState>();
const written: number[] = [];
let touchedDirty = true;
let wasActive = false;
let stamped = false;

// Each rebuild uses two successive byte values. The lower marks the
// conservative footprint for readers. The upper marks actual writes,
// including receding edges that must be cleared after sub-tile movement.
let writeMark = 0;
const touchedMask = new Uint8Array(TERRAIN_SIZE * TERRAIN_SIZE);

/** Bumped whenever the tiles the layer may have written change, idling included. */
let touchedVersion = 0;

/** Tiles past the footprint radius kept in the touched set. */
const TOUCHED_MARGIN = 1;

const tileKey = (x: number, y: number): number =>
  Math.floor(x) * TERRAIN_SIZE * 4 + Math.floor(y);

export function initTerrainDynamicLight(liftedBaked: Float32Array): void {
  resetEmitters();
  baked = liftedBaked;
  // Sample the read-only bake directly until the first active lamp.
  primary = floor = bodyLift = null;
  deltaBytes = new Uint8Array(TERRAIN_SIZE * TERRAIN_SIZE * 4);
  // Alpha is not light (see writeTerrainOpenness). Open sky until something
  // says otherwise, so a map whose mask has not been built yet reads as
  // outdoors rather than as one enormous roof.
  for (let i = 0; i < TERRAIN_SIZE * TERRAIN_SIZE; i++) {
    deltaBytes[i * 4 + 3] = 255;
  }
  deltaDirty = true;
}

function resetEmitters(): void {
  emitterTiles.clear();
  written.length = 0;
  touchedDirty = true;
  writeMark = 0;
  touchedMask.fill(0);
  wasActive = stamped = false;
  touchedVersion++;
}

export function disposeTerrainDynamicLight(): void {
  resetEmitters();
  baked = primary = floor = bodyLift = deltaBytes = null;
  deltaDirty = false;
}

let deltaTexture: RawTexture | null = null;

export function getTerrainLightTexture(scene: Scene): RawTexture {
  if (!deltaTexture || deltaTexture.getScene() !== scene) {
    deltaTexture = RawTexture.CreateRGBATexture(
      new Uint8Array(TERRAIN_SIZE * TERRAIN_SIZE * 4),
      TERRAIN_SIZE,
      TERRAIN_SIZE,
      scene,
      false,
      false,
      Texture.BILINEAR_SAMPLINGMODE
    );

    const owned = deltaTexture;
    owned.onDisposeObservable?.addOnce(() => {
      if (deltaTexture === owned) deltaTexture = null;
    });
    deltaDirty = true;
    deltaTexture.name = 'terrainDynamicLight';
    deltaTexture.wrapU = Texture.CLAMP_ADDRESSMODE;
    deltaTexture.wrapV = Texture.CLAMP_ADDRESSMODE;
  }

  return deltaTexture;
}

/**
 * The alpha channel of the shared terrain texture: 255 = open sky over this
 * tile, 0 = roofed. Written by `terrainMask.ts`, read by the ground overlays
 * in `terrainOverlay.ts`.
 *
 * It lives here rather than in a texture of its own for one blunt reason: the
 * terrain fragment shader already samples this texture, at this exact UV, for
 * the torch light. The mask needs the same lookup, and the shader's own
 * comments twice record how brittle its sampler list is - a sampler declared
 * but unbound, or two sampler types landing on one unit, is a GL draw error
 * that makes the whole terrain vanish. Riding in a channel nobody was using
 * costs no unit, no upload and no ordering rule.
 */
export function writeTerrainOpenness(openness: Uint8Array): void {
  if (!deltaBytes) return;

  const count = TERRAIN_SIZE * TERRAIN_SIZE;
  let i = 0;
  if (!deltaDirty) {
    // A roof edit can leave the final mask unchanged. Skip the whole
    // shared RGBA upload in that case, still respecting pending RGB edits.
    while (i < count && deltaBytes[i * 4 + 3] === (openness[i] ?? 0)) i++;
    if (i === count) return;
  }
  for (; i < count; i++) deltaBytes[i * 4 + 3] = openness[i];
  deltaDirty = true;
}

export function uploadTerrainLightDelta(): void {
  if (!deltaDirty || !deltaBytes || !deltaTexture) return;

  deltaTexture.update(deltaBytes);
  deltaDirty = false;
}

/**
 * Whether any registered emitter's footprint reaches into the tile box
 * `[minX, maxX] x [minZ, maxZ]`. The prop batches re-pack a chunk's light
 * only while a torch can change it.
 */
export function terrainLightReaches(
  minX: number,
  minZ: number,
  maxX: number,
  maxZ: number
): boolean {
  for (const emitter of emitterTiles.keys()) {
    const { x, z } = emitter.position;
    const reach = emitter.range + TOUCHED_MARGIN;

    if (x + reach < minX || x - reach > maxX) continue;
    if (z + reach < minZ || z - reach > maxZ) continue;

    return true;
  }

  return false;
}

export function terrainLightTouchedVersion(): number {
  return touchedVersion;
}

/**
 * Whether the bilinear sample at `(x, z)` reads a tile the dynamic layer may
 * have written: where it is false, `primary` is the bake and `bodyLift` is
 * zero. False everywhere while the layer is idle. The set is the one
 * `terrainLightTouchedVersion` numbers.
 */
export function terrainLightTouchesSample(x: number, z: number): boolean {
  if (!wasActive) return false;

  const xi = Math.floor(x);
  const yi = Math.floor(z);
  const footprint = writeMark - 1;

  return (
    touchedMask[TERRAIN_INDEX_REPEAT(xi, yi)] >= footprint ||
    touchedMask[TERRAIN_INDEX_REPEAT(xi + 1, yi)] >= footprint ||
    touchedMask[TERRAIN_INDEX_REPEAT(xi + 1, yi + 1)] >= footprint ||
    touchedMask[TERRAIN_INDEX_REPEAT(xi, yi + 1)] >= footprint
  );
}

export function registerTerrainLight(emitter: TerrainLightEmitter): () => void {
  emitterTiles.set(emitter, { emitter, tile: NaN });
  touchedDirty = true;

  return () => {
    if (!emitterTiles.delete(emitter)) return;
    resetTouched(true);
    touchedDirty = true;
  };
}

function rebuildTouched(): void {
  // Avoid clearing 64 KiB on every tile crossing by a moving light.
  writeMark += 2;
  if (writeMark > 255) {
    touchedMask.fill(0);
    writeMark = 2;
  }
  written.length = 0;

  for (const lamp of emitterTiles.values()) {
    const { emitter } = lamp;
    const { x, z } = emitter.position;
    const xi = Math.floor(x);
    const yi = Math.floor(z);
    const range = Math.ceil(emitter.range) + TOUCHED_MARGIN;

    lamp.tile = tileKey(x, z);

    for (let y = yi - range; y <= yi + range; y++) {
      for (let x = xi - range; x <= xi + range; x++) {
        touchedMask[TERRAIN_INDEX_REPEAT(x, y)] = writeMark - 1;
      }
    }
  }

  touchedDirty = false;
  touchedVersion++;
}

/** Clears the set last written; the rebuild that follows never precedes it. */
function resetTouched(clearTexture: boolean): void {
  if (!stamped || !primary || !baked || !floor || !bodyLift || !deltaBytes) return;
  stamped = false;

  for (let i = 0; i < written.length; i++) {
    const o = written[i] * CHANNELS;

    primary[o] = baked[o];
    primary[o + 1] = baked[o + 1];
    primary[o + 2] = baked[o + 2];

    floor[o] = floor[o + 1] = floor[o + 2] = 0;
    bodyLift[o] = bodyLift[o + 1] = bodyLift[o + 2] = 0;
    if (clearTexture) {
      const d = written[i] * 4;
      deltaBytes[d] = deltaBytes[d + 1] = deltaBytes[d + 2] = 0;
    }
  }
  if (clearTexture && written.length) deltaDirty = true;
}

/**
 * `share` is what is left for the tile map after the point-light pool has
 * taken this emitter over (`updateTerrainDynamicLight`'s `held`). The tile
 * fields take the shared-out colour; `bodyLift` takes the whole of it, since
 * an object never gets the pool's half added to it - it only ever gets it as
 * a multiplier (`requestBodyTerrainLight`).
 */
function addTerrainLight(
  state: LampState,
  { r, g, b }: TerrainLightColor,
  share: number
): void {
  if (!primary || !floor) return;
  const { position: { x: xf, z: yf }, range, falloff = 1, floorGain = 1 } = state.emitter;
  const xi = Math.floor(xf);
  const yi = Math.floor(yf);

  // Map lamps flicker without moving. Cache only their nonlinear radial
  // weights, never the changing color, point-light share or floor gain.
  // Small integer and half-tile radii give a fixed traversal length.
  const width = range * 2 + 1;
  const lamp = falloff !== 1 && range > 0 && range <= 8 && Number.isInteger(width)
    ? state : undefined;
  let radial = lamp?.radial;
  if (lamp && (!radial || radial.weights.length !== width * width)) {
    radial = lamp.radial = { x: NaN, z: NaN, power: NaN, weights: new Float64Array(width * width) };
  }
  const cached = radial && radial.x === xf && radial.z === yf && radial.power === falloff
    ? radial.weights : undefined;
  if (radial && !cached) {
    radial.x = xf;
    radial.z = yf;
    radial.power = falloff;
  }
  let i = 0;
  for (let sy = yi - range; sy <= yi + range; sy++) {
    for (let sx = xi - range; sx <= xi + range; sx++) {
      let lf: number;
      if (cached) {
        lf = cached[i++];
      } else {
        const xd = xf - sx;
        const yd = yf - sy;
        const linear = (range - Math.sqrt(xd * xd + yd * yd)) / range;
        lf = linear <= 0 ? -1 : falloff === 1 ? linear : Math.pow(linear, falloff);
        if (radial) radial.weights[i++] = lf;
      }
      if (lf < 0) continue;

      const tile = TERRAIN_INDEX_REPEAT(sx, sy);
      if (touchedMask[tile] !== writeMark) {
        touchedMask[tile] = writeMark;
        written.push(tile);
      }
      const o = tile * CHANNELS;

      if (bodyLift) {
        bodyLift[o] += r * lf;
        bodyLift[o + 1] += g * lf;
        bodyLift[o + 2] += b * lf;
      }

      const sf = lf * share;

      primary[o] = Math.max(0, primary[o] + r * sf);
      primary[o + 1] = Math.max(0, primary[o + 1] + g * sf);
      primary[o + 2] = Math.max(0, primary[o + 2] + b * sf);

      const ff = sf * floorGain;

      floor[o] += r * ff;
      floor[o + 1] += g * ff;
      floor[o + 2] += b * ff;
    }
  }
}

export function updateTerrainDynamicLight(
  elapsedMs: number,
  enabled = true,
  /**
   * Emitters the point-light pool lights per pixel this frame, with the
   * slot's fade: the tile map stamps their remaining share, so a light
   * changing hands never dips. Tiers >= 1 only; Classic keeps every stamp.
   */
  held?: ReadonlyMap<TerrainLightEmitter, number>
): void {
  if (!baked) return;

  const active = enabled && emitterTiles.size > 0;

  if (!active) {
    if (wasActive) {
      resetTouched(true);
      touchedVersion++;
    }
    wasActive = false;
    return;
  }

  primary ??= baked.slice();
  floor ??= new Float32Array(baked.length);
  bodyLift ??= new Float32Array(baked.length);
  if (!wasActive) touchedVersion++;
  wasActive = true;

  if (!touchedDirty) {
    for (const { emitter, tile } of emitterTiles.values()) {
      const { x, z } = emitter.position;
      if (tile !== tileKey(x, z)) {
        touchedDirty = true;
        break;
      }
    }
  }

  // A moving footprint can leave tiles behind. Otherwise compare against
  // last frame's bytes in place, preserving the openness mask in alpha.
  resetTouched(touchedDirty);
  if (touchedDirty) rebuildTouched();
  stamped = true;

  for (const lamp of emitterTiles.values()) {
    const { emitter } = lamp;
    const share = 1 - (held?.get(emitter) ?? 0);

    addTerrainLight(lamp, emitter.color(elapsedMs), share);
  }

  if (deltaBytes && floor) {
    const encode = DELTA_ENCODE * dynamicLightGain();

    for (let i = 0; i < written.length; i++) {
      const o = written[i] * CHANNELS;
      const d = written[i] * 4;

      // Compress by peak, not channel: preserve hue as bright pools overlap.
      const r = floor[o] * encode;
      const g = floor[o + 1] * encode;
      const b = floor[o + 2] * encode;

      const peak = r > g ? (r > b ? r : b) : g > b ? g : b;

      let k = 1;

      if (peak > DELTA_LINEAR) {
        const shaped =
          DELTA_LINEAR +
          DELTA_ROOM * (1 - Math.exp(-(peak - DELTA_LINEAR) / DELTA_ROOM));

        k = shaped / peak;
      }

      // A negative source (`lighting/characters.ts`) can pull a floor sum
      // below zero, and a Uint8 wraps a negative to bright: the byte has no
      // sign, so the tile map stops at black and the pool carries the dark.
      const red = Math.max(0, r * k) | 0;
      const green = Math.max(0, g * k) | 0;
      const blue = Math.max(0, b * k) | 0;
      if (
        !deltaDirty && red === deltaBytes[d] &&
        green === deltaBytes[d + 1] && blue === deltaBytes[d + 2]
      ) continue;
      deltaDirty = true;
      deltaBytes[d] = red;
      deltaBytes[d + 1] = green;
      deltaBytes[d + 2] = blue;
    }
  }
}

/**
 * Samples `primary` - the bake plus this frame's dynamic emitters (torches,
 * +9…+15 item lamps, skills), the original's `PrimaryTerrainLight`. This is
 * what BodyLight reads, so a character standing by a torch or next to a
 * glowing drop warms up on every tier, exactly like the ground under them.
 * Before the first stamp, sample the bake. Later idle frames restore it in place.
 */
export function requestTerrainLight(
  x: number,
  y: number,
  out: { x: number; y: number; z: number }
): boolean {
  const field = primary ?? baked;
  return field ? sampleBilinear(field, x, y, out) : false;
}

/**
 * Samples the **baked** lightmap alone (`ZzzLodTerrain.cpp:1011-1012`), no
 * torch delta. The tiers >= 1 body light reads this: there the pool point
 * lights reach a figure per pixel, so the delta would be the same torch a
 * second time (ARCHITECTURE §3.2 `bake_baked_only`).
 */
export function requestBakedTerrainLight(
  x: number,
  y: number,
  out: { x: number; y: number; z: number }
): boolean {
  return baked ? sampleBilinear(baked, x, y, out) : false;
}

/**
 * How much of the tile's dynamic light a surface takes as exposure.
 *
 * Not 1: the pooled point light reaches the same surface per pixel and the
 * fragment multiplies the two, so a full-strength floor is the torch counted
 * twice and a statue beside a brazier ends up brighter than the ground it
 * stands on. Enough to give the multiply something to work with, low enough
 * that the pool stays the thing doing the lighting.
 */
const BODY_LIFT_SHARE = 0.6;

/**
 * The tiers >= 1 body light: the bake, never darker than the dynamic light
 * standing on the same tile.
 *
 * The ground and an object do not compose the dynamic layer the same way.
 * The ground *adds* it (`terrainLighting.ts`: `bakeLit + dynLight`), so a
 * torch lights it even where the lightmap is black. An object *multiplies*
 * by it: the fragment is `texel x BodyLight x lightSum` (`itemMaterial.ts`
 * UNCLAMP), and the pooled point lights are inside the sum that BodyLight
 * scales - so with the bake at zero the multiply is by zero and no amount of
 * torch reaches the surface. Atlans bakes whole stretches of walkable ground
 * at (0, 0, 0.02): a monster standing there is a black silhouette in the
 * middle of the player's own lamp while the sand around it lights up. The
 * hero never shows it because `SelfLight` is added to its body light after.
 *
 * So the bake is floored by the light standing on the tile. It reads
 * `bodyLift` and not the delta in `primary`, because the share `primary`
 * gives up to the pool is exactly the share an object cannot use. It is an
 * exact identity wherever the bake already carries the tile (a torch on a
 * lit street) and wherever no emitter is near, so the double count the
 * bake-only rule avoids is untouched.
 */
export function requestBodyTerrainLight(
  x: number,
  y: number,
  out: { x: number; y: number; z: number }
): boolean {
  return baked ? sampleBilinear(baked, x, y, out, wasActive ? bodyLift : null) : false;
}

function sampleBilinear(
  field: Float32Array,
  x: number,
  y: number,
  out: { x: number; y: number; z: number },
  lift?: Float32Array | null
): boolean {
  const xi = Math.floor(x), yi = Math.floor(y);
  if (xi < 0 || yi < 0 || xi >= TERRAIN_SIZE - 1 || yi >= TERRAIN_SIZE - 1) return false;

  // The bounds check excludes both wrapping edges. The bake and the
  // dynamic exposure use the same four neighbours and interpolation.
  const tile = TERRAIN_INDEX(xi, yi);
  const base = tile * CHANNELS;
  const xd = x - xi, yd = y - yi;
  out.x = bilinearChannel(field, base, xd, yd);
  out.y = bilinearChannel(field, base + 1, xd, yd);
  out.z = bilinearChannel(field, base + 2, xd, yd);

  if (lift) {
    const row = tile + TERRAIN_SIZE;
    const lit = touchedMask[tile] === writeMark || touchedMask[tile + 1] === writeMark ||
      touchedMask[row] === writeMark || touchedMask[row + 1] === writeMark;
    const r = lit ? bilinearChannel(lift, base, xd, yd) * BODY_LIFT_SHARE : 0;
    const g = lit ? bilinearChannel(lift, base + 1, xd, yd) * BODY_LIFT_SHARE : 0;
    const b = lit ? bilinearChannel(lift, base + 2, xd, yd) * BODY_LIFT_SHARE : 0;
    if (r > out.x) out.x = r;
    if (g > out.y) out.y = g;
    if (b > out.z) out.z = b;
  }
  return true;
}

const ROW = TERRAIN_SIZE * CHANNELS;
function bilinearChannel(field: Float32Array, i: number, xd: number, yd: number): number {
  const j = i + CHANNELS;
  const left = field[i] + (field[i + ROW] - field[i]) * yd;
  const right = field[j] + (field[j + ROW] - field[j]) * yd;
  return left + (right - left) * xd;
}

export function packBakedTerrainLight(
  light: Float32Array,
  lift: number
): Float32Array {
  const packed = new Float32Array(TERRAIN_SIZE * TERRAIN_SIZE * CHANNELS);
  const scale = 1 - lift;

  for (let i = 0; i < packed.length; i++) packed[i] = lift + (light[i] ?? 0) * scale;

  return packed;
}

