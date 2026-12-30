// Compare each selectable HD pack with its source, counting shared URLs once.
import { hdPlan, hdUrls } from '../client/src/common/hdDownloads.ts';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const client = fileURLToPath(new URL('../runtime/client/', import.meta.url));
const { positionals, values: { hd } } = parseArgs({
  allowPositionals: true, options: { hd: { type: 'string' } },
});
assert.ok(hd === undefined || ['original', '512', '1024'].includes(hd), 'Expected --hd original|512|1024');
const [built = join(client, 'dist/packs'), source = join(client, 'public/packs')] = positionals;

function read(root, name) {
  const parts = name.split('/');
  let path = root;
  for (const [i, part] of parts.entries()) {
    assert.ok(/^[\w-][\w .-]*$/.test(part) && !/[ .]$/.test(part), 'Invalid path: ' + name);
    path = join(path, part);
    const stat = lstatSync(path);
    assert.ok(i === parts.length - 1 ? stat.isFile() : stat.isDirectory(), 'Unexpected file: ' + path);
  }
  return readFileSync(path);
}

function index(root, allowEmpty = false) {
  const raw = read(root, 'index.json');
  const { packs, ...meta } = JSON.parse(raw);
  const stock = packs.filter(p => ['upscaled-512', 'upscaled-1024'].includes(p.id));
  assert.ok((allowEmpty || stock.length) && new Set(stock.map(p => p.id)).size === stock.length, 'Missing or duplicate HD packs');
  return { root, bytes: raw.length, stock, meta };
}

function pack(index, info) {
  const raw = read(index.root, info.id + '/pack.json');
  const { textures, muHD, ...meta } = JSON.parse(raw);
  const base = './packs/' + info.id + '/';
  let table = muHD, metadata = 0;
  if (muHD?.[0] === 2) {
    const [, hash, size] = muHD;
    assert.match(hash, /^[a-f0-9]{64}$/);
    const content = read(index.root, info.id + '/mu-hd-' + hash + '.bin');
    assert.equal(content.length, size);
    assert.equal(createHash('sha256').update(content).digest('hex'), hash);
    table = JSON.parse(content);
    metadata = size;
  }
  const hd = hdPlan(hdUrls(base, { textures, muHD: table }));
  assert.equal(hd?.bytes, info.muTransfer);
  if (muHD) assert.ok(hd, 'Invalid predownload map');
  for (const group of hd?.groups.values() ?? []) {
    for (const url of group.urls) {
      const image = read(index.root, info.id + '/' + url.slice(base.length));
      assert.equal(image.length, group.bytes);
      assert.equal(createHash('sha256').update(image).digest('hex'), group.hash);
    }
  }
  assert.equal(meta.id, info.id);
  assert.equal(meta.name, info.name);
  assert.ok(textures && typeof textures === 'object' && !Array.isArray(textures));
  const labels = Object.keys(textures).sort();
  assert.equal(labels.length, info.textures);
  const urls = new Map();
  function image(label) {
    const name = textures[label];
    assert.match(name, /\.webp$/);
    const data = read(index.root, info.id + '/' + name);
    urls.set(name, data.length);
    return data;
  }
  function totals() {
    const bytes = [...urls.values()].reduce((n, size) => n + size, 0);
    assert.equal(bytes, info.bytes, 'Wrong byte count in ' + index.root + '/index.json for ' + info.id);
    return { images: hd?.groups.size ?? urls.size, bytes: (hd?.bytes ?? bytes) + raw.length + index.bytes + metadata };
  }
  return { meta, labels, image, totals };
}

const before = index(source), after = index(built, hd === 'original');
assert.deepEqual(after.meta, before.meta);
if (hd !== undefined) {
  before.stock = before.stock.filter(pack => pack.id === 'upscaled-' + hd);
  assert.ok(hd === 'original' || before.stock.length, 'Requested tier missing in source');
  if (hd === 'original' && !after.stock.length) console.log('No stock HD packs advertised');
}
assert.equal(after.stock.length, before.stock.length);
for (const [i, info] of before.stock.entries()) {
  const output = after.stock[i];
  assert.deepEqual({ ...output, muTransfer: undefined }, { ...info, bytes: output.bytes, muTransfer: undefined });
  const a = pack(before, info), b = pack(after, output);
  assert.deepEqual(b.meta, a.meta);
  assert.deepEqual(b.labels, a.labels);
  for (const label of a.labels)
    assert.ok(a.image(label).equals(b.image(label)), 'Mismatched texture: ' + info.id + '/' + label);
  const from = a.totals(), to = b.totals();
  const savedPercent = +((1 - to.bytes / from.bytes) * 100).toFixed(2);
  console.log({ id: info.id, labels: a.labels.length, from, to, savedPercent });
}
