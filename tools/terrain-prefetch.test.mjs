import assert from 'node:assert/strict';
import { test } from 'node:test';
import { terrainPrefetch } from '../client/src/libs/mu/terrainPrefetch.ts';

function list(n) {
  return ['a.att', 'b.OZB', 'c.map', 'TerrainLight.OZJ', 'd.obj', 'Tile1.OZJ', 'Tile2.OZJ', 'Tile1.OZJ']
    .map(f => 'World' + n + '/' + f);
}

function setup() {
  const calls = [];
  let active = 0, peak = 0;
  const queue = terrainPrefetch((url, files) => {
    peak = Math.max(++active, peak);
    let resolve, reject;
    const bytes = new Promise((yes, no) => { resolve = yes; reject = no; });
    calls.push({ url, files, bytes, finish: async (fail = false) => {
      active--;
      if (fail) reject(Error('temporary failure'));
      else resolve(new Uint8Array([calls.length]));
      await bytes.catch(() => {});
    } });
    return bytes;
  });
  return { ...queue, calls, peak: () => peak };
}

test('repeated login hints queue unique URLs once, keeping full shared terrain membership', async () => {
  const q = setup();
  let lists = 0;
  for (let i = 0; i < 120; i++) q.hint(1, n => { lists++; return list(n); });
  assert.equal(lists, 1);
  assert.equal(q.calls.length, 3);
  assert.equal(q.fetch('World1/d.obj'), q.calls[0].bytes);
  for (const call of q.calls) {
    assert.deepEqual(call.files, new Set(list(1)));
    await call.finish();
  }
  assert.equal(q.peak(), 3);
  assert.equal(q.calls.length, 7);
  const files = new Set(list(1));
  for (const url of files) assert.equal(q.consume(url, files), q.calls.find(c => c.url === url).bytes);
  assert.equal(q.calls.length, 7);
  q.hint(1, list);
  assert.equal(q.calls.length, 10);
});

test('a foreground load immediately claims pending and queued reads, then owns transferable bytes', async () => {
  const q = setup();
  q.hint(1, list);
  const files = new Set(list(1));
  const reads = [...files].map(url => q.consume(url, files));
  assert.equal(q.calls.length, files.size);
  assert.ok(q.calls.every(call => reads.includes(call.bytes)));
  for (const call of q.calls) await call.finish();
  assert.equal(q.calls.length, files.size);
  const [first] = await Promise.all(reads);
  structuredClone(first.buffer, { transfer: [first.buffer] });
  const next = q.consume(list(1)[0], files);
  await q.calls.at(-1).finish();
  assert.equal((await next).length, 1);
});

test('new hints retire stale queues and drop completed or late results', async () => {
  const q = setup();
  q.hint(1, list);
  await q.calls[0].finish();
  q.hint(2, list);
  q.hint(3, list);
  for (let i = 1; i < q.calls.length; i++) await q.calls[i].finish();
  assert.equal(q.calls.length, 4 + 7);
  assert.ok(q.calls.slice(4).every(c => c.url.startsWith('World3/')));
  assert.equal(q.peak(), 3);
  const files = new Set(list(1));
  for (const call of q.calls.slice(0, 4)) assert.notEqual(q.consume(call.url, files), call.bytes);
});

test('an unpredicted warp bypasses stalled hints and retires unused work', async () => {
  const q = setup();
  q.hint(1, list);
  const files = new Set(list(2));
  const reads = [...files].map(file => q.consume(file, files));
  assert.equal(q.calls.length, 3 + files.size);
  for (const call of q.calls.slice(3)) await call.finish();
  await Promise.all(reads);
  for (const call of q.calls.slice(0, 3)) await call.finish();
  assert.equal(q.calls.length, 3 + files.size);
});

test('a failed prefetch retries on demand, late failures cannot remove a replacement', async () => {
  const q = setup();
  q.hint(1, list);
  const files = new Set(list(1));
  await q.calls[0].finish(true);
  const newObj = q.consume(q.calls[0].url, files);
  assert.notEqual(newObj, q.calls[0].bytes);
  const light = q.calls[1];
  const failed = q.consume(light.url, files);
  const retry = q.fetch(light.url);
  await light.finish(true);
  await assert.rejects(failed, /temporary failure/);
  assert.equal(q.fetch(light.url), retry);
});

test('grass only shares concurrent requests, abandoned hints can be reclaimed while pending', async () => {
  const q = setup();
  const path = 'World1/TileGrass01.OZT';
  q.hint(1, list);
  q.hint(2, list);
  q.hint(1, list);
  assert.equal(q.fetch('World1/d.obj'), q.calls[0].bytes);
  const a = q.fetch(path);
  assert.equal(a, q.fetch(path));
  await q.calls.at(-1).finish();
  assert.notEqual(a, q.fetch(path));
});

test('three immediate destinations only start the first three guesses and the final terrain', async () => {
  const q = setup();
  const files = map => Array.from({ length: map === 3 ? 19 : 14 }, (_, i) => 'World' + map + '/' + i);
  for (const map of [1, 2, 3]) q.hint(map, files);
  const final = new Set(files(3));
  const reads = [...final].map(file => q.consume(file, final));
  for (const call of q.calls) await call.finish();
  await Promise.all(reads);
  assert.deepEqual(q.calls.map(call => call.url), [...files(1).slice(0, 3), ...final]);
});

test('a pending layer plan keeps core reads active and never resurrects a stale hint', async () => {
  const q = setup();
  const pending = Promise.withResolvers();
  q.hint(1, list, () => pending.promise);
  for (const call of q.calls) await call.finish();
  assert.equal(q.calls.length, 5);
  q.hint(2, list, async () => ({ order: [list(2)[6]] }));
  pending.resolve({ order: [list(1)[6]] });
  for (let i = 5; i < q.calls.length; i++) await q.calls[i].finish();
  assert.deepEqual(q.calls.filter(c => c.url.includes('Tile')).map(c => c.url), [list(2)[6]]);
  assert.equal(q.peak(), 3);
});

test('a failed terrain plan restores all original hints without duplicates', async () => {
  const q = setup();
  q.hint(1, list, async () => { throw Error('offline'); });
  for (const call of q.calls) await call.finish();
  assert.equal(q.calls.length, 7);
  assert.deepEqual(new Set(q.calls.map(c => c.url)), new Set(list(1)));
});
