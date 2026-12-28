import type { AbstractMesh, Scene, Skeleton, TransformNode } from '../libs/babylon/exports';
import type { WebGPUEngine } from '@babylonjs/core/Engines/webgpuEngine';
import { BufferUsage, TextureUsage } from '@babylonjs/core/Engines/WebGPU/webgpuConstants';

// Only used by animated scenery. One dispatch over all visible types, one
// palette per type shared by its thin instances, including their shadow pass.
// Babylon retains clip playback, texture bindings, and vertex skinning.
const CAPACITY = 1024;
const STRIDE = 12;
const shader = /* wgsl */ `
struct Pose { t: vec4f, q: vec4f, s: vec4f }
@group(0) @binding(0) var<storage, read> poses: array<Pose>;
@group(0) @binding(1) var<storage, read_write> palette: array<mat4x4f>;

fn local(p: Pose) -> mat4x4f {
  let a = p.q.xyz * 2.;
  let x = p.q.x * a;
  let y = p.q.y * a;
  let z = p.q.z * a;
  let w = p.q.w * a;
  return mat4x4f(
    vec4f(1.-y.y-z.z, x.y+w.z, x.z-w.y, 0.) * p.s.x,
    vec4f(x.y-w.z, 1.-x.x-z.z, y.z+w.x, 0.) * p.s.y,
    vec4f(x.z+w.y, y.z-w.x, 1.-x.x-y.y, 0.) * p.s.z,
    vec4f(p.t.xyz, 1.)
  );
}

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= u32(poses[0].s.w)) { return; }
  var m = local(poses[i]);
  var parent = i32(poses[i].t.w);
  while (parent >= 0) {
    let p = poses[u32(parent)];
    m = local(p) * m;
    parent = i32(p.t.w);
  }
  palette[i] = m;
}`;

type Joint = { node: TransformNode; parent: number };

// The converter uses identity inverse binds. Other rigs, unlinked bones,
// additional skin matrices and observers all need Babylon's full CPU pass.
export function linkedJoints(rig: Skeleton): Joint[] | null {
  if (rig.needInitialSkinMatrix || !rig.bones.length || rig.bones.length > 128) return null;
  const joints: Joint[] = [];
  const seen = new Set<Skeleton['bones'][number]>();
  for (const bone of rig.bones) {
    const node = bone.getTransformNode();
    const index = bone.getIndex();
    const parent = bone.getParent();
    if (!node || !Number.isInteger(index) || !bone.getAbsoluteInverseBindMatrix().isIdentity() ||
        index < 0 || index >= rig.bones.length || joints[index] ||
        (parent && !seen.has(parent))) return null;
    joints[index] = { node, parent: parent ? parent.getIndex() : -1 };
    seen.add(bone);
  }
  return joints;
}

export function packJoints(joints: Joint[], data: Float32Array, start: number): boolean {
  let i = start * STRIDE;
  for (const { node, parent } of joints) {
    const q = node.rotationQuaternion;
    if (!q && node.rotation.lengthSquared() !== 0) return false;
    node.position.toArray(data, i);
    data[i + 3] = parent < 0 ? -1 : parent + start;
    data[i + 4] = q?.x ?? 0;
    data[i + 5] = q?.y ?? 0;
    data[i + 6] = q?.z ?? 0;
    data[i + 7] = q?.w ?? 1;
    node.scaling.toArray(data, i + 8);
    i += STRIDE;
  }
  return true;
}

type Owner = { clipPaused: boolean };

function paletteTexture(mesh: AbstractMesh, rig: Skeleton): GPUTexture | null {
  return rig.getTransformMatrixTexture(mesh)?.getInternalTexture()?._hardwareTexture?.underlyingResource;
}

function register(mesh: AbstractMesh, owner: Owner) {
  const rig = mesh.skeleton;
  if (!rig?.isUsingTextureForMatrices) return;
  const joints = linkedJoints(rig);
  const texture = paletteTexture(mesh, rig);
  if (!joints || !texture) return;
  const prepare = rig.prepare;
  const read = rig.getTransformMatrices;
  const entry = {
    rig, owner, joints, mesh, frame: -1, offset: 0,
    texture,
    release() {
      if (rig.prepare === update) rig.prepare = prepare;
      if (rig.getTransformMatrices === matrices) rig.getTransformMatrices = read;
    },
  };
  // Sampling for bounds, a CPU consumer, or a frame we didn't submit must
  // always be able to request up-to-date matrices without GPU readback.
  function update(force = false) {
    if (!force && entry.frame === entry.rig.getScene().getFrameId()) return;
    entry.frame = -1;
    prepare.call(entry.rig, force);
  }
  function matrices(target: AbstractMesh) {
    if (entry.frame >= 0) update(true);
    return read.call(entry.rig, target);
  }
  rig.prepare = update;
  rig.getTransformMatrices = matrices;
  return entry;
}

export async function createGpuPoses(scene: Scene) {
  const engine = scene.getEngine() as WebGPUEngine;
  const device = engine._device;
  const pipeline = await device.createComputePipelineAsync({
    layout: 'auto', compute: { module: device.createShaderModule({ code: shader }), entryPoint: 'main' },
  });
  const data = new Float32Array(CAPACITY * STRIDE);
  const buffer = (size: number, usage: number) =>
    device.createBuffer({ mappedAtCreation: false, size, usage: BufferUsage.Storage | usage });
  const buffers: GPUBuffer[] = [];
  let bind: GPUBindGroup;
  try {
    buffers.push(buffer(data.byteLength, BufferUsage.CopyDst));
    buffers.push(buffer(CAPACITY * 64, BufferUsage.CopySrc));
    bind = device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: buffers.map((buffer, binding) => ({ binding, resource: { buffer } })),
    });
  } catch (error) {
    for (const buf of buffers) buf.destroy();
    throw error;
  }
  const [input, output] = buffers;
  type Entry = NonNullable<ReturnType<typeof register>>;
  const entries = new Map<Owner, Entry>();
  const active: Entry[] = [];
  const stats = { registered: 0, rigs: 0, bones: 0, dispatches: 0, failed: false };
  const canvas = engine.getRenderingCanvas();
  if (canvas) Object.assign(canvas, { gpuBones: stats });

  let disposed = false;
  function fail(error: unknown) {
    if (disposed) return;
    stats.failed = true;
    console.warn('GPU bone batch disabled', error);
    dispose();
  }
  const observer = scene.onBeforeRenderObservable.add(() => {
    if (disposed) return;
    let n = 0;
    active.length = 0;
    try {
      for (const entry of entries.values()) {
        const { rig, joints, mesh, owner } = entry;
        if (owner.clipPaused || n + joints.length > CAPACITY ||
            !rig.isUsingTextureForMatrices || rig.onBeforeComputeObservable.hasObservers()) continue;
        const tex = paletteTexture(mesh, rig);
        if (!tex || tex.format !== 'rgba32float' || !(tex.usage & TextureUsage.CopyDst) ||
            tex.width !== 4 * (joints.length + 1) || !packJoints(joints, data, n)) continue;
        entry.offset = n * 64;
        entry.texture = tex;
        active.push(entry);
        n += joints.length;
      }
      stats.rigs = active.length;
      stats.bones = n;
      if (n === 0) return;
      data[11] = n;
      device.pushErrorScope('validation');
      try {
        device.queue.writeBuffer(input, 0, data, 0, n * STRIDE);
        const encoder = device.createCommandEncoder();
        const pass = encoder.beginComputePass();
        pass.setPipeline(pipeline);
        pass.setBindGroup(0, bind);
        pass.dispatchWorkgroups(Math.ceil(n / 64));
        pass.end();
        for (const entry of active) {
          // Preserve Babylon's trailing identity matrix.
          const bytesPerRow = Math.ceil(entry.joints.length / 4) * 256;
          encoder.copyBufferToTexture(
            { buffer: output, offset: entry.offset, bytesPerRow },
            { texture: entry.texture }, [entry.joints.length * 4, 1, 1]
          );
        }
        device.queue.submit([encoder.finish()]);
        for (const entry of active) entry.frame = scene.getFrameId();
        stats.dispatches++;
      } finally {
        void device.popErrorScope().then(error => { if (error) fail(error); }, fail);
      }
    } catch (error) { fail(error); }
  });
  const lost = engine.onContextLostObservable.add(() => fail('device lost'));
  function dispose() {
    if (disposed) return;
    disposed = true;
    observer.remove();
    lost.remove();
    for (const entry of entries.values()) entry.release();
    entries.clear();
    active.length = 0;
    input.destroy();
    output.destroy();
    stats.registered = 0;
  }
  return {
    add(mesh: AbstractMesh, owner: Owner) {
      if (disposed || entries.has(owner)) return;
      const entry = register(mesh, owner);
      if (entry) entries.set(owner, entry);
      stats.registered = entries.size;
    },
    remove(owner: Owner) {
      entries.get(owner)?.release();
      entries.delete(owner);
      stats.registered = entries.size;
    },
    dispose,
  };
}
