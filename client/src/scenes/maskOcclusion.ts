import { Constants, type AbstractMesh } from '../libs/babylon/exports';
import type { ScreenRect } from './highlightMask';

/** An unlit effect card contributes black to the hover pass. Blending
 * that black leaves the existing glow intact, unless depth is involved. */
export function lightOnly(mesh: AbstractMesh): boolean {
  const material = mesh.material;
  if (!material?.disableDepthWrite || material.forceDepthWrite || material.needDepthPrePass) return false;
  switch (material.alphaMode) {
    case Constants.ALPHA_ADD:
    case Constants.ALPHA_ONEONE:
    case Constants.ALPHA_SCREENMODE:
    case Constants.ALPHA_SUBTRACT:
      return material.needAlphaBlendingForMesh(mesh);
    default:
      return false;
  }
}

/** Disjoint NDC rectangles, allowing the same slack as the narrowed
 * frustum. Keep empty, degenerate or indeterminate pose projections. */
export function separated(part: ScreenRect, glow: ScreenRect, slack: number): boolean {
  if (!(part.minX < part.maxX && part.minY < part.maxY) ||
      !Number.isFinite(part.minX) || !Number.isFinite(part.maxX) ||
      !Number.isFinite(part.minY) || !Number.isFinite(part.maxY)) return false;
  return part.maxX + slack < glow.minX || part.minX - slack > glow.maxX ||
    part.maxY + slack < glow.minY || part.minY - slack > glow.maxY;
}
