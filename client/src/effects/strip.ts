import type { Mesh } from '../libs/babylon/exports';

/** Keep full CPU arrays for context restoration. Send only the active prefix to the GPU. */
export function uploadPrefix(mesh: Mesh, kind: string, data: Float32Array, floats: number): void {
  const buffer = mesh.getVertexBuffer(kind)?.getBuffer();
  if (buffer) mesh.getEngine().updateDynamicVertexBuffer(buffer, data, 0, floats * Float32Array.BYTES_PER_ELEMENT);
}
