// Inspect the prepared local cache. Count only terrain JPEGs, grass and
// their index responses, with one cold start across the requested folders.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';

const runtime = new URL('../runtime/client/', import.meta.url);
const root = fileURLToPath(new URL('public/', runtime));
const selected = process.argv.slice(2);
const grassOnly = selected[0] === '--grass';
if (grassOnly) selected.shift();
const layers = selected[0] === '--layers';
if (layers) selected.shift();
const usage = layers ? await (await import('./terrain-layers.mjs')).terrainUsage(fileURLToPath(runtime), true) : {};
let omitted = 0, checked = 0;
const maps = selected.length ? selected : readdirSync(join(root, 'game-assets'))
  .filter(name => /^World[0-9]+$/.test(name)).sort();
assert.ok(maps.length && maps.every(name => /^World[0-9]+$/.test(name)), 'Expected World1 World2 ...');

let requests = 0, after = 0, baseline = 0, originals = 0, restored = 0, cards = 0;
const read = file => readFileSync(join(root, 'game-assets', file));
globalThis.location = { search: grassOnly ? '' : '?sharedTerrain=1' };
globalThis.fetch = async url => {
  assert.match(url, /^\.\/munew-terrain\/(?:World[0-9]+\.json|[a-f0-9]{32}\.bin)$/);
  const data = readFileSync(join(root, url));
  requests++;
  after += data.length;
  return new Response(data);
};

// Use the original grass reduction as an independent reference. Capture the
// pixels it gives the GPU instead of constructing a graphics engine.
const supplements = new Set(JSON.parse(execFileSync('python3', ['-B', '-c',
  'import grass,json;print(json.dumps(sorted(grass.SUPPLEMENTS)))'],
  { cwd: new URL('../', import.meta.url), encoding: 'utf8' })));
globalThis.readCard = async file => {
  let bytes;
  try { bytes = read(file); }
  catch (error) {
    if (error.code !== 'ENOENT' || !supplements.has(file)) throw error;
    bytes = readFileSync(join(root, '..', 'Data', file));
  }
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
const { readTerrainInputs } = await import('../client/src/libs/mu/terrainLayers.ts');
const { sharedTerrainImage, getGrassRamp, terrainPlan } = await import(grassOnly
  ? new URL('src/libs/mu/sharedTerrain.ts', runtime)
  : '../client/src/libs/mu/sharedTerrain.ts');
const { loadGrassCards } = await import(new URL('src/libs/mu/terrainGrassCards.ts', runtime));

if (grassOnly) {
  let fallback = 0;
  for (const world of maps) {
    const n = Number(world.slice(5)), before = baseline;
    const original = await loadGrassCards({}, n);
    const ramp = await getGrassRamp(n);
    if (!ramp) {
      fallback++;
      after += baseline - before;
    } else {
      assert.ok(Buffer.from(ramp).equals(original.ramp?.bytes ?? Buffer.alloc(0)), 'Grass mismatch: ' + world);
    }
  }
  const module = readFileSync(new URL('src/libs/mu/localGrass.ts', runtime));
  console.log({ worlds: maps.length, cards, checked: maps.length - fallback, fallback, originalGzip: baseline,
    fallbackGzip: after, moduleSource: module.length, moduleSourceGzip: gzipSync(module, { level: 6 }).length });
  process.exit(0);
}

for (const world of maps) {
  const index = JSON.parse(readFileSync(join(root, 'munew-terrain', world + '.json')));
  const paths = new Set(readdirSync(join(root, 'game-assets', world))
    .filter(f => /^(?:TerrainLight|Tile(?:Grass0[12]|Ground0[123]|Water0[12]|Wood01|Rock0[1-7]))\.OZJ$/.test(f))
    .map(f => world + '/' + f));
  for (const key of Object.keys(index.files)) assert.ok(paths.has(world + '/' + key), 'Stale index: ' + key);
  originals += paths.size;
  for (const path of paths) baseline += read(path).length;
  const accessed = new Set();
  const load = async (path, files) => {
    if (!path.endsWith('.OZJ')) return new Uint8Array();
    assert.ok(paths.has(path) && !accessed.has(path), 'Missing or repeated URL: ' + path);
    accessed.add(path);
    const raw = read(path);
    const bytes = await sharedTerrainImage(path, files);
    if (Object.hasOwn(index.files, path.split('/')[1])) {
      assert.ok(bytes && raw.equals(bytes), 'OZJ mismatch: ' + path);
      restored++;
      return bytes;
    }
    assert.equal(bytes, undefined);
    after += raw.length;
    requests++;
    return raw;
  };
  if (layers) {
    assert.ok(usage[world], 'Could not verify ' + world);
    const { slots, layer1, layer2, spawn } = usage[world];
    const names = ['att', 'height', 'map', 'TerrainLight.OZJ', 'obj', ...slots].map(f => world + '/' + f);
    const result = await readTerrainInputs(names, load, async () => ({ layer1, layer2 }), terrainPlan(names, spawn));
    assert.equal(result.tileBytes.length, slots.length);
    const present = new Set([...new Set(layer1), ...new Set(layer2)]);
    for (const i of present) if (i < slots.length) {
      assert.ok(read(names[5 + i]).equals(result.tileBytes[i]), 'Wrong tile: ' + names[5 + i]);
      checked++;
    }
    omitted += paths.size - accessed.size;
  } else {
    await Promise.all([...paths].map(path => load(path, paths)));
  }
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
console.log({ ...(layers ? { omitted, checked } : {}), worlds: maps.length, images: originals, restored, cards,
  originalFiles: originals + cards, requests, originalBytes: baseline, cachedBytes: after,
  savedPercent: Number((100 * (1 - after / baseline)).toFixed(2)) });
