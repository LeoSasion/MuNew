import { withSceneObjects } from './sceneLoading';
import { disposeGrassField } from './terrainGrass';
import { ENUM_WORLD } from '../../common';
import type { World } from '../../ecs/world';
import { Store, UIState } from '../../store';
import { isStaged, sceneHeld } from '../../common/sceneGate';
import { maps } from '../../maps';
// Side effect: the `ChangeTerrainAttributes` packet → `world.setTerrainFlags`.
import './terrainAttributeUpdates';
import {
  disposePreparedTerrain,
  getTerrainData,
  prepareTerrain,
  type PreparedTerrain,
} from './getTerrainData';
import { applyMapObjectFixups } from './mapObjectFixups';
import { evictContainers, trimActorModels } from '../../common/modelLoader';
import { clearSigns } from '../../common/signCache';
import { primeMapBody, sharedModelsEnabled, warmModelCatalog } from '../../common/sharedModels';
import { gameVersion } from '../../version';
import { assetWorldNum } from '../../common/worldAssets';
import { rememberWorld } from '../../common/downloadProfiles';
import { Vector3, type IVector3Like } from '../babylon/exports';
import { toRadians } from '../../common/utils';
import { MapTileObject } from '../../common/mapTileObject';
import {
  addPropToBatch,
  streamMapProps,
  disposePropBatches,
  propBatchExclusion,
  propBatchingActive,
  propTypeCarriesLight,
} from '../../common/propBatches';
import { LightCarrier } from '../../common/lightCarrier';
import { EventBus } from '../eventBus';
import { DISABLE_OBJECTS_LOADING } from '../../consts';
import { sound } from '../../sound';
import { evictWorldMinimaps, prefetchWorldMinimap } from './minimap';
import { weather } from '../../weather';
import { events } from '../../events';
import { lighting } from '../../lighting';
import { quests } from '../../quests';
import { effects } from '../../effects';
import { disposeEffectLights } from '../../common/effectLights';
import { disposeEffectParticles } from '../../common/effectParticles';
import { skills } from '../../skills';
import { combat } from '../../combat';
import { resetTerrainMask } from './terrainMask';
import { setShadowWorld } from '../../common/objectShadow';
import { lookDirector } from '../../lighting/director';

/** Bumped per warp request; a load whose serial is stale abandons its work. */
let warpSerial = 0;

/**
 * A warp the server ordered has already moved the character on its side, so a
 * load that fails cannot simply be dropped: the client would keep standing on
 * the map it was told to leave while every object the server sends belongs to
 * the new one. Leaving Chaos Castle is the case that shows it - the arena has
 * collapsed by then, so what is left on screen is an empty floor. These are
 * the delays before each further attempt.
 */
const WARP_RETRY_DELAYS_MS = [400, 1200, 3000] as const;
const WARP_TIMEOUT_MS = 30_000;

/**
 * The map whose terrain and entities are actually in the scene - the map the
 * next load has to tear down. `world.mapIndex` is the newest destination and
 * runs ahead of this while a load is in flight.
 */
let sceneMap = ENUM_WORLD.WD_55LOGINSCENE;
// A warp back to the previous destination can arrive after its terrain
// was removed, but before the replacement finished building.
let needsTerrain = false;

// Only this queue may unload, install or announce a map. Preparation owns
// private resources until installation and can yield to a newer request.
let loadQueue: Promise<void> = Promise.resolve();

const superseded = Symbol('superseded');
let preparing: { controller: AbortController; release(): void } | undefined;
let draining = false;

function cancelPreparation(reason?: DOMException) {
  preparing?.controller.abort(reason);
  if (!draining) preparing?.release();
}

async function prepareForWarp(
  world: World, map: ENUM_WORLD, pos?: { x: number; y: number }
): Promise<PreparedTerrain | typeof superseded> {
  const controller = new AbortController();
  const cancelled = new Promise<typeof superseded>(resolve => {
    preparing = { controller, release: () => resolve(superseded) };
  });
  const disposed = world.scene.onDisposeObservable?.addOnce(() => {
    if (preparing?.controller === controller) cancelPreparation();
  });
  try {
    const task = prepareTerrain(world.scene, map, pos ?? maps.spawn(map), controller.signal);
    const result = await Promise.race([task, cancelled]);
    if (result === superseded) {
      // Shared downloads and in-flight GPU work must finish under their
      // original owner. Bound this to one retiring task, even in a warp storm.
      draining = true;
      void task.then(disposePreparedTerrain, () => {}).catch(error => {
        console.error('Could not release superseded terrain', error);
      }).finally(() => {
        draining = false;
        if (preparing?.controller.signal.aborted) preparing.release();
      });
      if (controller.signal.reason?.name === 'TimeoutError') throw controller.signal.reason;
    } else if (controller.signal.aborted) {
      // A previous download was still draining, so cancellation could not
      // release the queue immediately. Never install a late resolved result.
      disposePreparedTerrain(result);
      controller.signal.throwIfAborted();
    }
    return result;
  } finally {
    preparing = undefined;
    if (disposed) world.scene.onDisposeObservable.remove(disposed);
  }
}

/** The records of the map on screen, kept for `reloadMapObjects`. */
let sceneObjects: MapObjectRecord[] = [];
let sceneWorld: World | null = null;
let completedSerial = -1;

/** Skip the cover only for a position change on an already playable map.
 * Checking world.mapIndex alone mistakes the queued destination for the
 * installed terrain. Failed, unfinished and superseded loads stay covered.
 */
export function canWarpInPlace(world: World, map: ENUM_WORLD): boolean {
  return completedSerial === warpSerial && sceneWorld === world && sceneMap === map &&
    world.mapIndex === map && !!world.terrain && !needsTerrain && !world.scene.isDisposed &&
    Store.uiState === UIState.World && !Store.isLoading && !sceneHeld() &&
    isStaged(world.playerEntity) && !world.playerEntity?.modelObject?.LoadFailed;
}

type MapObjectRecord = {
  id: number;
  pos: IVector3Like;
  rot: IVector3Like;
  scale: number;
};

/**
 * The map's own setup: the look director takes the map (its profile, and
 * with it the clear colour - `SetWorldClearColor` bytes on Classic,
 * SceneManager.cpp:336-365), then the entry's `create` - which binds the
 * map's object classes into `MapTileObjects` and adds whatever entities the
 * map owns. Every per-map decision lives on the entry
 * (`src/maps/<name>/index.ts`); nothing here tests the world number.
 */
async function loadWorld(world: World) {
  if (!world.terrain) return;

  lookDirector()?.setMap(world.mapIndex);

  await maps.create(world);
}

function createObjects(world: World, objs: MapObjectRecord[]) {
  const batching = propBatchingActive();
  if (batching && world.playerEntity && new URLSearchParams(globalThis.location?.search).get('streamProps') !== '0') {
    const net = (globalThis.navigator as (Navigator & { connection?: { saveData?: boolean } }) | undefined)?.connection;
    const shared = sharedModelsEnabled && gameVersion.data.assets === './game-assets/';
    const map = world.mapIndex;
    const canWarm = () => !Store.isLoading && !net?.saveData && !world.scene.isDisposed && world.mapIndex === map;
    streamMapProps(world, canWarm, shared ? (type, factory) => {
      if (factory === MapTileObject) return primeMapBody(assetWorldNum(map), type, canWarm);
      return undefined;
    } : undefined);
  }

  for (const data of objs) {
    // CreateObject (ZzzObject.cpp:4433-4435) discards records outside the
    // 16×16 block grid (1600 MU units per block).
    const blockX = Math.floor(data.pos.x / 1600);
    const blockY = Math.floor(data.pos.y / 1600);
    if (blockX < 0 || blockX >= 16 || blockY < 0 || blockY >= 16) continue;
    // NaN coordinates (two Devias gate records) pass the range test above and
    // would otherwise become entities with a NaN position.
    if (!Number.isFinite(blockX) || !Number.isFinite(blockY)) continue;

    // AngleMatrix is Rz·Ry·Rx in a Z-up right-handed frame; our model-root
    // mirror means every axis is negated on the way in. Pitch/roll are
    // negated here, yaw stays MU-positive and is flipped by toRenderAngles
    // (see common/renderAngles.ts). Previously only yaw was negated, which
    // mirrored every tilted object (fences, signs, rocks, ramps).
    const angles = new Vector3(
      -toRadians(data.rot.x),
      toRadians(data.rot.z),
      -toRadians(data.rot.y)
    );

    const pos = new Vector3(
      data.pos.x / world.terrainScale,
      data.pos.z / world.terrainScale,
      data.pos.y / world.terrainScale
    );

    const modelFactory = world.terrain!.MapTileObjects[data.id] || MapTileObject;

    // Scenery the batches can draw gets no model factory and no visibility
    // radius: the per-object systems never see it (common/propBatches.ts).
    if (batching && propBatchExclusion(world, data.id, modelFactory) === null) {
      // A lit type keeps the per-object path for its light alone: a
      // `LightCarrier` (no model) under the same radius and loader, so the
      // lamp comes and goes with the hero exactly as it did.
      const carrier = propTypeCarriesLight(world, data.id)
        ? {
            modelFactory: LightCarrier,
            visibility: {
              state: 'hidden' as const,
              lastChecked: Math.random() * 0.2,
            },
          }
        : {};

      const entity = world.add({
        worldIndex: world.mapIndex,
        transform: {
          pos,
          rot: angles,
          scale: data.scale,
        },
        modelId: data.id,
        propBatch: { type: data.id, chunk: 0 },
        ...carrier,
      });

      addPropToBatch(world, entity, modelFactory);
      continue;
    }

    world.add({
      worldIndex: world.mapIndex,
      transform: {
        pos,
        rot: angles,
        scale: data.scale,
      },
      modelId: data.id,
      modelFactory,
      visibility: {
        state: 'hidden',
        // Spread over the first 0.2 s so the 9 000 distance checks - and the
        // model instantiations they trigger - do not all land in one frame,
        // and stay staggered afterwards (CalculateVisibilitySystem re-arms
        // each entity relative to its own check).
        lastChecked: Math.random() * 0.2,
      },
    });
  }
}

function unloadMap(world: World, oldMap: ENUM_WORLD, newMap: ENUM_WORLD) {
  // A copy: `world.remove` mutates the live query while it is iterated,
  // which skipped every other entity of the map just left.
  const entities = [...world.with('worldIndex')];

  for (const e of entities) {
    if (e === world.playerEntity) continue;
    if (e.worldIndex === oldMap) {
      world.remove(e);
      e.onDispose?.();
      e.modelObject?.dispose();
    }
  }

  // Before the prototypes' folder is evicted below: the chunks share their
  // geometry.
  disposePropBatches();

  if (world.terrain) {
    // Before the ground it stands on: the field holds the tile array the old
    // material is about to dispose.
    disposeGrassField();
    world.terrain.mesh.material?.dispose(true, true);
    world.terrain.mesh.dispose(false, true);
    world.terrain = null;
  }

  // The old map's own GLBs (`Object<n>/`) have no user left; shared folders
  // (`Player/`, `Item/`, `Npc/`) are not touched. Blood Castle floors share
  // one folder, so a same-folder warp keeps everything.
  const oldAssets = assetWorldNum(oldMap);
  if (oldAssets !== assetWorldNum(newMap)) {
    // Keys are `./game-assets/Object4/Object40.glb`; the leading slash keeps
    // `Object4/` from matching `Object14/`.
    evictContainers(world.scene, `/Object${oldAssets}/`);
  }
}

/**
 * Keep input covered during backoff. The old terrain can survive a failed
 * preparation but the server may have already moved the character.
 */
function failWarp(
  world: World,
  map: ENUM_WORLD,
  oldMap: ENUM_WORLD,
  error: unknown,
  pos?: { x: number; y: number },
  attempt = 0
) {
  console.error(`Could not load world ${map}; staying on ${oldMap}:`, error);
  completedSerial = -1;
  const failedSerial = warpSerial;
  world.mapIndex = oldMap;
  setShadowWorld(oldMap);
  const delay = WARP_RETRY_DELAYS_MS[attempt];
  Store.setSceneLoading(true);
  if (delay === undefined) Store.setWarpStalled(true);
  EventBus.emit('warpFailed', { map, error });
  if (delay === undefined) return;

  setTimeout(() => {
    // A warp of its own since, or the map arrived some other way: that one
    // owns the scene now.
    if (warpSerial !== failedSerial || world.scene.isDisposed ||
        world.mapIndex !== oldMap || (sceneMap === map && !needsTerrain && world.terrain)) return;
    loadMapIntoScene(world, map, pos, attempt + 1);
  }, delay);
}

/**
 * Rebuild the map's objects in place - every record back through
 * `createObjects` under the current options. The scenery batching toggle
 * changes which path a record takes, and that is decided at creation.
 */
export function reloadMapObjects(): Promise<void> {
  loadQueue = loadQueue.then(() => {
    const world = sceneWorld;
    if (!world || world.scene.isDisposed || !world.terrain || needsTerrain || world.mapIndex !== sceneMap) return;

    // A copy: `world.remove` mutates the live query while it is iterated.
    for (const e of [...world.with('modelId', 'worldIndex')]) {
      if (e.worldIndex !== sceneMap) continue;
      world.remove(e);
      e.modelObject?.dispose();
    }

    disposePropBatches();

    createObjects(world, sceneObjects);
  });

  return loadQueue;
}

export function loadMapIntoScene(
  world: World,
  map: ENUM_WORLD,
  pos?: { x: number; y: number },
  attempt = 0
): Promise<void> {
  const serial = ++warpSerial;
  cancelPreparation();
  if (!attempt) Store.setWarpStalled(false);

  // Here, not in `runLoad`: the load is queued behind a microtask, while the
  // packet the warp came from is dispatched in a loop that drains the whole
  // received frame first. Everything the server puts in scope in that frame -
  // the players and NPCs already standing on the map we are being placed on -
  // would otherwise be stamped with the map we are leaving, and swept by this
  // load's `unloadMap`. The scene teardown keys off `sceneMap`, not this, so
  // running ahead is what this field is for.
  world.mapIndex = map;

  // Only preparation is private and safe to abandon. If a previous task is
  // still draining, or installation is already mutating the live scene,
  // offer a restart without starting a second writer. A late success can
  // still finish the current warp.
  const deadline = setTimeout(() => {
    if (serial !== warpSerial || world.scene.isDisposed) return;
    Store.setWarpStalled(true);
    if (preparing && !preparing.controller.signal.aborted) {
      cancelPreparation(new DOMException('Terrain preparation timed out', 'TimeoutError'));
    }
  }, WARP_TIMEOUT_MS);

  loadQueue = loadQueue
    .then(() => runLoad(world, map, pos, serial, attempt))
    // Unexpected failures (a map entry's `create`, object creation) used to
    // be unhandled rejections that also left the loading screen up: same
    // recovery as a failed terrain build.
    .catch(error => {
      if (serial === warpSerial && !world.scene.isDisposed)
        failWarp(world, map, sceneMap, error, pos, attempt);
    })
    .finally(() => clearTimeout(deadline));
  return loadQueue;
}

async function runLoad(
  world: World,
  map: ENUM_WORLD,
  pos: { x: number; y: number } | undefined,
  serial: number,
  attempt: number
) {
  // Superseded while queued: the newest request does the whole job itself,
  // and already owns `world.mapIndex`.
  if (serial !== warpSerial || world.scene.isDisposed) return;

  const oldMap = sceneMap;

  // Before anything loads: a shadowless world (Icarus) must not build blob
  // clones for the objects it is about to create.
  setShadowWorld(map);

  if (oldMap !== map || needsTerrain || !world.terrain) {
    // Download and parse first, while the old map is still whole: every
    // failure that can be recovered from happens here.
    if (sharedModelsEnabled && gameVersion.data.assets === './game-assets/') {
      warmModelCatalog(assetWorldNum(map));
    }
    let prepared: PreparedTerrain;
    try {
      const result = await prepareForWarp(world, map, pos);
      if (result === superseded) return;
      prepared = result;
    } catch (error) {
      if (serial === warpSerial && !world.scene.isDisposed) failWarp(world, map, oldMap, error, pos, attempt);
      return;
    }

    // Another warp was requested while this one downloaded; it owns the
    // scene now.
    if (serial !== warpSerial || world.scene.isDisposed) {
      disposePreparedTerrain(prepared);
      return;
    }

    unloadMap(world, oldMap, map);
    needsTerrain = true;
    sceneWorld = null;
    sceneObjects = [];

    // Weather is global - the proxy computes one sky for every client, and the
    // packet is not re-sent on warp - so `Store.weather` deliberately carries
    // across the gate: the same shower really is still falling on the far side.
    // What is reset is only `RainCurrent`, so the rain fades back in over its
    // ramp instead of being at full strength in the first frame of a map the
    // player has not seen yet. Whether it may fall here at all is the rain
    // slot's business (`maps.isOutdoor` / `SNOW_MAPS`), not this line's.
    weather.reset();
    // Every light source registered against the old terrain light field;
    // the field is rebuilt from the new bake and nothing may outlive it.
    lighting.reset();
    // Every live skill effect and pooled card belongs to the old scene graph.
    effects.reset();
    disposeEffectLights();
    disposeEffectParticles();
    // Every event window, clock and result box belongs to the map just left.
    events.reset();
    // Re-use delays belong to the world just left; buff stamps are rebased.
    skills.reset();
    // Swing latch, Nova charge, Dark Side follow-ups: all aimed at the old map.
    combat.reset();
    // The NPC quest dialogs belong to the NPC just walked away from; quest
    // states are the character's and survive.
    quests.reset();
    // The old map's ambient beds, the footstep latch, the listener pin.
    sound.reset();
    // Whatever a map entry kept for the world just left.
    maps.reset();
    clearSigns(world.scene);
    trimActorModels(world.scene);
    // Before the new map's terrain material binds the mask: otherwise the
    // first frames of a snow map would be masked by the last map's roofs.
    resetTerrainMask();

    let built: Awaited<ReturnType<typeof getTerrainData>>;
    try {
      built = await getTerrainData(world, map, prepared);
    } catch (error) {
      // The old map is gone. A retry must rebuild the terrain.
      if (serial === warpSerial && !world.scene.isDisposed) failWarp(world, map, oldMap, error, pos, attempt);
      return;
    }

    // Superseded during the terrain build: nothing of this map has reached
    // the world yet, so only the build's own mesh has to go. The newer load
    // starts from the already torn-down scene.
    if (serial !== warpSerial || world.scene.isDisposed) {
      built.terrain.material?.dispose(true, true);
      built.terrain.dispose(false, true);
      return;
    }

    const {
      objects,
      terrain,
      picker,
      RequestTerrainHeight,
      IsWalkable,
      RequestTerrainFlag,
      SetTerrainFlags,
      DetachGround,
      GetTerrainTile,
      GetTerrainLayers,
      RequestTerrainLight,
    } = built;

    world.getTerrainHeight = RequestTerrainHeight;
    world.isWalkable = IsWalkable;
    world.getTerrainFlag = RequestTerrainFlag;
    world.setTerrainFlags = SetTerrainFlags;
    world.detachGround = DetachGround;
    world.getTerrainTile = GetTerrainTile;
    world.getTerrainLayers = GetTerrainLayers;
    world.getTerrainLight = RequestTerrainLight;

    // Only warm a missing packed picture for an enabled corner minimap.
    evictWorldMinimaps(map);
    prefetchWorldMinimap(map);

    // `RenderTerrain` is skipped outright for the sky map (MainScene.cpp:402):
    // the mesh exists for its height field only.
    if (map === ENUM_WORLD.WD_10ICARUS) {
      terrain.isVisible = false;
    }

    world.terrain = {
      mesh: terrain,
      picker,
      MapTileObjects: new Array(256).fill(MapTileObject),
      extraHeight: 0,
    };

    // From this point teardown owns the newly installed terrain. A newer
    // warp may already have assigned world.mapIndex when map setup returns.
    sceneMap = map;
    await withSceneObjects(map, objects, () => loadWorld(world));
    if (world.scene.isDisposed || world.mapIndex !== map) return;

    const filteredObjects = objects;

    applyMapObjectFixups(map, filteredObjects);

    sceneObjects = filteredObjects;
    sceneWorld = world;

    if (!DISABLE_OBJECTS_LOADING) createObjects(world, filteredObjects);
    needsTerrain = false;
  }

  sceneMap = map;

  // A newer warp was requested while this map's own setup ran: it owns the
  // hero's position and the ready handshake, and tears this scene down once
  // its files are in. Saying the warp completed here would send the server's
  // `ClientReadyAfterMapChange` for the wrong map.
  if (serial !== warpSerial || world.scene.isDisposed) return;

  if (world.playerEntity) {
    world.playerEntity.worldIndex = map;
    if (gameVersion.data.assets === './game-assets/') rememberWorld(assetWorldNum(map));
    const playerPos = world.playerEntity.transform.pos;

    if (pos) {
      playerPos.x = pos.x;
      playerPos.z = pos.y;
    } else {
      const spawn = maps.spawn(map);

      if (spawn) {
        playerPos.x = spawn.x;
        playerPos.z = spawn.y;
      }
    }

    playerPos.y = world.getTerrainHeight(playerPos.x, playerPos.z);

    const { pathfinding } = world.playerEntity;
    pathfinding.path = null;
    pathfinding.from = { x: playerPos.x, y: playerPos.z };
    pathfinding.to = { x: playerPos.x, y: playerPos.z };

    Store.syncPlayerAppearance();
  }

  completedSerial = serial;
  Store.setWarpStalled(false);
  EventBus.emit('warpCompleted', { map });
}
