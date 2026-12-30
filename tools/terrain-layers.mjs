// Optional build pass. Read the same slot lists and mapping arrays as the
// client, including event aliases and repeated names (e.g. Noria).
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export async function terrainUsage(client, includeArrays = false) {
  const src = pathToFileURL(join(resolve(client), 'src') + '/');
  const hooks = registerHooks({ resolve(name, context, next) {
    if (context.parentURL?.startsWith(src.href)) {
      // This map's reset hook imports Babylon audio. No reset runs here.
      if (name === './gateway' && context.parentURL === new URL('maps/kanturu2/index.ts', src).href)
        return { url: 'data:text/javascript,export function endGatewayTurn(){}', shortCircuit: true };
      if (name.startsWith('.') && !name.endsWith('.ts')) {
        for (const suffix of ['.ts', '/index.ts']) {
          const url = new URL(name + suffix, context.parentURL);
          if (existsSync(url)) return next(url.href, context);
        }
      }
    }
    return next(name, context);
  } });
  try {
    const { maps } = await import(new URL('maps/index.ts', src));
    const { MAP_LAYERS } = await import(new URL('maps/layers.ts', src));
    const { parseTerrainMapping } = await import(new URL('common/terrain/parseTerrainMapping.ts', src));
    const result = {};
    for (const { worlds } of MAP_LAYERS) for (const id of worlds) {
      const n = maps.assetWorldNum(id), world = 'World' + n;
      const slots = maps.tiles(id).map(tile => tile + '.OZJ');
      if (Object.hasOwn(result, world)) {
        if (result[world]?.slots.join() !== slots.join()) result[world] = null;
        continue;
      }
      const dir = join(client, 'public/game-assets', world);
      if (!lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) continue;
      const file = join(dir, 'EncTerrain' + n + '.map');
      const stat = lstatSync(file, { throwIfNoEntry: false });
      if (!stat?.isFile() || stat.size > 1024 * 1024 || slots.length > 16) continue;
      try {
        const { layer1, layer2 } = await parseTerrainMapping(new Uint8Array(readFileSync(file)));
        if (layer1.length !== 65536 || layer2.length !== 65536) continue;
        // Both layers, even when hidden by alpha. Includes the outer border
        // and ground that runtime attribute changes could expose.
        const cells = Array(16).fill(0);
        for (let i = 0; i < 65536; i++) {
          const cell = (i >> 14) * 4 + ((i & 255) >> 6);
          if (layer1[i] < slots.length) cells[cell] |= 1 << layer1[i];
          if (layer2[i] < slots.length) cells[cell] |= 1 << layer2[i];
        }
        result[world] = { slots, cells };
        if (includeArrays) Object.assign(result[world], { layer1, layer2, spawn: maps.spawn(id) });
      } catch { /* An unsupported map keeps all of its original tiles. */ }
    }
    return result;
  } finally {
    hooks.deregister();
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url)
  console.log(JSON.stringify(await terrainUsage(process.argv[2] || 'runtime/client')));
