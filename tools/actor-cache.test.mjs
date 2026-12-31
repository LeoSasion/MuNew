import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ActorCache } from '../client/src/common/actorCache.ts';

const path = './game-assets/Monster/Zombie.glb';
const other = './game-assets-v097d/NPC/Doctor.glb';

function asset() {
  const mesh = { geometry: { meshes: [] } };
  mesh.geometry.meshes.push(mesh);
  return { mesh, meshes: [mesh], disposed: 0, dispose() { this.disposed++; } };
}

test('only old shared actor parses with no root and no geometry consumers can leave', () => {
  const cache = new ActorCache();
  const one = asset(), two = asset(), retained = asset();
  const gone = [];
  const evict = () => cache.sweep(p => gone.push(p), performance.now() + 16_000);
  for (const folder of ['Player', 'Effect', 'Item', 'Object1', 'MonsterSkin', 'NPC/icons']) {
    cache.parsed('./game-assets/' + folder + '/Other.glb', retained);
  }
  cache.parsed(path, one);
  cache.parsed(other, two);
  const ends = [];
  for (let i = 0; i < 2; i++) cache.retain(path, {onDisposeObservable: { addOnce: f => ends.push(f) }});
  assert.equal(cache.sweep(assert.fail), 0);
  assert.equal(evict(), 1);
  assert.equal(two.disposed, 1);
  ends[0]();
  assert.equal(evict(), 0);
  one.mesh.geometry.meshes.push({});
  ends[1]();
  assert.equal(evict(), 0);
  one.mesh.geometry.meshes.pop();
  one.mesh.instances = [{}];
  assert.equal(evict(), 0);
  one.mesh.instances = [];
  one.mesh.hasThinInstances = true;
  assert.equal(evict(), 0);
  one.mesh.hasThinInstances = false;
  assert.equal(evict(), 1);
  assert.deepEqual(gone, [other, path]);
  assert.equal(one.disposed, 1);
  assert.equal(retained.disposed, 0);
  assert.equal(evict(), 0);
});

test('eviction stays bounded, never touches a bare rig or a new request', t => {
  let time = 0;
  t.mock.method(performance, 'now', () => time);
  const a = new ActorCache(), b = new ActorCache(), keep = asset(), bare = asset();
  a.parsed(path, keep);
  b.parsed(path, asset());
  bare.meshes = [];
  a.parsed(other, bare);
  for (let i = 0; i < 30; i++) a.parsed(path.replace('Zombie', 'Mob'+i), asset());
  time = 20_000;
  a.touch(path);
  const released = [];
  const sweep = () => a.sweep(k => released.push(k));
  assert.deepEqual([sweep(), sweep(), sweep(), sweep()], [12,12,6,0]);
  assert.equal(new Set(released).size, 30);
  assert.equal(keep.disposed + bare.disposed, 0);
  a.forget(path);
  time += 40_000;
  assert.equal(sweep(), 0);
  assert.equal(b.sweep(() => {}), 1);
});

test('a reload from disposal cannot be taken by the previous sweep', t => {
  let time = 0;
  t.mock.method(performance, 'now', () => time);
  const a = new ActorCache(), old = asset(), next = asset();
  const events = [];
  old.dispose = () => { events.push('dispose'); a.parsed(path, next); };
  a.parsed(path, old);
  time = 20_000;
  assert.equal(a.sweep(() => events.push('unlink')), 1);
  assert.deepEqual(events, ['unlink', 'dispose']);
  assert.equal(next.disposed, 0);
});
