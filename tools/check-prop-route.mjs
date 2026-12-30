// Synthetic route segments. One distinct prop per cell, eight approach
// directions, and the same two background slots for both schedulers.
// A hit means the prop enters the near ring after the next 16 units.
// This comparison measures request order only, not bytes or frame time.
import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { PropRegions } from '../client/src/common/propRegions.ts';

const side = 32, columns = 8, radius = 40;
const directions = [[1,0], [1,1], [0,1], [-1,1], [-1,0], [-1,-1], [0,-1], [1,-1]];
const modes = [['straight', 0], ['turn90', 2], ['reverse', 4]];
const results = modes.map(([route]) => ({ route, segments: 0, requests: 0, nearest: 0, directed: 0 }));
let clock = 0;
const timer = mock.method(performance, 'now', () => clock);

// Finish every near request before sampling the first warm batch.
// Expiring the last step gives the distance-only baseline.
function firstBatch(x, z, dx, dz, stale) {
  const regions = new PropRegions(side, columns);
  for (let cell = 0; cell < columns ** 2; cell++) regions.add(cell, cell, 1);
  const finish = cell => regions.finish(cell);
  regions.pump({ x: x - dx, z: z - dz }, radius, false, finish);
  clock += stale ? 500 : 16;
  do regions.pump({ x, z }, radius, false, finish); while (regions.blocking);
  const picks = [];
  regions.pump({ x, z }, radius, true, cell => picks.push(cell));
  assert.equal(picks.length, 2);
  return picks;
}

function hits(picks, point) {
  const regions = new PropRegions(side, columns);
  for (const cell of picks) regions.add(cell, cell, 1);
  let count = 0;
  regions.pump(point, radius, false, () => count++);
  return count;
}

for (let x = 88; x <= 168; x += 5) {
  for (let z = 88; z <= 168; z += 5) {
    for (const [i, [dx, dz]] of directions.entries()) {
      const nearest = firstBatch(x, z, dx, dz, true);
      const directed = firstBatch(x, z, dx, dz, false);
      for (const [j, [, turn]] of modes.entries()) {
        const [vx, vz] = directions[(i + turn) % directions.length];
        const scale = 16 / Math.hypot(vx, vz);
        const point = { x: x + vx * scale, z: z + vz * scale };
        const row = results[j];
        row.segments++;
        row.requests += nearest.length;
        row.nearest += hits(nearest, point);
        row.directed += hits(directed, point);
      }
    }
  }
}
timer.mock.restore();
console.table(results);
