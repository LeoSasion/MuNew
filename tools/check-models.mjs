// Verify the generated S6 cache locally with the client's decoder, without
// a browser or a game server. Compare response bodies, not time or headers.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync, gzipSync } from 'node:zlib';

const root = fileURLToPath(new URL('../runtime/client/public/', import.meta.url));
const read = path => readFileSync(join(root, path));
const requested = process.argv.slice(2);
const windowSize = requested[0]?.startsWith('--window=') ? Number(requested.shift().slice(9)) : 0;
assert.ok(Number.isSafeInteger(windowSize) && windowSize >= 0, 'Expected --window=N before folder names');
const maps = requested.length ? requested : readdirSync(join(root, 'game-assets'))
  .filter(name => /^(?:Object[0-9]+|Monster|NPC)$/.test(name)).sort();
assert.ok(maps.length && maps.every(name => /^(?:Object[0-9]+|Monster|NPC)$/.test(name)), 'Expected Object1 Object2 ... Monster NPC');

let requests = 0, files = 0, restored = 0, baseline = 0, after = 0;
globalThis.location = { search: '?sharedModels=1' };
globalThis.fetch = async path => {
  assert.match(path, /^\.\/munew-models\/(?:(?:Object[0-9]+|Monster|NPC)\.json|[a-f0-9]{32}\.(?:img|bin))$/);
  const data = read(path);
  requests++;
  after += data.length;
  return new Response(data);
};

const { sharedModel } = await import('../client/src/common/sharedModels.ts');
for (const folder of maps) {
  const indexFile = read('munew-models/' + folder + '.json');
  const index = JSON.parse(indexFile);
  const catalog = typeof index.gzip === 'string'
    ? JSON.parse(gunzipSync(Buffer.from(index.gzip, 'base64'), { maxOutputLength: 1024 * 1024 }))
    : index;
  const path = './game-assets/' + folder + '/';
  const names = readdirSync(join(root, path)).filter(name => name.endsWith('.glb')).sort();
  const costs = [];
  const indexBytes = indexFile.length;
  for (const name of names) {
    const raw = read(path + name);
    const old = gzipSync(raw, { level: 9 }).length;
    files++;
    baseline += old;
    const result = await sharedModel(path + name);
    const entry = catalog[name];
    if (windowSize) {
      // Each window starts cold. Charge a request once per distinct URL,
      // independent of the order in which the loader schedules concurrent reads.
      const dependencies = [];
      if (entry) {
        const [, body, , parts] = entry;
        dependencies.push((Array.isArray(body) ? body[0] : body) + '.bin');
        for (const [, , image] of parts) if (typeof image === 'string') dependencies.push(image + '.img');
      }
      const body = entry?.[1];
      const single = Array.isArray(body) && body.length === 4 && body[3] > 512;
      costs.push({ old, dependencies, single });
    }
    if (Object.hasOwn(catalog, name)) {
      assert.ok(result && raw.equals(result), 'Cache mismatch: ' + path + name);
      restored++;
      delete catalog[name];
    } else {
      assert.equal(result, undefined);
      requests++;
      after += old;
    }
  }
  assert.deepEqual(Object.keys(catalog), [], 'Stale catalog: ' + folder);
  if (windowSize && costs.length >= windowSize) {
    let gzip = 0, shared = 0, reads = 0, avoidedBytes = 0, avoidedReads = 0;
    const lengths = new Map();
    for (let i = 0; i < costs.length; i++) {
      const unique = new Set();
      shared += indexBytes;
      reads++;
      for (let j = 0; j < windowSize; j++) {
        const { old, dependencies } = costs[(i + j) % costs.length];
        gzip += old;
        if (!dependencies.length) { shared += old; reads++; }
        for (const file of dependencies) unique.add(file);
      }
      reads += unique.size;
      let bytes = 0;
      for (const file of unique) {
        if (!lengths.has(file)) lengths.set(file, read('munew-models/' + file).length);
        bytes += lengths.get(file);
      }
      shared += bytes;
      // An isolated map preview uses its gzip directly when no map entry
      // has warmed the catalog. Character folders still consult their index.
      if (windowSize === 1 && folder.startsWith('Object')) {
        avoidedBytes += indexBytes + (unique.size ? bytes - costs[i].old : 0);
        avoidedReads += unique.size || 1;
      } else if (windowSize === 1 && costs[i].single) {
        avoidedBytes += bytes - costs[i].old;
        avoidedReads += unique.size - 1;
      }
    }
    console.log({ folder, windowSize, windows: costs.length,
      meanGzipBytes: Math.round(gzip / costs.length), meanSharedBytes: Math.round(shared / costs.length),
      meanRequests: Number((reads / costs.length).toFixed(2)),
      ...(windowSize === 1 ? { onDemandBytes: shared - avoidedBytes, onDemandRequests: reads - avoidedReads } : {}) });
  }
}
assert.ok(files, 'No models found');
console.log({ files, restored, fallback: files - restored, requests, gzipBytes: baseline,
  sharedBytes: after, savedPercent: Number((100 * (baseline - after) / baseline).toFixed(2)) });
