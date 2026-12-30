// Run the real planner and warmer against local builds. With --from, keep
// the old responses until the new downloader actually replaces them.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { gunzipSync } from 'node:zlib';
import { localCatalog, localModel, reuseSuffix } from '../client/src/common/modelReuse.ts';
import { downloadPlan, preferences } from '../client/src/common/downloadPlan.ts';
import { profiles, recommendation } from '../client/src/common/downloadProfiles.ts';
import { expandIcons, expandModels, warmDownloads } from '../client/src/common/warmDownloads.ts';
import { modelPath } from '../client/src/common/modelPath.ts';

const { positionals: [language = 'Chi', ...maps], values } = parseArgs({
  allowPositionals: true,
  options: {
    dist: { type: 'string', default: fileURLToPath(new URL('../runtime/client/dist/', import.meta.url)) },
    origin: { type: 'string' }, from: { type: 'string' },
    profile: { type: 'string', default: 'custom' },
    'from-profile': { type: 'string' },
    monsters: { type: 'boolean' }, 'all-maps': { type: 'boolean' },
    'no-range': { type: 'boolean' }, v097d: { type: 'boolean' }, 'core-models': { type: 'boolean' },
  },
});

const fromProfile = values['from-profile'] ?? values.profile;
for (const mode of [fromProfile, values.profile])
  assert.ok(profiles.includes(mode) && (!values.v097d || mode === 'custom'),
    'Use --profile or --from-profile custom|quick|standard|full on S6, custom on v097d');
const transport = globalThis.fetch;
function build(directory, origin) {
  const root = pathToFileURL(resolve(directory) + sep);
  const read = name => {
    const path = new URL(name, root);
    assert.ok(path.href.startsWith(root.href), 'Path outside dist');
    return readFileSync(path);
  };
  const raw = read(values.v097d ? 'assets-index-v097d.json' : 'assets-index.json');
  const index = JSON.parse(raw);
  assert.ok(index.variants, 'Rebuild the client before running this check');
  // When a preview is specified, exercise its real HTTP responses while
  // retaining the original local files as an independent byte reference.
  const base = origin && new URL(origin.endsWith('/') ? origin : origin + '/');
  const request = base && (async (name, options) => {
    const url = new URL(name, base);
    assert.ok(url.href.startsWith(base.href), 'Path outside preview');
    return transport(url, { ...options, redirect: 'error' });
  });
  return { index, read, request, indexBytes: raw.length };
}

const current = build(values.dist, values.origin);
// With no previous build, use the same local assets to isolate a profile switch.
const before = values.from ? build(values.from) : values['from-profile'] && build(values.dist);
const selected = new Set(['core']);
if (language !== 'Eng') selected.add('language:' + language);
if (values.monsters) selected.add('monsters');
for (const name of maps) selected.add('map:' + name.replace(/^World/, ''));
for (const id of selected) {
  if (id !== 'core') assert.ok(current.index.groups.some(g => g.id === id), 'Unknown group: ' + id);
}
if (before) assert.ok(current.index.groups.every(g => g.updates), 'Rebuild the new version with update indexes');

// These core models may only use local chunks. Start with a fresh renderer
// for each build and verify both restored GLBs and worker-served originals.
let session = 0;
async function offlineCore(groups, read, cache, include) {
  const network = globalThis.fetch;
  const misses = [];
  globalThis.fetch = async url => { misses.push(url); throw Error('Offline'); };
  globalThis.location = { search: '?sharedCore=1' };
  Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { controller: {} } });
  globalThis.caches = cache;
  let restored = 0, originals = 0;
  try {
    const { sharedModel } = await import('../client/src/common/sharedModels.ts?offline=' + session++);
    for (const group of groups) {
      for (const [dir, rows] of group.dirs) {
        for (const [name] of rows) {
          const url = dir + name;
          if (!modelPath(url)?.predownloadOnly || (include && !include(url))) continue;
          let bytes = await sharedModel(url, true);
          if (bytes) restored++;
          else {
            const compressed = await cache.match(url + '.gz');
            const hit = compressed ?? await cache.match(url);
            assert.ok(hit, 'Missing offline model: ' + url);
            const data = Buffer.from(await hit.arrayBuffer());
            bytes = compressed && data.readUInt16BE(0) === 0x1f8b ? gunzipSync(data) : data;
            originals++;
          }
          assert.ok(read(url).equals(bytes), 'Offline mismatch: ' + url);
        }
      }
    }
    assert.deepEqual(misses, [], 'Unexpected core model requests');
    return { restored, originals };
  } finally {
    globalThis.fetch = network;
    delete globalThis.location;
    delete navigator.serviceWorker;
    delete globalThis.caches;
  }
}

async function run({ index, read, request, indexBytes }, shared, stored, cold, profile = values.profile) {
  const prefs = preferences(index.sidecars, true, true);
  prefs.gear = prefs.terrain = shared && !values['core-models'];
  prefs.models = shared && (values['core-models'] ? 'core' : true);
  const indexUrl = values.v097d ? './assets-index-v097d.json' : './assets-index.json';
  if (request) {
    const res = await request(indexUrl);
    assert.equal(res.status, 200);
    assert.ok(read(indexUrl).equals(Buffer.from(await res.arrayBuffer())), 'Mismatched preview index');
  }
  let requests = 0, bytes = 0, rangeBytes = 0, ranges = 0, revisionBytes = 0;
  globalThis.fetch = async (path, options) => {
    requests++;
    const range = options.headers?.Range;
    if (request) {
      const res = await request(path, range && values['no-range'] ? { ...options, headers: {} } : options);
      const buffer = Buffer.from(await res.arrayBuffer());
      bytes += buffer.length;
      if (path.includes('/updates-')) revisionBytes += buffer.length;
      if (res.status === 206) {
        ranges++;
        rangeBytes += buffer.length;
      }
      return new Response(buffer, { status: res.status, headers: res.headers });
    }
    const data = read(path);
    if (range && !values['no-range']) {
      const [a, b] = range.slice(6).split('-').map(Number);
      assert.ok(a >= 0 && b >= a && b < data.length);
      const part = data.subarray(a, b + 1);
      rangeBytes += part.length;
      bytes += part.length;
      ranges++;
      return new Response(part, { status: 206,
        headers: { 'Content-Range': `bytes ${a}-${b}/${data.length}` } });
    }
    if (path.includes('/updates-')) revisionBytes += data.length;
    bytes += data.length;
    return new Response(data);
  };
  if (shared && index.modelList) {
    index = structuredClone(index);
    assert.ok(await expandModels(index, indexUrl), 'Invalid shared model index');
  }
  const { includeCore, suggested } = recommendation(profile, index.groups);
  const groups = index.groups.filter(g => selected.has(g.id) || suggested.has(g.id) ||
    (values['all-maps'] && g.kind === 'map'));
  assert.ok(groups.length, 'Empty test selection');
  const lookup = new Map();
  // A cached path points to the build that actually supplied its bytes.
  const cache = {
    match: async path => stored.has(path) ? new Response(stored.get(path)()) : undefined,
    delete: async path => stored.delete(path),
    put: async (path, response) => {
      if (path.endsWith(reuseSuffix)) {
        const bytes = Buffer.from(await response.arrayBuffer());
        stored.set(path, () => bytes);
        return;
      }
      const source = lookup.get(path) ?? path;
      assert.ok(read(source).equals(Buffer.from(await response.arrayBuffer())));
      stored.set(path, () => read(source));
    },
  };
  const expanded = await expandIcons(groups, indexUrl, cache, new AbortController().signal);
  const plan = downloadPlan(index, expanded, prefs, () => false, { indexUrl, includeCore });
  for (const [path, { slot }] of plan.updates) lookup.set(slot, path);
  const warm = async () => {
    const { failed } = await warmDownloads(plan, cache, new AbortController().signal, 6, () => {});
    assert.deepEqual([...failed], []);
  };
  await warm();
  if (cold) assert.equal(bytes, plan.total + (shared && index.modelList ? index.modelList[1] : 0), 'Check for stale, missing or corrupt assets');
  const required = new Set();
  const catalogs = new Map();
  let reusedModels = 0;
  for (const path of plan.catalogs.keys()) {
    if (!path.startsWith('./munew-models/')) continue;
    const saved = await localCatalog(cache.match, path + reuseSuffix);
    if (saved) catalogs.set(path, [saved, await localCatalog(cache.match, path)]);
  }
  for (const model of plan.models.values()) {
    const url = model.url + (model.gzip ? '.gz' : '');
    if (stored.get(url)?.().equals(read(url))) continue;
    required.add(model.catalog);
    const pair = catalogs.get(model.catalog);
    if (pair) {
      const { name } = modelPath(model.url);
      const raw = await localModel(pair[0][name], pair[1][name], cache.match);
      if (raw) {
        assert.ok(read(model.url).equals(raw), 'Wrong local GLB: ' + model.url);
        reusedModels++;
        continue;
      }
    }
    for (const path of model.parts) required.add(path);
  }
  for (const path of [...plan.jobs.keys(), ...plan.catalogs.keys(), ...lookup.keys()]) {
    if (path.startsWith('./munew-models/') && !required.has(path)) continue;
    assert.ok(stored.get(path)?.().equals(read(lookup.get(path) ?? path)), 'Stale or missing: ' + path);
  }
  const first = requests;
  await warm();
  assert.equal(requests, first, 'Repeated network reads');
  const offline = shared && index.modelList ? await offlineCore(groups, read, cache, includeCore) : undefined;
  return { shared, profile, deferred: plan.deferred.size, groups: groups.length, ...(offline && { offline }), requests: first + 1, bytes: bytes + indexBytes,
    indexBytes, revisionBytes, ranges, rangeBytes, reusedModels, repeatPayloadRequests: requests - first };
}

for (const shared of [false, true]) {
  const cold = await run(current, shared, new Map(), true);
  if (!before) console.log(cold);
  else {
    const saved = new Map();
    const previous = await run(before, shared, saved, true, fromProfile);
    const update = await run(current, shared, saved, false);
    console.log({ cold, ...(values['from-profile'] && { previous, cumulativeBytes: previous.bytes + update.bytes }), update });
  }
}
