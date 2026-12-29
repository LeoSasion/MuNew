// Verify the generated S6 cache locally with the client's decoder, without
// a browser or a game server. Compare response bodies, not time or headers.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const root = fileURLToPath(new URL('../runtime/client/public/', import.meta.url));
const read = path => readFileSync(join(root, path));
const requested = process.argv.slice(2);
const maps = requested.length ? requested : readdirSync(join(root, 'game-assets'))
  .filter(name => /^Object[0-9]+$/.test(name)).sort();
assert.ok(maps.length && maps.every(name => /^Object[0-9]+$/.test(name)), 'Expected Object1 Object2 ...');

let requests = 0, files = 0, restored = 0, baseline = 0, after = 0;
globalThis.location = { search: '?sharedModels=1' };
globalThis.fetch = async path => {
  assert.match(path, /^\.\/munew-models\/(?:Object[0-9]+\.json|[a-f0-9]{32}\.(?:img|bin))$/);
  const data = read(path);
  requests++;
  after += data.length;
  return new Response(data);
};

const { sharedModel } = await import('../client/src/common/sharedModels.ts');
for (const folder of maps) {
  const catalog = JSON.parse(read('munew-models/' + folder + '.json'));
  const path = './game-assets/' + folder + '/';
  const names = readdirSync(join(root, path)).filter(name => name.endsWith('.glb')).sort();
  for (const name of names) {
    const raw = read(path + name);
    const old = gzipSync(raw, { level: 9 }).length;
    files++;
    baseline += old;
    const result = await sharedModel(path + name);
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
}
assert.ok(files, 'No models found');
console.log({ files, restored, fallback: files - restored, requests, gzipBytes: baseline,
  sharedBytes: after, savedPercent: Number((100 * (baseline - after) / baseline).toFixed(2)) });
