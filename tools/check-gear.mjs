// Exercise the actual client decoder with local files and a cold URL cache.
// Only simultaneous requests for one set share a pack.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const root = fileURLToPath(new URL('../runtime/client/public/', import.meta.url));
const read = path => readFileSync(join(root, path));
const player = './game-assets/Player/';
const sets = new Map();
const filter = process.argv.slice(2);
for (const file of readdirSync(join(root, player)).sort()) {
  const match = /^((?:CW_|HDK_)?)(?:Helm|Armor|Pant|Glove|Boot)(Class|Male|ElfC?|Monk)([0-9]{2,3})\.glb$/.exec(file);
  if (!match) continue;
  const [, prefix, kind, number] = match;
  const id = prefix + kind + number;
  if (filter.length && !filter.includes(id) && !filter.includes(prefix + kind)) continue;
  if (!sets.has(id)) sets.set(id, []);
  sets.get(id).push(player + file);
}
assert.ok(sets.size, 'No sets found. Expected Class, Class01, Male, ...');
let requests = 0, files = 0, restored = 0, baseline = 0, after = 0;
globalThis.location = { search: '?sharedGear=1' };
globalThis.fetch = async path => {
  assert.match(path, /^\.\/munew-gear\/(?:[A-Za-z_]+\.json|[a-f0-9]{32}\.bin)$/);
  const data = read(path);
  requests++;
  after += data.length;
  return new Response(data);
};
const { sharedGear } = await import('../client/src/common/sharedGear.ts');
assert.equal(await sharedGear(sets.values().next().value[0]), undefined);
assert.equal(requests, 0, 'Single swaps must not request a pack or catalog');
for (const paths of sets.values()) {
  const models = await Promise.all(paths.map(sharedGear));
  for (const [i, path] of paths.entries()) {
    const raw = read(path);
    const cost = gzipSync(raw, { level: 9 }).length;
    baseline += cost;
    files++;
    if (models[i]) {
      assert.ok(raw.equals(models[i]), 'Restored bytes differ for ' + path);
      restored++;
    } else {
      after += cost;
      requests++;
    }
  }
}
assert.ok(restored, 'No models restored. Generate the gear cache first.');
console.log({ sets: sets.size, files, restored, baseline, after, requests,
  savedPercent: ((1 - after / baseline) * 100).toFixed(2) });
