import { Matrix, type Viewport } from '../libs/babylon/exports';

/** Babylon ProjectToRef with identity world, shared across world-space anchors.
 * Keep the same Float32 matrix product and viewport origin on both backends. */
export function screenProjectionToRef(
  viewProjection: Matrix, viewport: Viewport, halfZ: boolean, out: Matrix
): void {
  const w = viewport.width / 2, h = viewport.height / 2;
  Matrix.FromValuesToRef(
    w, 0, 0, 0,
    0, -h, 0, 0,
    0, 0, halfZ ? 1 : 0.5, 0,
    viewport.x + w, viewport.y + h, halfZ ? 0 : 0.5, 1, out
  );
  viewProjection.multiplyToRef(out, out);
}
