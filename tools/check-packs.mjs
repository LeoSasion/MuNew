// Compare each selectable HD pack with its source, counting shared URLs once.
import assert from 'node:assert/strict';
import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const client = fileURLToPath(new URL('../runtime/client/', import.meta.url));
const [built = join(client, 'dist/packs'), source = join(client, 'public/packs')] = process.argv.slice(2);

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

function index(root) {
  const raw = read(root, 'index.json');
  const { packs, ...meta } = JSON.parse(raw);
  const stock = packs.filter(p => ['upscaled-512', 'upscaled-1024'].includes(p.id));
  assert.ok(stock.length && new Set(stock.map(p => p.id)).size === stock.length, 'Missing or duplicate HD packs');
  return { root, bytes: raw.length, stock, meta };
}

function pack(index, info) {
  const raw = read(index.root, info.id + '/pack.json');
  const { textures, ...meta } = JSON.parse(raw);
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
    return { images: urls.size, bytes: bytes + raw.length + index.bytes };
  }
  return { meta, labels, image, totals };
}

const before = index(source), after = index(built);
assert.deepEqual(after.meta, before.meta);
assert.equal(after.stock.length, before.stock.length);
for (const [i, info] of before.stock.entries()) {
  const output = after.stock[i];
  assert.deepEqual(output, { ...info, bytes: output.bytes });
  const a = pack(before, info), b = pack(after, output);
  assert.deepEqual(b.meta, a.meta);
  assert.deepEqual(b.labels, a.labels);
  for (const label of a.labels)
    assert.ok(a.image(label).equals(b.image(label)), 'Mismatched texture: ' + info.id + '/' + label);
  const from = a.totals(), to = b.totals();
  const savedPercent = +((1 - to.bytes / from.bytes) * 100).toFixed(2);
  console.log({ id: info.id, labels: a.labels.length, from, to, savedPercent });
}
