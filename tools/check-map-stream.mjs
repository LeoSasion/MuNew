// Controlled two-phase check for standard numbered props. This uses real
// GLBs, but the same two fixed batches on every run, not a camera trace.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { gzipSync } from 'node:zlib';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { root: { type: 'string', default: fileURLToPath(new URL('../runtime/client/public/', import.meta.url)) } },
});
const root = values.root;
const read = path => readFileSync(join(root, path));
const folders = positionals.length ? positionals : readdirSync(join(root, 'game-assets')).filter(p => /^Object\d+$/.test(p));
const props = [];
for (const folder of folders) {
  assert.match(folder, /^Object[1-9]\d*$/);
  const dir = './game-assets/' + folder + '/';
  for (const name of readdirSync(join(root, dir)).sort()) {
    const id = /^Object(\d+)\.glb$/.exec(name);
    if (!id || !Number(id[1]) || String(Number(id[1])).padStart(2, '0') !== id[1]) continue;
    props.push({ path: dir + name, world: Number(folder.slice(6)), type: Number(id[1]) - 1 });
  }
}
assert.ok(props.length, 'Expected numbered props');
globalThis.location = { search: '?sharedModels=1' };
async function run(split) {
  const { sharedModel, primeMapBody, warmModelCatalog } =
    await import('../client/src/common/sharedModels.ts?phase=' + Number(split));
  let bytes = 0, requests = 0, images = 0, restored = 0;
  const waiting = [];
  globalThis.fetch = async path => {
    assert.match(path, /^\.\/munew-models\/(?:Object[0-9]+\.json|[a-f0-9]{32}\.(?:img|bin))$/);
    const data = read(path);
    bytes += data.length;
    requests++;
    if (path.endsWith('.img')) images++;
    return new Response(data);
  };
  const load = async ({ path }) => {
    const result = await sharedModel(path, true);
    const original = read(path);
    if (result) {
      assert.ok(original.equals(result), path);
      restored++;
    } else {
      requests++;
      bytes += gzipSync(original, { level: 9 }).length;
    }
  };
  for (const world of new Set(props.map(p => p.world))) warmModelCatalog(world);
  for (let i = 0; i < props.length; i += 2) {
    const pair = props.slice(i, i + 2);
    const primed = await Promise.all(pair.map(p => split && primeMapBody(p.world, p.type)));
    await Promise.all(pair.map((p, j) => { if (primed[j]) waiting.push(p); else return load(p); }));
  }
  const background = { bytes, requests, images };
  for (let i = 0; i < waiting.length; i += 8) await Promise.all(waiting.slice(i, i + 8).map(load));
  return { background, deferred: waiting.length, afterApproach: { bytes, requests, images, restored } };
}
console.log({ files: props.length, full: await run(false), split: await run(true) });
