import { VertexBuffer } from '@babylonjs/core/Buffers/buffer';
import { Constants } from '@babylonjs/core/Engines/constants';
import { BufferUsage } from '@babylonjs/core/Engines/WebGPU/webgpuConstants';
import type { WebGPUEngine } from '@babylonjs/core/Engines/webgpuEngine';
import type { Mesh, Plane } from '../babylon/exports';

type Range = { start: number; end: number };
type Block = { roots: Float32Array; tints: Float32Array; tiles: Range[] };

// One invocation per candidate blade. Keep the instance order and the draw
// count deterministic. Negative height tells the vertex shader to clip before
// any trigonometry, grass interaction, lighting or sampling. No GPU readback.
const code = `
struct View {
  planes: array<vec4f, 6>,
  margin: f32,
  count: u32,
  pitch: u32,
  pad: u32,
  offsets: array<vec2u>
}
@group(0) @binding(0) var<storage, read> view: View;
@group(0) @binding(1) var<storage, read> blades: array<vec4f>;
@group(0) @binding(2) var<storage, read_write> roots: array<vec4f>;
@group(0) @binding(3) var<storage, read_write> tints: array<vec4f>;

@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let i = id.x;
  if (i >= view.count) { return; }
  let src = view.offsets[i / view.pitch] + vec2u(i % view.pitch);
  let root = blades[src.x];
  var tint = blades[src.y];
  for (var j = 0u; j < 6u; j++) {
    let p = view.planes[j];
    let bound = dot(root.xyz, p.xyz) + p.w + max(0., p.y) * tint.w
                + (abs(p.x) + abs(p.z)) * view.margin;
    if (bound < -0.02) {
      tint.w = -1.;
      break;
    }
  }
  roots[i] = root;
  tints[i] = tint;
}`;

const HEADER = 28; // six planes and four scalar fields, in 32-bit words
const LIMIT = 16 << 20; // cap the source and both outputs together at 32 MiB
const capacity = (bytes: number) => 2 ** Math.ceil(Math.log2(bytes));

export type GrassBatch = Awaited<ReturnType<typeof createGrassBatch>>;

export async function createGrassBatch(mesh: Mesh, pitch: number, invalidate: () => void) {
  const engine = mesh.getEngine() as WebGPUEngine;
  const device = engine._device;
  const pipeline = await device.createComputePipelineAsync({
    layout: 'auto',
    compute: { module: device.createShaderModule({ code }), entryPoint: 'main' },
  });
  const stats = { dispatches: 0, blades: 0, blockBytes: 0, viewBytes: 0, failed: false };
  if (!mesh.isDisposed()) Object.assign(globalThis, { __muGrassGpu: stats });
  let source: GPUBuffer | undefined, view: GPUBuffer | undefined;
  let group: GPUBindGroup | undefined;
  let offsets = new WeakMap<Block, number>();
  let used = 0, slots = 0;
  let words = new Uint32Array(0), floats = new Float32Array(0);
  let output: GPUBuffer[] = [];
  let disposed = false;
  function fail(error: unknown) {
    if (disposed || !error || stats.failed) return;
    stats.failed = true;
    console.warn('Grass compute disabled', error);
    invalidate();
  }
  const lost = engine.onContextLostObservable.add(() => fail('device lost'));

  const removed = mesh.onDisposeObservable.add(dispose);
  function dispose() {
    if (disposed) return;
    disposed = true;
    engine.onContextLostObservable.remove(lost);
    mesh.onDisposeObservable.remove(removed);
    source?.destroy();
    view?.destroy();
  }

  function allocate(size: number) {
    group = undefined;
    return device.createBuffer({ size, mappedAtCreation: false, usage: BufferUsage.Storage | BufferUsage.CopyDst });
  }

  // Retain immutable block data while the camera moves. A compact list of
  // source offsets replaces the two full per-blade uploads on tile changes.
  function pack(blocks: Block[], visible: Range[]) {
    let total = 0, extra = 0;
    for (const block of blocks) {
      const bytes = block.roots.byteLength * 2;
      total += bytes;
      if (!offsets.has(block)) extra += bytes;
    }
    if (total > LIMIT) throw new Error('grass compute memory budget');
    if (!source || total > source.size) {
      source?.destroy();
      source = allocate(capacity(total));
      offsets = new WeakMap();
      used = 0;
    } else if (used + extra > source.size) {
      offsets = new WeakMap();
      used = 0;
    }
    if (visible.length > slots) {
      slots = Math.min(capacity(visible.length), Math.floor(LIMIT / (pitch * 32)));
      if (visible.length > slots) throw new Error('grass output memory budget');
      words = new Uint32Array(HEADER + slots * 2);
      floats = new Float32Array(words.buffer);
      view?.destroy();
      view = allocate(words.byteLength);
      // Mesh owns and releases the two vertex buffers when replaced/disposed.
      output = ['iRoot', 'iTint'].map(kind => {
        const data = engine.createStorageBuffer(slots * pitch * 16, Constants.BUFFER_CREATIONFLAG_VERTEX, kind);
        mesh.setVerticesBuffer(new VertexBuffer(engine, data, kind, { instanced: true, stride: 4 }));
        return data.underlyingResource;
      });
    }
    let next = 0;
    for (const block of blocks) {
      let base = offsets.get(block);
      if (base === undefined) {
        base = used / 16;
        offsets.set(block, base);
        for (const data of [block.roots, block.tints]) {
          device.queue.writeBuffer(source, used, data);
          used += data.byteLength;
          stats.blockBytes += data.byteLength;
        }
      }
      for (const tile of block.tiles) {
        if (tile !== visible[next]) continue;
        if (tile.end - tile.start !== pitch * 4) throw new Error('nonuniform grass density');
        const start = base + tile.start / 4;
        words[HEADER + next * 2] = start;
        words[HEADER + next * 2 + 1] = start + block.roots.length / 4;
        next++;
      }
    }
    if (next !== visible.length) throw new Error('grass tile order');
    if (!group) {
      group = device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: [view!, source, ...output].map((buffer, binding) => ({ binding, resource: { buffer } })),
      });
    }
  }

  return {
    run(blocks: Block[], visible: Range[], changed: boolean, planes: Plane[], margin: number) {
      if (stats.failed || disposed || engine._device !== device) return false;
      const update = changed || !group;
      if (update) {
        device.pushErrorScope('out-of-memory');
        device.pushErrorScope('validation');
      }
      try {
        if (update) pack(blocks, visible);
        for (let j = 0; j < 6; j++) {
          planes[j].normal.toArray(floats, j * 4);
          floats[j * 4 + 3] = planes[j].d;
        }
        floats[24] = margin;
        words[25] = visible.length * pitch;
        words[26] = pitch;
        const length = HEADER + (update ? visible.length * 2 : 0);
        device.queue.writeBuffer(view!, 0, words, 0, length);
        const encoder = device.createCommandEncoder();
        const pass = encoder.beginComputePass();
        pass.setPipeline(pipeline);
        pass.setBindGroup(0, group!);
        pass.dispatchWorkgroups(Math.ceil(words[25] / 64));
        pass.end();
        device.queue.submit([encoder.finish()]);
        stats.dispatches++;
        stats.blades += words[25];
        stats.viewBytes += length * 4;
        return true;
      } catch (error) {
        fail(error);
        return false;
      } finally {
        if (update) {
          void device.popErrorScope().then(fail, fail);
          void device.popErrorScope().then(fail, fail);
        }
      }
    },
    dispose,
  };
}
