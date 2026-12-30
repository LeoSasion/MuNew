// Offline comparison of the scene-hold candidates at the pinned spawn points.
// Every valid placement participates, before per-world effects, doors, rooms,
// factory exclusions or shared GLB URLs. These counts are not transfer sizes
// or frame timings. No runtime settings or draw batches are changed.
import { lstatSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { PropRegions } from '../client/src/common/propRegions.ts';

// Map-layer spawn coordinates, in tiles, keyed by S6 asset directory number.
const starts = [
  [1, 135, 131], [2, 232, 126], [3, 219, 24], [4, 174, 123],
  [8, 20, 20], [9, 200, 58], [11, 14, 12],
];

export function compareStarts(records, hero, nearby) {
  const candidates = new Set();
  let placements = 0;
  const grids = [32, 8].map(side => {
    const columns = 256 / side;
    return { side, columns, regions: new PropRegions(side, columns) };
  });
  for (const { id, pos, scale } of records) {
    // Match createObjects. MU X/Y are horizontal, Z is elevation. Reject
    // invalid map blocks, including non-finite coordinates in Devias.
    const x = pos.x / 100, z = pos.y / 100;
    if (!(x >= 0 && x < 256 && z >= 0 && z < 256)) continue;
    candidates.add(id);
    placements++;
    for (const { side, columns, regions } of grids) {
      const cell = Math.floor(x / side) + Math.floor(z / side) * columns;
      regions.add(id, cell, scale);
    }
  }
  const [before, after] = grids.map(({ regions }) => {
    const selected = new Set();
    // Keep the real scheduler's extra safety margin. Complete each request
    // immediately so its concurrency limit cannot hide later blocking jobs.
    regions.pump(hero, nearby, false, id => {
      selected.add(id);
      regions.finish(id);
    });
    if (regions.blocking) throw Error('Incomplete scene-hold measurement');
    return selected;
  });
  for (const id of after) if (!before.has(id)) throw Error('Grid comparison is not nested');
  return { placements, types: candidates.size, grid32: before.size, grid8: after.size };
}

export async function auditStarts(client, step) {
  const src = pathToFileURL(join(resolve(client), 'src/common') + '/');
  // Use the prepared client's own object loader and visibility presets.
  const hooks = registerHooks({ resolve(name, context, next) {
    if (context.parentURL?.startsWith(src.href) && name.startsWith('.') && !name.endsWith('.ts'))
      return next(name + '.ts', context);
    return next(name, context);
  } });
  try {
    const { parseTerrainObjects } = await import(new URL('terrain/parseTerrainObjects.ts', src));
    const { renderDistanceRanges, RENDER_DISTANCE_MAX } = await import(new URL('renderDistance.ts', src));
    if (!Number.isInteger(step) || step < 0 || step > RENDER_DISTANCE_MAX)
      throw Error('Invalid render distance step');
    const { nearby } = renderDistanceRanges(step);
    const rows = starts.map(([world, x, z]) => {
      const file = join(client, 'public/game-assets/World' + world, 'EncTerrain' + world + '.obj');
      const info = lstatSync(file);
      if (!info.isFile() || info.size > 1024 * 1024) throw Error('Invalid terrain file: ' + file);
      const records = parseTerrainObjects(new Uint8Array(readFileSync(file)));
      return { world, x, z, nearby, ...compareStarts(records, { x, z }, nearby) };
    });
    const total = key => rows.reduce((sum, row) => sum + row[key], 0);
    const before = total('grid32'), after = total('grid8');
    return { rows, placements: total('placements'), before, after,
      savedPercent: before ? +((1 - after / before) * 100).toFixed(2) : null };
  } finally {
    hooks.deregister();
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const { values } = parseArgs({ options: {
    client: { type: 'string', default: 'runtime/client' }, step: { type: 'string', default: '0' },
  } });
  const { rows, ...totals } = await auditStarts(values.client, Number(values.step));
  console.table(rows);
  console.log('Potential blocking types before game-specific filtering', totals);
}
