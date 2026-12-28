import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine';
import { Mesh, Plane, Scene } from '../babylon/exports';
import { createGrassBatch } from './grassCompute';

let engine: NullEngine;
let mesh: Mesh;
const planes = Array.from({ length: 6 }, () => new Plane(1, 0, 0, 0));
const first = { start: 0, end: 32 }, last = { start: 32, end: 64 };
const block = { tiles: [first, last], roots: new Float32Array(64), tints: new Float32Array(64) };
const pass = { setPipeline() {}, setBindGroup() {}, dispatchWorkgroups: vi.fn(), end() {} };
const destroy = vi.fn(), invalidate = vi.fn(), upload = vi.fn();

beforeEach(() => {
  engine = new NullEngine();
  mesh = new Mesh('grass', new Scene(engine));
  Object.assign(engine, {
    createStorageBuffer: () => engine.createVertexBuffer([]),
    _device: {
      createShaderModule() {},
      createComputePipelineAsync: async () => ({ getBindGroupLayout() {} }),
      createBindGroup: () => ({}),
      createBuffer: ({ size }: { size: number }) => ({ size, destroy }),
      createCommandEncoder: () => ({ beginComputePass: () => pass, finish() {} }),
      queue: { writeBuffer: upload, submit() {} },
      pushErrorScope() {},
      popErrorScope: async () => undefined,
    },
  });
});
afterEach(() => {
  engine.dispose();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

it('sends only the view for camera motion and only offsets for tile changes', async () => {
  const batch = await createGrassBatch(mesh, 8, invalidate);
  expect(batch.run([block], [last], true, planes, 0.45)).toBe(true);
  expect(upload).toHaveBeenCalledTimes(3);
  const view = upload.mock.calls[2][2] as Uint32Array;
  expect([...view.slice(25)]).toEqual([8, 8, 0, 8, 24]);
  expect(batch.run([block], [last], false, planes, 1)).toBe(true);
  expect(upload.mock.calls[3][4]).toBe(28);
  expect(batch.run([block], [first], true, planes, 1)).toBe(true);
  expect(upload).toHaveBeenCalledTimes(5);
  expect([...view.slice(28)]).toEqual([0, 16]);
  expect(pass.dispatchWorkgroups).toHaveBeenCalledTimes(3);
  mesh.dispose();
  batch.dispose();
  expect(destroy).toHaveBeenCalledTimes(2);
});

it('falls back without dispatching on invalid tile order or lost device', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const batch = await createGrassBatch(mesh, 8, invalidate);
  expect(batch.run([block], [last, first], true, planes, 1)).toBe(false);
  expect(invalidate).toHaveBeenCalledTimes(1);
  batch.dispose();
  const next = await createGrassBatch(mesh, 8, invalidate);
  engine.onContextLostObservable.notifyObservers(engine);
  expect(next.run([block], [first], true, planes, 1)).toBe(false);
  expect(invalidate).toHaveBeenCalledTimes(2);
  expect(pass.dispatchWorkgroups).not.toHaveBeenCalled();
  next.dispose();
});
