import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';

const hex = data => createHash('sha256').update(data).digest('hex');
const key = 'a'.repeat(32);
const tile = Buffer.alloc(22000, 7);
tile.fill(9, 16384);
const light = Buffer.alloc(90, 8);
const raw = Buffer.concat([tile.slice(0, 16384), light, tile.slice(16384)]);
const ramp = Buffer.alloc(768, 21);
const path = 'World1/TileGrass01.OZJ', other = 'World1/TerrainLight.OZJ';
const files = new Set([path, other]);
const version = { id: 'season6', data: { assets: './game-assets/' } };
globalThis.terrainVersion = version;
registerHooks({ resolve(name, context, next) {
  return name === '../../version'
    ? { url: 'data:text/javascript,export const gameVersion=globalThis.terrainVersion', shortCircuit: true }
    : next(name, context);
} });

test('local grass columns round-trip across preparation and runtime, with a safe fallback', async t => {
  const root = mkdtempSync(resolve('grass-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const n of [1, 2, 3]) mkdirSync(join(root, 'World' + n));
  const raw = Buffer.alloc(22 + 8);
  raw[6] = 2;
  raw.writeUInt16LE(1, 16);
  raw.writeUInt16LE(2, 18);
  raw.set([32, 32, 3, 2, 1, 255, 7, 6, 5, 255], 20);
  writeFileSync(join(root, 'World1/TileGrass02.OZT'), raw);
  writeFileSync(join(root, 'World3/TileGrass01.OZT'), raw.subarray(0, 24));
  execFileSync('python3', ['-B', '-c', `
from pathlib import Path
from grass import bake_grass
import sys
root = Path(sys.argv[1])
bake_grass(root, Path('client/src/libs/mu/localGrass.ts'), root / 'generated.ts')
`, root], { cwd: new URL('../', import.meta.url) });
  const hooks = registerHooks({ resolve(name, context, next) {
    return name === './localGrass.ts'
      ? { url: pathToFileURL(join(root, 'generated.ts')).href, shortCircuit: true }
      : next(name, context);
  } });
  t.after(() => hooks.deregister());
  const { getGrassRamp, calls } = await setup(t, '');
  const expected = Buffer.alloc(768);
  for (let i = 0; i < 64; i++) expected.set(i < 32 ? [5, 6, 7, 255] : [1, 2, 3, 255], 12 * i + 4);
  assert.ok(expected.equals(await getGrassRamp(1)));
  assert.equal((await getGrassRamp(2)).length, 0);
  for (const world of [3, 4, -1]) assert.equal(await getGrassRamp(world), undefined);
  version.id = 'v097d';
  assert.equal(await getGrassRamp(1), undefined);
  version.id = 'season6';
  version.data.assets = 'https://example.org/';
  assert.equal(await getGrassRamp(1), undefined);
  assert.deepEqual(calls, []);
});

test('originalGrass bypasses baked and shared columns without loading catalogs', async t => {
  const { getGrassRamp, calls } = await setup(t, '?sharedTerrain=1&originalGrass=1');
  assert.equal(await getGrassRamp(1), undefined);
  assert.deepEqual(calls, []);
});

async function setup(t, search = '?sharedTerrain=1') {
  const index = {
    files: {
      'TileGrass01.OZJ': [key, raw.length, hex(tile), tile.length, 0, 16474, 2],
      'TerrainLight.OZJ': [key, raw.length, hex(light), light.length, 16384, raw.length, 2],
    },
    grass: [ramp.toString('base64'), hex(ramp)],
  };
  const calls = [];
  const responses = [];
  globalThis.location = { search };
  t.after(() => {
    delete globalThis.location;
    version.id = 'season6';
    version.data.assets = './game-assets/';
  });
  t.mock.method(globalThis, 'fetch', async url => {
    calls.push(url);
    if (responses.length) return responses.shift()();
    if (url === './munew-terrain/' + key + '.bin') return new Response(gzipSync(raw));
    if (/^\.\/munew-terrain\/World[12]\.json$/.test(url)) return new Response(JSON.stringify(index));
    throw Error('unexpected path');
  });
  const mod = await import('../client/src/libs/mu/sharedTerrain.ts?' + encodeURIComponent(t.name));
  return { ...mod, calls, index, responses };
}

test('shares concurrent packs, preserves bytes across maps and returns private copies', async t => {
  const { sharedTerrainImage: load, getGrassRamp, calls } = await setup(t);
  const [a, b, grass] = await Promise.all([load(path, files), load(other, files), getGrassRamp(1)]);
  assert.ok(tile.equals(a) && light.equals(b) && ramp.equals(grass));
  a.fill(0);
  structuredClone(b.buffer, { transfer: [b.buffer] });
  const next = [...files].map(name => name.replace('World1', 'World2'));
  const again = await Promise.all(next.map(p => load(p, new Set(next))));
  assert.ok(tile.equals(again[0]) && light.equals(again[1]));
  assert.equal(calls.length, 3);
  assert.equal(calls.filter(url => url.endsWith('.bin')).length, 1);
});

test('an isolated tile loads alone even with a second owner in the same map', async t => {
  const root = mkdtempSync(resolve('tile-test-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const assets = join(root, 'public/game-assets');
  mkdirSync(join(assets, 'World1'), { recursive: true });
  const source = Buffer.concat([Buffer.alloc(24), Buffer.from([255, 216]), tile]);
  for (const name of files) writeFileSync(join(assets, name), source);
  execFileSync('python3', ['-B', '-c', 'import sys, terrain; terrain.pack_terrain(sys.argv[1], isolated=True)', root],
    { cwd: new URL('../', import.meta.url) });
  const cache = join(root, 'public/munew-terrain');
  const catalog = JSON.parse(readFileSync(join(cache, 'World1.json'), 'utf8'));
  const name = catalog.files['TileGrass01.OZJ'][0] + '.bin';
  const { sharedTerrainImage: load, calls, responses } = await setup(t);
  responses.push(() => Response.json(catalog), () => new Response(readFileSync(join(cache, name))));
  const first = await load(path, new Set([path]));
  assert.ok(source.equals(first));
  first.fill(0);
  assert.ok(source.equals(await load(other, new Set([other]))));
  assert.deepEqual(calls, ['./munew-terrain/World1.json', './munew-terrain/' + name]);
});

for (const search of ['', '?sharedTerrain=1&nogz']) {
  test('no optional traffic for ' + (search || 'default'), async t => {
    const { sharedTerrainImage: load, getGrassRamp, calls } = await setup(t, search);
    assert.equal(load(path, files), undefined);
    assert.equal(await getGrassRamp(1), undefined);
    assert.deepEqual(calls, []);
  });
}

test('does not intercept alternate versions, CDNs or non-JPEG inputs', async t => {
  const { sharedTerrainImage: load, getGrassRamp, calls } = await setup(t);
  for (const p of ['World1/TerrainHeight.OZB', '../' + path, 'World1/TileGrass01.OZT', path + '?v=1'])
    assert.equal(load(p, files), undefined);
  version.id = 'v097d';
  assert.equal(load(path, files), undefined);
  version.id = 'season6';
  version.data.assets = 'https://example.org/';
  assert.equal(load(path, files), undefined);
  assert.equal(await getGrassRamp(1), undefined);
  assert.deepEqual(calls, []);
});

test('uses original pre-downloaded URLs and skips bundles with unused tiles', async t => {
  const { sharedTerrainImage: load, calls } = await setup(t);
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { controller: {} } });
  globalThis.caches = { match: async (url, opts) =>
    opts.cacheName === 'mu-assets-v1' && url === './game-assets/' + path ? new Response() : undefined };
  t.after(() => { delete navigator.serviceWorker; delete globalThis.caches; });
  assert.equal(await load(path, files), undefined);
  assert.deepEqual(calls, []);
  assert.equal(await load(other, new Set([other])), undefined);
  assert.deepEqual(calls, ['./munew-terrain/World1.json']);
});

for (const [label, idx, value] of [
  ['traversal', 0, '../bad'], ['oversized', 1, 2 ** 22], ['bad digest', 2, '0'],
  ['negative offset', 4, -1], ['overlap', 5, 5], ['truncated', 5, raw.length],
]) {
  test('rejects ' + label + ' before fetching a bundle', async t => {
    const { sharedTerrainImage: load, index, calls } = await setup(t);
    index.files['TileGrass01.OZJ'][idx] = value;
    assert.equal(await load(path, files), undefined);
    assert.equal(calls.length, 1);
  });
}

test('discards bad packs and retries without contaminating later warps', async t => {
  const { sharedTerrainImage: load, getGrassRamp, responses } = await setup(t);
  await getGrassRamp(1);
  const bad = Buffer.from(raw);
  bad[0] ^= 1;
  responses.push(
    () => new Response(gzipSync(bad)),
    () => new Response(gzipSync(raw.slice(1))),
    () => new Response(gzipSync(Buffer.alloc(raw.length + 1))),
    () => new Response('missing', { headers: { 'content-type': 'text/html' } }),
    () => new Response(gzipSync(raw), { status: 206 }),
    () => new Response(gzipSync(raw), { headers: { 'content-type': 'Text/HTML; charset=utf-8' } }),
    () => new Response(null, { status: 404 }),
    () => { throw Error('timeout'); },
  );
  for (let i = responses.length; i > 0; i--) assert.equal(await load(path, files), undefined);
  assert.ok(tile.equals(await load(path, files)));
});

test('distinguishes a verified empty ramp from damaged or absent metadata', async t => {
  const { getGrassRamp, index } = await setup(t);
  index.grass = ['', hex('')];
  assert.deepEqual(await getGrassRamp(1), new Uint8Array());
  index.grass = [ramp.toString('base64'), hex('wrong')];
  assert.equal(await getGrassRamp(2), undefined);
  assert.equal(await getGrassRamp(3), undefined);
});

test('evicts private packs first when crossing the 8 MiB budget', async t => {
  const { sharedTerrainImage: load, responses, calls } = await setup(t);
  const bytes = Buffer.alloc(2 * 1024 * 1024, 11);
  const compressed = gzipSync(bytes);
  const digest = hex(bytes);
  const read = n => {
    const url = 'World' + n + '/TerrainLight.OZJ';
    return load(url, new Set([url]));
  };
  for (let n = 1; n <= 5; n++) {
    const id = n.toString().repeat(32);
    const record = [id, bytes.length, digest, bytes.length, 0, 16384, n === 1 ? 4 : 1];
    responses.push(() => Response.json({ files: { 'TerrainLight.OZJ': record } }),
      () => new Response(compressed));
    assert.ok(bytes.equals(await read(n)));
  }
  assert.ok(bytes.equals(await read(1)));
  assert.equal(calls.length, 10);
  responses.push(() => new Response(compressed));
  assert.ok(bytes.equals(await read(2)));
  assert.equal(calls.length, 11);
});

test('a partial tile list can use a pack already in CacheStorage', async t => {
  const { sharedTerrainImage: load, calls } = await setup(t);
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { controller: {} } });
  globalThis.caches = { match: async url => url === './munew-terrain/' + key + '.bin'
    ? new Response(gzipSync(raw)) : undefined };
  t.after(() => { delete navigator.serviceWorker; delete globalThis.caches; });
  assert.ok(tile.equals(await load(path, new Set([path]))));
  assert.deepEqual(calls, ['./munew-terrain/World1.json']);
});

test('an in-flight full pack and its verified result can supply a partial selection', async t => {
  const { sharedTerrainImage: load, calls } = await setup(t);
  const [a, b] = await Promise.all([load(path, files), load(other, new Set([other]))]);
  assert.ok(tile.equals(a) && light.equals(b));
  assert.ok(tile.equals(await load(path, new Set([path]))));
  assert.equal(calls.length, 2);
});

test('landing hints share the catalog and do not read tiles', async t => {
  const { terrainPlan, index, calls, sharedTerrainImage: load } = await setup(t);
  index.layers = [Array(16).fill(1), { 'TileRock01.OZJ': 'TileGrass01.OZJ' }];
  const plan = await terrainPlan(['World1/a', 'b', 'c', other, 'e', path, 'World1/TileRock01.OZJ']);
  assert.deepEqual(plan, { order: [path], aliases: [0, 0] });
  assert.deepEqual(calls, ['./munew-terrain/World1.json']);
  assert.ok(tile.equals(await load(path, files)));
  assert.equal(calls.length, 2);
  version.id = '097d';
  assert.equal(terrainPlan(['World2/a']), undefined);
});

test('a newly fetched private pack survives its first trim until later hints can use it', async t => {
  const { sharedTerrainImage: load, responses, calls } = await setup(t);
  const bytes = Buffer.alloc(2 * 1024 * 1024, 17);
  const compressed = gzipSync(bytes);
  const sha = hex(bytes);
  const read = n => {
    const url = 'World' + n + '/TerrainLight.OZJ';
    return load(url, new Set([url]));
  };
  for (let n = 1; n <= 5; n++) {
    const record = [String(n).repeat(32), bytes.length, sha, bytes.length, 0, 16384, n < 5 ? 3 : 1];
    responses.push(() => Response.json({ files: { 'TerrainLight.OZJ': record } }), () => new Response(compressed));
    assert.ok(bytes.equals(await read(n)));
  }
  assert.ok(bytes.equals(await read(5)));
  assert.equal(calls.length, 10);
  responses.push(() => new Response(compressed));
  assert.ok(bytes.equals(await read(1)));
  assert.equal(calls.length, 11);
});

test('a failed directory cools down, then one retry can restore grass and tiles', async t => {
  let now = 1;
  t.mock.method(Date, 'now', () => now);
  const { getGrassRamp, sharedTerrainImage: load, calls, responses } = await setup(t);
  responses.push(() => { throw Error('temporary outage'); });
  assert.equal(await getGrassRamp(1), undefined);
  assert.equal(await load(path, files), undefined);
  assert.equal(calls.length, 1);
  now += 30001;
  const [grass, image] = await Promise.all([getGrassRamp(1), load(path, files)]);
  assert.deepEqual([grass, image], [new Uint8Array(ramp), new Uint8Array(tile)]);
  assert.equal(calls.filter(p => p.endsWith('.json')).length, 2);
});

test('terrain retains the sixteen most recent directories, including hits', async t => {
  const { getGrassRamp, calls, responses, index } = await setup(t);
  for (let i = 0; i < 18; i++) responses.push(() => Response.json(index));
  for (let i = 1; i <= 16; i++) await getGrassRamp(i);
  for (const i of [1, 17, 1, 2]) assert.ok(ramp.equals(await getGrassRamp(i)));
  assert.equal(calls.length, 18);
  assert.equal(calls.at(-1), './munew-terrain/World2.json');
});

test('partial terrain reads share one local decode without fetching the full pack', async t => {
  const { sharedTerrainImage: load, calls } = await setup(t);
  let decodes = 0, matches = 0;
  const Decoder = globalThis.DecompressionStream;
  globalThis.DecompressionStream = class extends Decoder {
    constructor(format) { super(format); decodes++; }
  };
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { controller: {} } });
  globalThis.caches = { match: async url => {
    if (url.endsWith('.bin')) { matches++; return new Response(gzipSync(raw)); }
  } };
  t.after(() => { globalThis.DecompressionStream = Decoder; delete navigator.serviceWorker; delete globalThis.caches; });
  const values = await Promise.all(Array.from({ length: 32 }, (_, i) => {
    const name = i % 2 ? path : other;
    return load(name, new Set([name]));
  }));
  values.forEach((value, i) => assert.ok((i % 2 ? tile : light).equals(value)));
  assert.equal(new Set(values.map(bytes => bytes.buffer)).size, 32);
  assert.ok(tile.equals(await load(path, new Set([path]))));
  assert.equal(decodes, 1);
  assert.equal(matches, 1);
  assert.deepEqual(calls, ['./munew-terrain/World1.json']);
});

test('a missed or failed local probe can retry and never delays a full request', async t => {
  const { sharedTerrainImage: load, calls } = await setup(t);
  const waiting = Promise.withResolvers(), release = Promise.withResolvers();
  let matches = 0;
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { controller: {} } });
  globalThis.caches = { match: async url => {
    if (!url.endsWith('.bin')) return;
    if (++matches === 1) throw Error('cache unavailable');
    if (matches === 2) return;
    waiting.resolve();
    return release.promise;
  } };
  t.after(() => { delete navigator.serviceWorker; delete globalThis.caches; });
  const partial = () => load(path, new Set([path]));
  for (let i = 0; i < 2; i++) assert.deepEqual(await Promise.all([partial(), partial()]), [undefined, undefined]);
  assert.deepEqual(calls, ['./munew-terrain/World1.json']);
  const saved = partial();
  await waiting.promise;
  assert.ok(light.equals(await load(other, files)));
  release.resolve();
  assert.ok(tile.equals(await saved));
  assert.equal(matches, 3);
  assert.equal(calls.length, 2);
});
