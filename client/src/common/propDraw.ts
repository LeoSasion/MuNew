import { Buffer, Mesh, type Scene, type SubMesh } from '../libs/babylon/exports';
import { FrustumSnapshot } from './frustumSnapshot';
import { boxInView } from './shadowBounds';

// Babylon 7 rebuilds each geometry separately. Recreate shared storage
// only once in the synchronous sweep and keep every live view's reference.
const restored = new Set<Buffer>();
const endRestore = () => restored.clear();

function restoreShared(this: Buffer): void {
  if (restored.has(this)) return;
  const refs = this.getBuffer()?.references ?? 1;
  Buffer.prototype._rebuild.call(this);
  const gpu = this.getBuffer();
  if (gpu) gpu.references = refs;
  if (!restored.size) queueMicrotask(endRestore);
  restored.add(this);
}

export function sharedStorage(buffer: Buffer): Buffer {
  if (buffer._rebuild === Buffer.prototype._rebuild) buffer._rebuild = restoreShared;
  return buffer;
}

// Only batches reuse the same immutable placement array. A compacted
// silhouette has its own key. Each mesh still owns its four attribute views.
const worlds = new WeakMap<Float32Array, { engine: ReturnType<Mesh['getEngine']>; buffer: Buffer }>();

// Babylon restores the camera planes after rendering the other targets.
// Compare them once here. A new transform or a draw outside this phase
// must not reuse a camera's result.
const views = new WeakMap<Scene, { revision: number; transform: number }>();
function drawView(scene: Scene) {
  const existing = views.get(scene);
  if (existing) return existing;
  const snapshot = new FrustumSnapshot();
  const view = { revision: 0, transform: -1 };
  scene.onBeforeDrawPhaseObservable.add(() => {
    const planes = scene.frustumPlanes;
    view.revision = planes && snapshot.unchanged(planes) ? snapshot.revision : 0;
    view.transform = scene.getTransformMatrix().updateFlag;
  });
  scene.onAfterDrawPhaseObservable.add(() => { view.revision = 0; });
  views.set(scene, view);
  return view;
}

// Keep the instance buffers and ordering unchanged. Only the camera draw can
// omit the off-screen suffix. Cascades and render targets use their own views.
export class PropMesh extends Mesh {
  override _thinInstanceCreateMatrixBuffer(kind: string, data: Float32Array | null, fixed = true): Buffer {
    if (!data || !fixed || kind !== 'world') return super._thinInstanceCreateMatrixBuffer(kind, data, fixed);
    const engine = this.getEngine(), entry = worlds.get(data);
    const shared = entry?.engine === engine && !entry.buffer.isDisposed ? entry.buffer : undefined;
    const buffer = shared ?? sharedStorage(new Buffer(engine, data, false, 16, false, true));
    if (!shared) worlds.set(data, { engine, buffer });
    // Geometry counts all four columns, but these views don't own the
    // buffer. Only the thin instance storage releases it, once per mesh.
    const gpu = buffer.getBuffer()!;
    const owners = shared ? gpu.references : 0;
    for (let i = 0; i < 4; i++) this.setVerticesBuffer(buffer.createVertexBuffer(kind + i, i * 4, 4));
    gpu.references = owners + 1;
    return buffer;
  }

  private readonly view = drawView(this.getScene());
  private lastBounds?: Float32Array;
  private lastRevision = 0;
  private lastCount = 0;
  private prefix = 0;

  override _draw(sub: SubMesh, fillMode: number, count?: number): Mesh {
    const boxes: Float32Array | undefined = this.metadata?.placementBounds;
    if (boxes && count && count > 1 && count === this.thinInstanceCount && !this.skeleton && !this.forcedInstanceCount &&
        this.isWorldMatrixFrozen && !this.alwaysSelectAsActiveMesh && !this.actionManager) {
      const scene = this.getScene(), camera = scene.activeCamera, planes = scene.frustumPlanes;
      if (planes && camera && !camera.cameraRigMode && !camera.isRigCamera && !scene.skipFrustumClipping &&
          this.getEngine().currentRenderPassId === camera.renderPassId) {
        const view = this.view;
        const stable = view.revision && view.transform === scene.getTransformMatrix().updateFlag;
        if (stable && this.lastRevision === view.revision && this.lastBounds === boxes && this.lastCount === count) {
          return super._draw(sub, fillMode, this.prefix);
        }
        // Merged submeshes store one run of boxes per part, in instance order.
        const original = count, stride = count * 6;
        outer: while (count > 1) {
          for (let i = (count - 1) * 6; i < boxes.length; i += stride) {
            if (boxInView(planes, boxes[i], boxes[i + 1], boxes[i + 2],
                boxes[i + 3], boxes[i + 4], boxes[i + 5])) break outer;
          }
          count--;
        }
        if (stable) {
          this.lastRevision = view.revision;
          this.lastBounds = boxes;
          this.lastCount = original;
          this.prefix = count;
        }
      }
    }
    return super._draw(sub, fillMode, count);
  }
}
