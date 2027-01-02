import { TERRAIN_SIZE } from '../common/terrain/consts';

// S6 duplicates the four corners of each tile for the layer indices. Adjacent
// tiles can therefore give the same point two different shading normals. Keep
// the UV seams and collision geometry, smoothing just the lighting at a join.
export function terrainNormals(positions: Float32Array, normals: Float32Array) {
  const stride = TERRAIN_SIZE + 1;
  const grid = new Float32Array(stride * stride * 4);
  for (let j = 3; j < grid.length; j += 4) grid[j] = Infinity;
  const result = normals.slice();
  const slot = (i: number) => {
    const x = positions[i],
      z = -positions[i + 2];
    return Number.isInteger(x) &&
      x >= 0 &&
      x < stride &&
      Number.isInteger(z) &&
      z >= 0 &&
      z < stride
      ? (z * stride + x) * 4
      : -1;
  };
  for (let i = 0; i < positions.length; i += 3) {
    const j = slot(i);
    if (j < 0) continue;
    const y = positions[i + 1];
    if (grid[j + 3] !== Infinity && grid[j + 3] !== y) {
      // A stacked surface at a shared (x,z) is not a heightfield.
      grid[j + 3] = NaN;
      continue;
    }
    grid[j + 3] = y;
    for (let k = 0; k < 3; k++) grid[j + k] += normals[i + k];
  }
  for (let i = 0; i < positions.length; i += 3) {
    const j = slot(i);
    if (j < 0 || !Number.isFinite(grid[j + 3])) continue;
    const length = Math.hypot(grid[j], grid[j + 1], grid[j + 2]);
    if (length > 1e-6) for (let k = 0; k < 3; k++) result[i + k] = grid[j + k] / length;
  }
  return result;
}
