import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine';
import '@babylonjs/core/Meshes/thinInstanceMesh';
import { ArcRotateCamera, CreateBox, Mesh, Scene, StandardMaterial, Vector3 } from '../libs/babylon/exports';
import type { World } from '../ecs/world';
import type { ModelObject } from './modelObject';
import { sceneHeld } from './sceneGate';
import { GameOptions } from './gameOptions';
import { ChunkLight } from './propBatchLight';
import * as bounds from './shadowBounds';
import * as lightField from './terrainDynamicLight';
import { packBodyLightFor } from './itemMaterial';
import {
  addPropToBatch, disposePropBatches, flushPropBatches, propBatchStats, streamMapProps, updatePropBatches,
} from './propBatches';

vi.mock('./gameOptions', () => ({ GameOptions: { renderDistance: 0, lightingQuality: 1 } }));
vi.mock('./modelObject', () => ({
  extendByPosedLocalBounds: () => false,
  ModelObject: { BLOB_SHADOW_MIN_HEIGHT: 0.75, BLOB_SHADOW_MAX_FOOTPRINT: 4 },
}));
vi.mock('./itemMaterial', () => ({ packBodyLightFor: vi.fn(), packBodyLight: vi.fn() }));
vi.mock('./blendMeshes', () => ({ blendMeshFor: () => -1 }));
vi.mock('./objectShadow', () => ({
  SHADOW_FADE_START: 2.5,
  meshCasts: (mesh: Mesh) => mesh.name !== 'glow', shadowStateVersion: () => 0,
  blobShadowsActive: () => true, projectedMargin: () => 1, getShadowMaterial: () => null,
}));
vi.mock('../lighting/mapObjectLights', () => ({ lightEmittersFor: () => [] }));
vi.mock('../libs/mu/terrainOverlay', () => ({ needsTerrainMask: () => false }));
vi.mock('../weather/snowCover', () => ({ SNOW_GROUND_MAPS: new Set() }));
vi.mock('../scenes/shadows', () => ({ CSM_CASTER_REACH: 32 }));
vi.mock('../ecs/systems/ceilingHideSystem', () => ({ mayBeCeilingPiece: () => false }));
vi.mock('../ecs/systems/mapDoorSystem', () => ({}));
vi.mock('../libs/mu/restObjects', () => ({}));
vi.mock('../maps/rooms', () => ({}));
vi.mock('./effectOnlyObjects', () => ({}));
vi.mock('./meshAnimation', () => ({}));

let engine: NullEngine, scene: Scene, world: World, hero: Vector3;
beforeEach(() => {
  GameOptions.lightingQuality = 1;
  engine = new NullEngine();
  scene = new Scene(engine);
  hero = Vector3.Zero();
  new ArcRotateCamera('camera', 0, 1, 8, Vector3.Zero(), scene);
  scene.updateTransformMatrix(true);
  world = {
    scene, mapIndex: 0, playerEntity: { transform: { pos: hero } }, getTerrainLight: () => Vector3.One(),
  } as unknown as World;
});
afterEach(() => {
  disposePropBatches();
  scene.dispose();
  engine.dispose();
  vi.restoreAllMocks();
});

function add(modelId: number, wait?: Promise<void>, x = 0) {
  class Prop {
    node = new Mesh('root', scene);
    gltf = { mesh: this.node, animationGroups: [] };
    Ready = false;
    async init() {
      if (wait) await wait;
      CreateBox('prop', {}, scene).parent = this.node;
      this.Ready = true;
    }
    updateLocation() {}
    dispose() { this.node.dispose(); }
  }
  const transform = { pos: new Vector3(x, 0, 0), rot: Vector3.Zero(), scale: 1 };
  addPropToBatch(world, { modelId, transform }, Prop as unknown as typeof ModelObject);
}

it('defers distant batches until the hero moves and promotes an in-flight warm without reloading', async () => {
  let warm = false;
  let finish!: () => void;
  const delay = new Promise<void>(resolve => { finish = resolve; });
  streamMapProps(world, () => warm);
  add(1);
  add(2, delay, 70);
  add(3, undefined, 210);
  expect(sceneHeld()).toBe(true);
  frame();
  expect(propBatchStats()).toMatchObject({ instances: 1, pending: 0, deferred: 2 });
  expect(sceneHeld()).toBe(false);
  warm = true;
  frame();
  expect(propBatchStats()).toMatchObject({ pending: 1, deferred: 1 });
  expect(sceneHeld()).toBe(false);
  hero.x = 70;
  frame();
  expect(sceneHeld()).toBe(true);
  finish();
  await delay;
  frame();
  expect(sceneHeld()).toBe(false);
  hero.x = 210;
  frame();
  expect(propBatchStats()).toMatchObject({ instances: 3, pending: 0, deferred: 0 });
});

it('releases the gate exactly when all types finish, including late placements and rebuilds', () => {
  add(1);
  add(1);
  add(2);
  expect(propBatchStats()?.pending).toBe(2);
  expect(sceneHeld()).toBe(true);
  frame();
  expect(sceneHeld()).toBe(false);
  add(1);
  add(1);
  expect(propBatchStats()?.pending).toBe(1);
  frame();
  expect(propBatchStats()?.instances).toBe(5);
  GameOptions.lightingQuality = 0;
  frame();
  expect(propBatchStats()?.pending).toBe(2);
  frame();
  expect(propBatchStats()?.pending).toBe(0);
  expect(sceneHeld()).toBe(false);
});

it('releases a failed prototype and ignores its callback after disposal', async () => {
  const error = vi.spyOn(console, 'error').mockImplementation(() => {});
  world.removeComponent = vi.fn();
  world.addComponent = vi.fn();
  add(4, Promise.reject(new Error('missing model')));
  await new Promise<void>(resolve => queueMicrotask(resolve));
  expect(error).toHaveBeenCalledOnce();
  expect(propBatchStats()?.pending).toBe(0);
  expect(sceneHeld()).toBe(false);
  add(5, Promise.reject(new Error('cancelled')));
  disposePropBatches();
  await new Promise<void>(resolve => queueMicrotask(resolve));
  expect(error).toHaveBeenCalledOnce();
  expect(sceneHeld()).toBe(false);
});

function frame() {
  flushPropBatches(world);
  updatePropBatches(world, 1 / 60);
}

it('reactivates the old cell when another type arrives as the hero returns', async () => {
  let finish!: () => void;
  add(1);
  add(2, new Promise<void>(resolve => { finish = resolve; }));
  hero.x = 100;
  frame();
  const old = scene.meshes.find(m => m.metadata?.propBatch)!;
  expect(old.isEnabled()).toBe(false);
  expect(propBatchStats()?.pending).toBe(1);

  finish();
  await Promise.resolve();
  hero.x = 0;
  frame();
  expect(propBatchStats()?.meshesOn).toBe(2);
  expect(old.isEnabled()).toBe(true);
  expect(propBatchStats()?.clipsPaused).toBe(0);
});

it.each([0, 1, 2])('parks untouched props and wakes only Classic on light changes (tier %i)', tier => {
  GameOptions.lightingQuality = tier;
  let revision = 0;
  vi.spyOn(lightField, 'terrainLightTouchedVersion').mockImplementation(() => revision);
  vi.spyOn(lightField, 'terrainLightTouchesSample').mockImplementation(() => revision === 1);
  vi.spyOn(lightField, 'terrainLightReaches').mockReturnValue(true);
  const update = vi.spyOn(ChunkLight.prototype, 'update');
  add(1);
  frame();
  frame();
  expect(propBatchStats()?.meshesOn).toBe(1);
  expect(update).not.toHaveBeenCalled();
  revision++;
  frame();
  frame();
  expect(update).toHaveBeenCalledTimes(tier === 0 ? 2 : 0);
  revision++;
  frame(); // The previous light's contribution has to be removed once.
  expect(update).toHaveBeenCalledTimes(tier === 0 ? 3 : 0);
  hero.x = 100;
  frame();
  hero.x = 0;
  frame();
  expect(update).toHaveBeenCalledTimes(tier === 0 ? 3 : 0);
});

it('writes separate light slots and rebuilds the tracker when returning to Classic', () => {
  const track = vi.spyOn(ChunkLight.prototype, 'beginFull');
  vi.mocked(packBodyLightFor).mockClear();
  add(1);
  add(1);
  frame();
  expect(track).not.toHaveBeenCalled();
  const writes = vi.mocked(packBodyLightFor).mock.calls;
  expect(writes.map(args => args[5])).toEqual([0, 4]);
  expect(writes[0][4]).toBe(writes[1][4]);
  expect(writes[0][4][3]).toBe(1);
  expect(writes[0][4][7]).toBe(1);
  GameOptions.lightingQuality = 0;
  frame();
  frame();
  expect(track).toHaveBeenCalledOnce();
  expect(propBatchStats()?.meshesOn).toBe(1);
});

function classic(scales: number[], sways = false) {
  GameOptions.lightingQuality = 0;
  class Prop {
    node = new Mesh('root', scene);
    CastsShadow = true;
    gltf = { mesh: this.node, animationGroups: sways ? [{
      isStarted: true, restart() {}, pause() {},
      targetedAnimations: [{ animation: { getKeys: () => [{ value: 0 }, { value: 1 }] } }],
    }] : [] };
    Ready = false;
    async init() {
      for (const name of ['body', 'glow', 'base']) CreateBox(name, {}, scene).parent = this.node;
      this.Ready = true;
    }
    updateLocation() {}
    dispose() { this.node.dispose(); }
  }
  scales.forEach((scale, i) => {
    const transform = { pos: new Vector3(i * 4, 0, 1), rot: Vector3.Zero(), scale };
    addPropToBatch(world, { modelId: 3, transform }, Prop as unknown as typeof ModelObject);
  });
  frame();
  return scene.meshes.filter(m => m.metadata?.propBatch) as Mesh[];
}

it('shares immutable matrix data for a full Classic silhouette, keeping distinct attribute views', () => {
  const upload = vi.spyOn(Mesh.prototype, 'thinInstanceSetBuffer');
  const [body, shadow] = classic([1]);
  const matrices = upload.mock.calls.filter(c => c[0] === 'matrix');
  expect(matrices[0][1]).toBe(matrices[1][1]);
  expect(body.getVertexBuffer('world0')).not.toBe(shadow.getVertexBuffer('world0'));
  expect(body.metadata.placementBounds).toHaveLength(6);
  expect(shadow.metadata.placementBounds).toEqual(new Float32Array([-1.5,0,-0.5,1.5,4,2.5]));
});

it('compacts both shadow matrices and bounds in caster order across noncasting parts', () => {
  const parts = classic([0.4, 1, 5, 2, 0.4]);
  const shadows = parts.filter(m => m.name.includes('_pbShadow'));
  expect(shadows.map(m => m.name.split('_')[0])).toEqual(['body','base']);
  for (const shadow of shadows) {
    expect(shadow.thinInstanceGetWorldMatrices().map(m => m.m[12])).toEqual([4, 12]);
    expect(shadow.metadata.placementBounds).toEqual(new Float32Array([
      2.5,0,-0.5,5.5,4,2.5, 10,0,-1,14,4,3,
    ]));
  }
});

it('has no projected mesh when all placements fail the size gate', () => {
  expect(classic([0.2, 6])).toHaveLength(3);
});

it('does not use fixed placement boxes for swaying geometry or its shadow', () => {
  const parts = classic([1, 2], true);
  expect(parts).toHaveLength(5);
  for (const mesh of parts) expect(mesh.metadata.placementBounds).toBeUndefined();
});

it.each(['opaque', 'alpha', 'moved', 'layer', 'high'])('keeps distinct placement data for %s multipart casters', mode => {
  GameOptions.lightingQuality = 0;
  const upload = vi.spyOn(Mesh.prototype, 'thinInstanceSetBuffer');
  class Prop {
    node = new Mesh('root', scene);
    CastsShadow = true;
    gltf = { mesh: this.node, animationGroups: [] };
    Ready = false;
    async init() {
      for (const x of [0, 1]) {
        const m = new Mesh('piece' + x, scene, this.node);
        m.metadata = { diffuseTexture: { hasAlpha: x === 1 && mode === 'alpha' } };
        m.setVerticesData('position', [x,0,0, x+1,0,0, x,1,1]);
        m.isUnIndexed = true;
        if (x && mode === 'moved') m.position.x = .25;
        if (x && mode === 'layer') m.layerMask = 2;
      }
      this.Ready = true;
    }
    updateLocation() {}
    dispose() { this.node.dispose(); }
  }
  for (const x of [0, 4, 8, 36]) {
    const transform = { pos: new Vector3(x, mode === 'high' ? 2 : 0, 1), rot: Vector3.Zero(), scale: x === 4 ? .25 : 1 };
    addPropToBatch(world, { modelId: 3, transform }, Prop as unknown as typeof ModelObject);
  }
  frame();
  const parts = scene.meshes.filter(m => m.metadata?.propBatch) as Mesh[];
  const shadows = parts.filter(m => m.name.includes('_pbShadow'));
  expect(shadows).toHaveLength(mode === 'opaque' ? 2 : 4);
  expect(parts.filter(m => !shadows.includes(m)).map(m => m.getTotalVertices())).toEqual([3,3,3,3]);
  const matrix = upload.mock.calls.filter(c => c[0] === 'matrix' && c[1]?.length === 48);
  expect(matrix).toHaveLength(2);
  expect(matrix[0][1] === matrix[1][1]).toBe(mode !== 'moved');
  if (mode !== 'opaque') return;
  const [a,b] = shadows;
  expect(a.getTotalVertices()).toBe(6);
  expect(b.getTotalVertices()).toBe(6);
  expect(a.getVertexBuffer('position')!.getBuffer()).toBe(b.getVertexBuffer('position')!.getBuffer());
  expect(a.getVertexBuffer('world0')!.getBuffer()).not.toBe(b.getVertexBuffer('world0')!.getBuffer());
  expect(a.thinInstanceGetWorldMatrices().map(m => m.m[12])).toEqual([0,8]);
  expect(b.thinInstanceGetWorldMatrices()[0].m[12]).toBe(36);
  const expected = [
    -1,0,0,2,4,3, 7,0,0,10,4,3, 0,0,0,3,4,3, 8,0,0,11,4,3,
  ];
  expect(a.metadata.placementBounds).toHaveLength(expected.length);
  const geometryCount = scene.geometries.length;
  const shared = a.getVertexBuffer('position')!.getBuffer()!;
  expect(shared.references).toBe(2);
  expected.forEach((v, i) => expect(a.metadata.placementBounds[i]).toBeCloseTo(v, 6));
  GameOptions.lightingQuality = 1;
  frame();
  frame();
  expect(a.isDisposed() && b.isDisposed()).toBe(true);
  expect(shared.references).toBe(0);
  expect(propBatchStats()?.shadowMeshes).toBe(0);
  GameOptions.lightingQuality = 0;
  frame();
  frame();
  expect(propBatchStats()?.shadowMeshes).toBe(2);
  expect(scene.geometries.length).toBe(geometryCount);
});

it('invalidates stationary cells on hero motion, range and late arrivals', () => {
  GameOptions.renderDistance = 0;
  try {
    add(1);
    frame();
    frame();
    expect(propBatchStats()?.meshesOn).toBe(1);
    hero.x = 64;
    frame();
    expect(propBatchStats()?.meshesOn).toBe(0);
    GameOptions.renderDistance = 1;
    frame();
    expect(propBatchStats()?.meshesOn).toBe(1);
    add(2);
    frame();
    expect(propBatchStats()?.meshesOn).toBe(2);
    GameOptions.renderDistance = 0;
    frame();
    expect(propBatchStats()?.meshesOn).toBe(0);
    hero.x = 0;
    frame();
    expect(propBatchStats()?.meshesOn).toBe(2);
  } finally {
    GameOptions.renderDistance = 0;
  }
});

it('skips invisible light trackers and forces a refresh on reentry', () => {
  GameOptions.lightingQuality = 0;
  // Keep this chunk in a live light footprint throughout the trip.
  vi.spyOn(lightField, 'terrainLightTouchesSample').mockReturnValue(true);
  const updates = vi.spyOn(ChunkLight.prototype, 'update');
  add(1);
  frame();
  const tracker = updates.mock.contexts[0];
  hero.x = 100;
  frame();
  frame();
  expect(updates).toHaveBeenCalledOnce();
  expect(tracker).toMatchObject({ skipped: true });
  hero.x = 0;
  frame();
  expect(updates).toHaveBeenCalledTimes(2);
  expect(tracker).toMatchObject({ skipped: false });
  add(2);
  frame();
  expect(updates).toHaveBeenCalledTimes(4);
});

it.each(['same', 'tall', 'no blob', 'uniform', 'texture barrier', 'different texture', 'different flag', 'transparent', 'layer', 'shifted'])(
  'keeps texture and render state boundaries when batching bodies (%s)', mode => {
    GameOptions.lightingQuality = 0;
    class Prop {
      node = new Mesh('root', scene);
      CastsShadow = mode !== 'no blob';
      gltf = { mesh: this.node, animationGroups: [] };
      Ready = false;
      async init() {
        const mat = new StandardMaterial('same', scene), tex = { hasAlpha: false };
        if (mode === 'transparent') mat.alpha = .5;
        for (let i = 0; i < 3; i++) {
          const m = new Mesh('part' + i, scene, this.node);
          m.setVerticesData('position', [0,0,0, 1,0,0, 0,1,1]);
          m.isUnIndexed = true;
          m.material = i === 1 && mode !== 'uniform' && mode !== 'texture barrier' ? new StandardMaterial('other', scene) : mat;
          m.metadata = { diffuseTexture: (i === 2 && mode === 'different texture') || (i === 1 && mode === 'texture barrier') ? { ...tex } : tex };
          if (i === 2 && mode === 'layer') m.layerMask = 2;
          if (i === 2 && mode === 'shifted') m.position.x = .2;
          if (i === 2 && mode === 'different flag') m.metadata.snowCap = true;
        }
        this.Ready = true;
      }
      updateLocation() {}
      dispose() { this.node.dispose(); }
    }
    for (const x of [0, 3, 34]) {
      const transform = { pos: new Vector3(x, mode === 'tall' ? 4 : 0, 1), rot: Vector3.Zero(), scale: 1 };
      addPropToBatch(world, { modelId: 1, transform }, Prop as unknown as typeof ModelObject);
    }
    frame();
    const parts = scene.meshes.filter(m => m.metadata?.propBatch && !m.name.includes('_pbShadow')) as Mesh[];
    const shadows = scene.meshes.filter(m => m.name.includes('_pbShadow')) as Mesh[];
    const merged = ['same', 'tall', 'no blob'].includes(mode);
    expect(parts).toHaveLength(mode === 'uniform' ? 2 : merged ? 4 : 6);
    if (mode === 'uniform') {
      expect(shadows).toHaveLength(2);
      for (const [i, m] of parts.entries()) {
        expect(m.getVertexBuffer('position')!.getBuffer()).toBe(shadows[i].getVertexBuffer('position')!.getBuffer());
        expect(m.getVertexBuffer('world0')!.getBuffer()).toBe(shadows[i].getVertexBuffer('world0')!.getBuffer());
      }
      expect(parts[0].getVertexBuffer('world0')!.getBuffer()).not.toBe(parts[1].getVertexBuffer('world0')!.getBuffer());
    }
    if (mode === 'no blob') expect(shadows).toHaveLength(0);
    if (mode === 'tall') expect(shadows.map(m => m.getTotalVertices())).toEqual([3,3,3,3,3,3]);
    expect(parts.reduce((n,m) => n + m.getTotalVertices() * m.thinInstanceCount, 0)).toBe(27);
    if (merged) {
      expect(parts[0].metadata.placementBounds).toHaveLength(24);
      expect(parts[0].getVertexBuffer('position')?.getBuffer()).toBe(parts[2].getVertexBuffer('position')?.getBuffer());
      expect(parts[0].thinInstanceGetWorldMatrices().map(m => m.m[12])).toEqual([0,3]);
      GameOptions.lightingQuality = 1;
      frame(); frame();
      expect(parts.every(m => m.isDisposed())).toBe(true);
    }
  });

it('shares compact immutable matrices across compatible partial shadow casters', () => {
  const spy = vi.spyOn(Mesh.prototype, 'thinInstanceSetBuffer');
  const shadows = classic([1,1,.25,1,2]).filter(m => m.name.includes('_pbShadow'));
  const data = spy.mock.calls.filter(c => c[0] === 'matrix' && c[1]?.length === 64);
  expect(data).toHaveLength(2);
  expect(data[0][1]).toBe(data[1][1]);
  for (const m of shadows) expect(m.thinInstanceGetWorldMatrices().map(x => x.m[12])).toEqual([0,4,12,16]);
  expect(shadows[0].getVertexBuffer('world0')?.getBuffer()).toBe(shadows[1].getVertexBuffer('world0')?.getBuffer());
});

it('retains pending prototypes through a tier switch and orders late rebuilds by original type', async () => {
  let resolve!: () => void;
  add(1);
  add(2, new Promise<void>(ok => { resolve = ok; }));
  frame();
  add(1);
  GameOptions.lightingQuality = 2;
  updatePropBatches(world, 1 / 60);
  expect(propBatchStats()?.pending).toBe(2);
  resolve();
  await Promise.resolve();
  frame();
  expect(scene.meshes.filter(m => m.metadata?.propBatch).map(m => m.name)).toEqual(['prop_pb1_0','prop_pb2_0']);
  expect(propBatchStats()?.pending).toBe(0);
});

it('trims only a hidden suffix on the main pass and keeps merged parts in instance order', () => {
  const body = classic([1, 1, 1, 1])[0];
  const draw = vi.spyOn(Mesh.prototype, '_draw').mockReturnValue(body);
  const camera = scene.activeCamera!;
  engine.currentRenderPassId = camera.renderPassId;
  // Retain x <= 5. Four placements are centred at x = 0, 4, 8, 12.
  for (const plane of scene.frustumPlanes) {
    plane.normal.set(-1, 0, 0);
    plane.d = 5;
  }
  const count = () => {
    body._draw(body.subMeshes[0], 0, 4);
    expect(body.thinInstanceCount).toBe(4);
    return draw.mock.calls.at(-1)![2];
  };
  expect(count()).toBe(2);
  const boxes = body.metadata.placementBounds as Float32Array;
  const merged = new Float32Array(boxes.length * 2);
  merged.set(boxes);
  merged.set(boxes, boxes.length);
  merged.set(boxes.subarray(0, 6), boxes.length + 12);
  body.metadata.placementBounds = merged;
  expect(count()).toBe(3);
  engine.currentRenderPassId = camera.renderPassId + 1;
  expect(count()).toBe(4);
  engine.currentRenderPassId = camera.renderPassId;
  scene.skipFrustumClipping = true;
  expect(count()).toBe(4);
  scene.skipFrustumClipping = false;
  for (const plane of scene.frustumPlanes) plane.d = 18;
  expect(count()).toBe(4);
  for (const plane of scene.frustumPlanes) plane.d = 1;
  expect(count()).toBe(3); // Third instance of the merged part still sits at x = 0.
  body.metadata.placementBounds = boxes;
  expect(count()).toBe(1);
  body.unfreezeWorldMatrix();
  expect(count()).toBe(4);
});

it('shares the light stream within a chunk and restores its ownership on device loss', async () => {
  const bodies = classic([1, 1, 1, 1]).filter(m => !m.name.includes('_pbShadow'));
  const views = bodies.map(m => m.getVertexBuffer('muInst')!);
  expect(views).toHaveLength(3);
  expect(new Set(views).size).toBe(3);
  expect(new Set(views.map(v => v.getBuffer())).size).toBe(1);
  const wrapper = views[0].getWrapperBuffer();
  expect(wrapper.getData()).toHaveLength(16);
  expect(wrapper.getBuffer()?.references).toBe(3);
  const create = vi.spyOn(engine, 'createDynamicVertexBuffer');
  for (let cycle = 1; cycle <= 3; cycle++) {
    const previous = wrapper.getBuffer();
    for (const v of views) v.getWrapperBuffer()._rebuild();
    expect(create).toHaveBeenCalledTimes(cycle);
    expect(wrapper.getBuffer()).not.toBe(previous);
    expect(wrapper.getBuffer()?.references).toBe(3);
    await Promise.resolve();
  }
  const gpu = wrapper.getBuffer()!;
  GameOptions.lightingQuality = 1;
  frame();
  expect(gpu.references).toBe(0);
  expect(wrapper.getBuffer()).toBeNull();
});

it('keeps prototype vertices and index data alive through restores and a tier rebuild', async () => {
  add(1);
  frame();
  const part = () => scene.meshes.find(m => m.metadata?.propBatch) as Mesh;
  const vertices = part().getVertexBuffer('position')!.getWrapperBuffer();
  const indices = part().getTotalIndices();
  expect(indices).toBeGreaterThan(0);
  expect(vertices.getBuffer()?.references).toBe(2);
  for (let i = 0; i < 2; i++) {
    const previous = vertices.getBuffer();
    scene._rebuildGeometries();
    expect(vertices.getBuffer()).not.toBe(previous);
    expect(vertices.getBuffer()?.references).toBe(2);
    expect(part().getIndices()).toHaveLength(indices);
    await Promise.resolve();
  }
  const old = part();
  GameOptions.lightingQuality = 0;
  frame();
  frame();
  expect(old.isDisposed()).toBe(true);
  expect(part().getVertexBuffer('position')!.getWrapperBuffer()).toBe(vertices);
  expect(vertices.getBuffer()?.references).toBe(2);
  const gpu = vertices.getBuffer()!;
  disposePropBatches();
  expect(gpu.references).toBe(0);
});

it('retains each immutable matrix stream across rebuilds and independent disposal', async () => {
  const parts = classic([1, .25, 1, 2]);
  const body = parts.filter(m => !m.name.includes('_pbShadow'));
  const shadows = parts.filter(m => m.name.includes('_pbShadow'));
  const buffer = (m: Mesh) => m.getVertexBuffer('world0')!.getWrapperBuffer();
  expect(buffer(body[0])).not.toBe(buffer(shadows[0]));
  const all = buffer(body[0]), compact = buffer(shadows[0]);
  for (let cycle = 0; cycle < 3; cycle++) {
    const old = all.getBuffer();
    scene._rebuildGeometries();
    await Promise.resolve();
    expect(all.getBuffer()).not.toBe(old);
    expect(all.getBuffer()?.references).toBe(3);
    expect(compact.getBuffer()?.references).toBe(2);
    for (const m of parts) for (let i = 0; i < 4; i++) {
      const view = m.getVertexBuffer('world' + i)!;
      expect(view.getBuffer()).toBe((body.includes(m) ? all : compact).getBuffer());
      expect(view.byteOffset).toBe(i * 16);
    }
  }
  const a = all.getBuffer()!, b = compact.getBuffer()!;
  body[1].dispose();
  shadows[0].dispose();
  expect([a.references, b.references]).toEqual([2, 1]);
  expect(shadows[1].thinInstanceGetWorldMatrices().map(m => m.m[12])).toEqual([0,8,12]);
  disposePropBatches();
  expect([a.references, b.references]).toEqual([0, 0]);
});

it('reuses the mirror revision without aliasing the transforms of props and shadows', () => {
  const parts = classic([1, 1]);
  const worlds = parts.map(m => m.getWorldMatrix());
  expect(new Set(worlds).size).toBe(parts.length);
  expect(new Set(worlds.map(w => w.updateFlag)).size).toBe(1);
  const mirror = worlds[1].clone();
  expect(mirror.determinant()).toBe(-1);
  parts[0].unfreezeWorldMatrix();
  parts[0].position.x = 17;
  const changed = parts[0].computeWorldMatrix(true);
  expect(changed.m[12]).toBe(17);
  expect(changed.updateFlag).not.toBe(mirror.updateFlag);
  for (const m of parts.slice(1)) expect(m.getWorldMatrix().equals(mirror)).toBe(true);
});

it('reuses immutable placement bounds only in the matching camera draw phase', () => {
  const body = classic([1, 1, 1, 1])[0];
  const draw = vi.spyOn(Mesh.prototype, '_draw').mockReturnValue(body);
  const test = vi.spyOn(bounds, 'boxInView');
  const camera = scene.activeCamera!;
  engine.currentRenderPassId = camera.renderPassId;
  function limit(x: number) {
    for (const plane of scene.frustumPlanes) {
      plane.normal.set(-1, 0, 0);
      plane.d = x;
    }
  }
  function submit() {
    body._draw(body.subMeshes[0], 0, 4);
    return draw.mock.calls.at(-1)![2];
  }
  function phase() {
    scene.onBeforeDrawPhaseObservable.notifyObservers(scene);
    const count = submit();
    scene.onAfterDrawPhaseObservable.notifyObservers(scene);
    return count;
  }
  limit(5);
  expect([phase(), phase()]).toEqual([2, 2]);
  test.mockClear();
  expect(phase()).toBe(2);
  expect(test).not.toHaveBeenCalled();

  const boxes = body.metadata.placementBounds as Float32Array;
  const replacement = boxes.slice();
  replacement.set(boxes.subarray(0, 6), 18);
  body.metadata.placementBounds = replacement;
  expect(phase()).toBe(4);
  body.metadata.placementBounds = boxes;
  expect(phase()).toBe(2);
  engine.currentRenderPassId++;
  expect(phase()).toBe(4);
  engine.currentRenderPassId = camera.renderPassId;
  scene.onBeforeDrawPhaseObservable.notifyObservers(scene);
  limit(10);
  scene.getTransformMatrix().markAsUpdated();
  expect(submit()).toBe(3);
  scene.onAfterDrawPhaseObservable.notifyObservers(scene);
  limit(1);
  expect(submit()).toBe(1);
  expect([phase(), phase(), phase()]).toEqual([1, 1, 1]);
  limit(18);
  expect(phase()).toBe(4);
});
