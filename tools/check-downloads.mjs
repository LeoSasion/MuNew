// Read the actual build locally. Count the index and payload bodies once
// on a cold run, then check that a repeat can use only the warmed assets.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { downloadPlan, preferences } from '../client/src/common/downloadPlan.ts';
import { warmDownloads } from '../client/src/common/warmDownloads.ts';

const root = new URL('../runtime/client/dist/', import.meta.url);
const read = name => {
  const path = new URL(name, root);
  assert.ok(path.href.startsWith(root.href), 'Path outside dist');
  return readFileSync(path);
};
const raw = read('assets-index.json');
const index = JSON.parse(raw);
assert.ok(index.variants, 'Rebuild the client before running this check');
const [language = 'Chi', ...maps] = process.argv.slice(2);
const selected = new Set(['core']);
const ids = new Set(index.groups.map(group => group.id));
if (language !== 'Eng') {
  assert.ok(ids.has('language:' + language), 'Expected a language folder, e.g. Chi or Eng');
  selected.add('language:' + language);
}
for (const name of maps) {
  if (name === '--all-maps') {
    for (const group of index.groups) if (group.kind === 'map') selected.add(group.id);
  } else {
    const id = 'map:' + name.replace(/^World/, '');
    assert.ok(ids.has(id), 'Expected World1 World2 ... or --all-maps');
    selected.add(id);
  }
}

const groups = index.groups.filter(g => selected.has(g.id));
for (const shared of [false, true]) {
  const prefs = preferences(index.sidecars, true, true);
  prefs.gear = prefs.terrain = shared;
  const plan = downloadPlan(index, groups, prefs, () => false);
  const stored = new Set();
  let requests = 0, bytes = 0;
  globalThis.fetch = async path => {
    const data = read(path);
    requests++;
    bytes += data.length;
    return new Response(data);
  };
  const cache = {
    match: async path => stored.has(path) ? new Response(read(path)) : undefined,
    delete: async path => stored.delete(path),
    put: async (path, response) => {
      assert.ok(read(path).equals(Buffer.from(await response.arrayBuffer())));
      stored.add(path);
    },
  };
  const warm = async () => {
    const { failed } = await warmDownloads(plan, cache, new AbortController().signal, 6, () => {});
    assert.deepEqual([...failed], []);
  };
  await warm();
  assert.equal(bytes, plan.total, 'Check for stale, missing or corrupt assets');
  const first = requests;
  await warm();
  assert.equal(requests, first, 'Repeated network reads');
  console.log({ shared, groups: groups.length, requests: first + 1, bytes: bytes + raw.length,
    indexBytes: raw.length, repeatPayloadRequests: requests - first });
}
