// Inspect the prepared local cache. Count only terrain JPEGs, grass and
// their index responses, with one cold start across the requested folders.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

const runtime = new URL('../runtime/client/', import.meta.url);
const root = fileURLToPath(new URL('public/', runtime));
const selected = process.argv.slice(2);
const maps = selected.length ? selected : readdirSync(join(root, 'game-assets'))
  .filter(name => /^World[0-9]+$/.test(name)).sort();
assert.ok(maps.length && maps.every(name => /^World[0-9]+$/.test(name)), 'Expected World1 World2 ...');

let requests = 0, after = 0, baseline = 0, originals = 0, restored = 0, cards = 0;
const read = file => readFileSync(join(root, 'game-assets', file));
globalThis.location = { search: '?sharedTerrain=1' };
globalThis.fetch = async url => {
  assert.match(url, /^\.\/munew-terrain\/(?:World[0-9]+\.json|[a-f0-9]{32}\.bin)$/);
  const data = readFileSync(join(root, url));
  requests++;
  after += data.length;
  return new Response(data);
};

// Use the original grass reduction as an independent reference. Capture the
// pixels it gives the GPU instead of constructing a graphics engine.
globalThis.readCard = async file => {
  const bytes = read(file);
  baseline += gzipSync(bytes, { level: 9 }).length;
  cards++;
  return bytes;
};
const mock = code => 'data:text/javascript,' + encodeURIComponent(code);
const modules = {
  '../../version': mock("export const gameVersion={id:'season6',data:{assets:'./game-assets/'}}"),
  '../babylon/exports': mock('export const Texture={},RawTexture={CreateRGBATexture:bytes=>({bytes})}'),
  './prefetchWorld': mock('export const fetchTerrainFile=globalThis.readCard'),
  './sharedTerrain': mock('export async function getGrassRamp() {}'),
  './tga': new URL('src/libs/mu/tga.ts', runtime).href,
};
registerHooks({ resolve(name, context, next) {
  return Object.hasOwn(modules, name) ? { url: modules[name], shortCircuit: true } : next(name, context);
} });
const { sharedTerrainImage, getGrassRamp } = await import('../client/src/libs/mu/sharedTerrain.ts');
const { loadGrassCards } = await import(new URL('src/libs/mu/terrainGrassCards.ts', runtime));

for (const world of maps) {
  const index = JSON.parse(readFileSync(join(root, 'munew-terrain', world + '.json')));
  const paths = new Set(readdirSync(join(root, 'game-assets', world))
    .filter(f => /^(?:TerrainLight|Tile(?:Grass0[12]|Ground0[123]|Water0[12]|Wood01|Rock0[1-7]))\.OZJ$/.test(f))
    .map(f => world + '/' + f));
  for (const key of Object.keys(index.files)) assert.ok(paths.has(world + '/' + key), 'Stale index: ' + key);
  await Promise.all([...paths].map(async path => {
    const raw = read(path);
    originals++;
    baseline += raw.length;
    const bytes = await sharedTerrainImage(path, paths);
    if (Object.hasOwn(index.files, path.split('/')[1])) {
      assert.ok(bytes && raw.equals(bytes), 'OZJ mismatch: ' + path);
      restored++;
    } else {
      assert.equal(bytes, undefined);
      after += raw.length;
      requests++;
    }
  }));
  const before = baseline, oldCards = cards;
  const n = Number(world.slice(5));
  const legacy = await loadGrassCards({}, n);
  const ramp = await getGrassRamp(n);
  if (index.grass) {
    assert.ok(ramp && Buffer.from(ramp).equals(legacy.ramp?.bytes ?? Buffer.alloc(0)), 'Grass mismatch: ' + world);
  } else {
    after += baseline - before;
    requests += cards - oldCards;
  }
}
assert.ok(originals, 'No terrain images found');
console.log({ worlds: maps.length, images: originals, restored, cards,
  originalFiles: originals + cards, requests, originalBytes: baseline, cachedBytes: after,
  savedPercent: Number((100 * (1 - after / baseline)).toFixed(2)) });
