import { expect, it, vi } from 'vitest';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine';
import '@babylonjs/core/Meshes/thinInstanceMesh';
import { CreateBox, Mesh, Quaternion, Scene, Vector3 } from '../libs/babylon/exports';
import { stampsLayer, type StampsHandle } from './stamps';

const load = vi.hoisted(() => vi.fn());
vi.mock('../store', () => ({ Store: { world: {} } }));
vi.mock('../common/modelLoader', () => ({ loadGLTF: load, getMaterial: () => null }));
vi.mock('./model', () => ({ muAngle: () => Quaternion.Identity() }));
vi.mock('./core', () => ({
  WHITE: [1,1,1],
  LiveList: class {
    push() { return { alive: true }; }
    layer(_: string, spawn: unknown) { return { spawn }; }
  },
}));

it('flushes queued stamps once per alpha and appends one new matrix without losing the CPU copy', async () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  const mesh = new Mesh('root', scene);
  CreateBox('stamp', {}, scene).parent = mesh;
  load.mockResolvedValue({ mesh, animationGroups: [] });
  const writes = vi.spyOn(engine, 'updateDynamicVertexBuffer');
  try {
    const h = stampsLayer.spawn(scene, Vector3.Zero(), { model: 'test', mesh: 0, seconds: 1 }) as StampsHandle;
    for (let x = 0; x < 4; x++) h.add(new Vector3(x,0,0), [0,0,0], x % 2 ? 1 : 0.5);
    await new Promise<void>(resolve => setTimeout(resolve, 0));
    expect(scene.meshes).toHaveLength(2);
    expect(writes.mock.calls.map(c => [c[2], c[1].length])).toEqual([[0,32],[0,32]]);
    h.add(new Vector3(4,0,0), [0,0,0], 0.5);
    expect(writes.mock.calls[2][2]).toBe(128);
    expect(writes.mock.calls[2][1]).toHaveLength(16);
    const data = (scene.meshes[0] as Mesh).getVertexBuffer('world0')!.getData() as Float32Array;
    expect(data).toHaveLength(64 * 16);
    expect([data[12],data[28],data[44]]).toEqual([0,2,4]);
  } finally {
    writes.mockRestore();
    scene.dispose();
    engine.dispose();
  }
});
