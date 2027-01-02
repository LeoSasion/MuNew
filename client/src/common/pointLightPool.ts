import type { WebGPUEngine } from '@babylonjs/core/Engines/webgpuEngine';
import {
  PointLight,
  Vector3,
  Color3,
  type Camera,
  type Scene,
} from '../libs/babylon/exports';
import { GameOptions } from './gameOptions';
import {
  directLightGain,
  pbrMaterialsOn,
  specularLightScale,
} from './materialQuality';
import { dynamicLightGain, pointLightBudget } from './lightingQuality';
import { devQueryNumber } from './devSeams';
import { lookDirector } from '../lighting/director';
import { disposeTerrainDynamicLight, type TerrainLightColor, type TerrainLightEmitter } from './terrainDynamicLight';

/**
 * Torch slots this session, from the lighting tier - see `pointLightBudget`
 * for why it is fixed at startup and what it costs per pixel.
 */
export function pointLightPoolSize(scene: Scene): number {
  // Babylon binds one UBO per light. Five other UBOs and two key lights
  // share this limit. Keep the existing priority/distance ranking on the
  // adapters which can only bind five of the eight point lights at once.
  const engine = scene.getEngine();
  const budget = engine.isWebGPU
    ? Math.min(pointLightBudget(), (engine as WebGPUEngine).currentLimits.maxUniformBuffersPerShaderStage - 7)
    : pointLightBudget();
  // Dev seam `?pool=<n>`: fewer slots this session, 0 = no pool.
  const dev = devQueryNumber('pool');

  return dev === null ? budget : Math.max(0, Math.min(budget, Math.floor(dev)));
}

const LIGHT_RANGE = 6;

/**
 * Key units (ARCHITECTURE §4.5), measured against Classic rather than derived:
 * the pool is what carries a torch onto an object on tiers >= 1, where the
 * object samples the baked lightmap without the delta. At 1.1 it gave a chair
 * beside the pub candelabra a 1.10x lift where Classic's delta gives 1.22x,
 * which is the whole "dynamic light does nothing on Ultra" report. 6.0 lands
 * 1.21x and 1.35x on the two chairs against Classic's 1.22x and 1.33x, with
 * the same lift in local contrast and saturation. It scales with the key, so
 * the ratio to the terrain delta is the same indoors and out.
 */
const INTENSITY = devQueryNumber('poolI') ?? 6.0;

/**
 * The lit scene's level and the room's emitter gain, one product
 * (`AreaLook.candles`, 1 outside a room). `sceneGain` rather than `keyGain`,
 * so a torch pool dims with the ground while an event's omen is up.
 */
function keyGain(): number {
  const look = lookDirector()?.state();

  return look ? look.key.sceneGain * look.key.emitterGain : 1;
}

const HEIGHT_OFFSET = 0.6;

export type PointLightEmitter = {
  readonly position: { x: number; y: number; z: number };
  /**
   * The tile-map emitter this light stands in for while it holds a slot:
   * the ground then takes it per pixel (`terrainLighting.ts`) and the tile
   * map carries only the share the slot's fade has not taken yet.
   */
  readonly terrain?: TerrainLightEmitter;
  readonly heightOffset?: number;
  readonly range?: number;
  readonly wander?: number;
  readonly gain?: number;
  /** Higher wins a pool slot before distance is considered (hero gear = 2). */
  readonly priority?: number;
  /**
   * Skip the fade-in when this emitter takes a slot. For lights that start
   * on an event - a lightning strike, a skill impact - where the 0.35 s
   * swell reads as lag. Fade-out on losing a slot is unchanged.
   */
  readonly instant?: boolean;
  color(elapsedMs: number): TerrainLightColor;
};

const emitters = new Set<PointLightEmitter>();
let settled = false;
let idle = true;

const pool: PointLight[] = [];

/** One ground light per slot, as `terrainLighting.ts` binds it. */
export type GroundLight = {
  x: number;
  z: number;
  /** Tile-map footprint radius, 0 for an empty slot. */
  range: number;
  falloff: number;
  /** Colour with the floor gain, the fade and the dynamic gain folded in. */
  r: number;
  g: number;
  b: number;
};

const groundLights: GroundLight[] = [];

/** Terrain emitters a slot stands in for this frame, with the slot's fade. */
const heldTerrain = new Map<TerrainLightEmitter, number>();

/** The pool's lights as the ground takes them per pixel this frame. */
export function pointLightPoolGroundLights(): readonly GroundLight[] {
  return groundLights;
}

/** Tile-map emitters the pool lights per pixel this frame, and how far in. */
export function pointLightPoolHeldTerrain(): ReadonlyMap<TerrainLightEmitter, number> {
  return heldTerrain;
}

function clearGroundLight(g: GroundLight): void {
  g.x = 0;
  g.z = 0;
  g.range = 0;
  g.falloff = 1;
  g.r = 0;
  g.g = 0;
  g.b = 0;
}
let poolScene: Scene | null = null;

function retirePool(scene: Scene): void {
  if (poolScene !== scene) return;
  poolScene = null;
  emitters.clear();
  incoming.length = distances.length = 0;
  idle = true;
  settled = false;
  slots.length = groundLights.length = pool.length = 0;
  heldTerrain.clear();
  lastElapsedMs = 0;
  disposeTerrainDynamicLight();
}

export function initPointLightPool(scene: Scene): void {
  if (poolScene === scene || scene.isDisposed) return;
  if (poolScene) {
    // The old scene can stay alive while the new one loads. Babylon
    // still renders its lights even after the pool forgets them.
    poolScene.onDisposeObservable.removeCallback(retirePool);
    for (const light of pool) light.dispose();
    retirePool(poolScene);
  }
  poolScene = scene;
  scene.onDisposeObservable.addOnce(retirePool);

  const size = pointLightPoolSize(scene);
  for (let i = 0; i < size; i++) {
    const light = new PointLight(`torchLight${i}`, Vector3.Zero(), scene);
    light.intensity = 0;
    light.range = LIGHT_RANGE;
    light.specular = Color3.Black();
    pool.push(light);
    slots.push({ emitter: null, keep: false, fade: 0, wx: 0, wy: 0, wz: 0 });
    groundLights.push({ x: 0, z: 0, range: 0, falloff: 1, r: 0, g: 0, b: 0 });
  }
}

/**
 * The pool's lights as placed this frame - position, diffuse, intensity and
 * range - for a shader that has no Babylon light binding of its own (the
 * terrain, for the reflections in standing water). An unused slot has
 * intensity 0; readers must treat that as "no light".
 */
export function pointLightPoolLights(): readonly PointLight[] {
  return pool;
}

export function registerPointLightEmitter(
  emitter: PointLightEmitter
): () => void {
  settled = false;
  emitters.add(emitter);

  return () => {
    settled = false;
    emitters.delete(emitter);
  };
}

const FADE_SECONDS = 0.35;

const WANDER_CHASE = 6;

type Slot = {
  emitter: PointLightEmitter | null;
  keep: boolean;
  fade: number;
  wx: number;
  wy: number;
  wz: number;
};

const slots: Slot[] = [];

let lastElapsedMs = 0;

// At most eight slots. Insert only contenders, preserving registration order on ties.
const distances: number[] = [];
const incoming: PointLightEmitter[] = [];

function rankLights(focus: Vector3): void {
  const ranked = incoming;
  ranked.length = 0;
  for (const emitter of emitters) {
    const priority = emitter.priority ?? 0;
    let i = ranked.length;
    if (i === pool.length && priority < (ranked[i - 1].priority ?? 0)) continue;
    const { x, y, z } = emitter.position;
    const dx = x - focus.x;
    const dy = y - focus.y;
    const dz = z - focus.z;
    const d = dx * dx + dy * dy + dz * dz;
    while (i > 0) {
      const prev = ranked[i - 1];
      const order = (prev.priority ?? 0) - priority || d - distances[i - 1];
      if (!(order < 0)) break;
      if (i < pool.length) {
        ranked[i] = prev;
        distances[i] = distances[i - 1];
      }
      i--;
    }
    if (i < pool.length) {
      ranked[i] = emitter;
      distances[i] = d;
    }
  }

  // Record held slots during selection. Compact the remaining candidates
  // in place, preserving rank order for lights waiting on a fade-out.
  for (const slot of slots) slot.keep = false;
  let n = 0;
  nextEmitter: for (const emitter of ranked) {
    for (const slot of slots) {
      if (slot.emitter !== emitter) continue;
      slot.keep = true;
      continue nextEmitter;
    }
    incoming[n++] = emitter;
  }
  incoming.length = n;
}

export function updatePointLightPool(elapsedMs: number, camera: Camera): void {
  if (!pool.length) return;

  const dt = Math.min(Math.max((elapsedMs - lastElapsedMs) / 1000, 0), 0.25);
  lastElapsedMs = elapsedMs;

  const inactive = !GameOptions.dynamicLights || emitters.size === 0;
  if (inactive && idle) return;
  idle = inactive;
  heldTerrain.clear();
  if (idle) {
    settled = false;
    incoming.length = 0;
    for (const light of pool) light.intensity = 0;
    for (const slot of slots) {
      slot.emitter = null;
      slot.fade = 0;
    }
    for (const g of groundLights) clearGroundLight(g);
    return;
  }

  // The arc camera sits behind the hero. Rank from its target, not the lens.
  if (!settled) {
    rankLights((camera as { target?: Vector3 }).target ?? camera.globalPosition);
    // When every source holds a slot, only membership changes can affect selection.
    settled = emitters.size <= pool.length && !incoming.length;
  }

  const step = dt / FADE_SECONDS;
  const chase = Math.min(1, dt * WANDER_CHASE);
  const gain = dynamicLightGain();
  const key = keyGain();
  const direct = directLightGain();
  const specular = pbrMaterialsOn() ? specularLightScale() : 0;

  let next = 0;

  for (let i = 0; i < pool.length; i++) {
    const light = pool[i];
    const slot = slots[i];

    slot.fade = slot.keep
      ? Math.min(1, slot.fade + step)
      : Math.max(0, slot.fade - step);

    if (!slot.keep) {
      const waiting = incoming[next] ?? null;

      // A slot changes hands when it has faded out - except for an event
      // light, which asks for a slot on the frame the strike happens and is
      // over inside the 0.35 s that fade takes. Waiting for it meant a skill
      // flash never lit anything on a map with more torches than slots.
      // Torch to torch still cross-fades.
      if (waiting && (slot.fade <= 0 || waiting.instant)) {
        slot.emitter = waiting;
        next++;

        if (waiting.instant) slot.fade = 1;
      } else if (slot.fade <= 0) {
        slot.emitter = null;
      }
    }

    const ground = groundLights[i];

    if (!slot.emitter) {
      light.intensity = 0;
      clearGroundLight(ground);
      continue;
    }

    const emitter = slot.emitter;
    const { r, g, b } = emitter.color(elapsedMs);

    // The ground's share of this light: the tile emitter's own footprint,
    // colour and floor gain, taken per pixel instead of per tile.
    const terrain = emitter.terrain;

    if (terrain) {
      const tc = terrain.color(elapsedMs);
      const k = (terrain.floorGain ?? 1) * slot.fade * gain;

      ground.x = terrain.position.x;
      ground.z = terrain.position.z;
      ground.range = terrain.range;
      ground.falloff = terrain.falloff ?? 1;
      ground.r = tc.r * k;
      ground.g = tc.g * k;
      ground.b = tc.b * k;
      heldTerrain.set(terrain, slot.fade);
    } else {
      clearGroundLight(ground);
    }

    light.range = emitter.range ?? LIGHT_RANGE;

    const wander = emitter.wander ?? 0;

    if (wander > 0) {
      slot.wx += ((Math.random() * 2 - 1) * wander - slot.wx) * chase;
      slot.wy += ((Math.random() * 2 - 1) * wander - slot.wy) * chase;
      slot.wz += ((Math.random() * 2 - 1) * wander - slot.wz) * chase;
    } else {
      slot.wx = slot.wy = slot.wz = 0;
    }

    const { x, y, z } = emitter.position;
    light.position.set(x + slot.wx, y + (emitter.heightOffset ?? HEIGHT_OFFSET) + slot.wy, z + slot.wz);

    // On magnitude: a negative source (the fire around Tantallos and Death
    // Beam Knight, `lighting/characters.ts`) keeps its sign in the colour
    // and its strength in the intensity, and the shader subtracts it.
    const peak = Math.max(Math.abs(r), Math.abs(g), Math.abs(b), 0.001);

    light.diffuse.set(r / peak, g / peak, b / peak);
    // The Standard material has no specular term, so the pool ships black
    // specular; the PBR material is what makes armour glisten under a
    // passing torch, and only it gets to see the highlight.
    if (specular) light.specular.copyFrom(light.diffuse).scaleInPlace(specular);
    else light.specular.set(0, 0, 0);
    light.intensity =
      peak * INTENSITY * key * (emitter.gain ?? 1) * slot.fade * direct * gain;
  }
}
