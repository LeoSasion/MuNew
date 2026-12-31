import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { ownEffectModel, ScenePools } from '../client/src/effects/scenePools.ts';

function lifecycle() {
  const listeners = new Set();
  return {
    listeners,
    onDisposeObservable: {
      addOnce: listener => listeners.add(listener),
      removeCallback: listener => listeners.delete(listener),
    },
    dispose() {
      if (typeof this.isDisposed !== 'function') this.isDisposed = true;
      for (const listener of listeners) listener(this);
      listeners.clear();
    },
  };
}

test('scene eviction and reentrant map resets cannot remove the new pool', () => {
  const pools = new ScenePools(() => []);
  const a = lifecycle(), b = lifecycle();
  const first = pools.acquire(a), second = pools.acquire(b);
  assert.equal(pools.acquire(a), first);
  assert.equal(a.listeners.size, 1);
  a.dispose();
  assert.equal(pools.get(a), undefined);
  assert.equal(pools.get(b), second);
  pools.clear(item => {
    assert.equal(item, second);
    pools.acquire(b).push(1);
  });
  assert.deepEqual(pools.get(b), [1]);
  assert.equal(b.listeners.size, 1);
  pools.clear(() => {});
  assert.equal(b.listeners.size, 0);
});

test('normal and late effect clones release all animation groups and their skeleton once', () => {
  for (const late of [false, true]) {
    const released = [];
    const part = label => ({ dispose: () => released.push(label) });
    const mesh = { ...lifecycle(), isDisposed: () => false };
    const model = { mesh, animationGroups: [part(1), part(2)], skeleton: part(3) };
    assert.equal(ownEffectModel({ isDisposed: () => late }, model), !late);
    assert.deepEqual(released, late ? [1, 2, 3] : []);
    mesh.dispose();
    mesh.dispose();
    assert.deepEqual(released, [1, 2, 3]);
  }
});

test('decal slots are isolated by scene, blend and scale and retire on reset', async t => {
  const target = new URL('../client/src/effects/decalPool.ts', import.meta.url);
  const fake = 'data:text/javascript,' + encodeURIComponent(`
    export class TerrainDecal {
      hidden = 0;
      releases = 0;
      hide() { this.hidden++; }
      dispose() { this.releases++; }
    }
  `);
  const hooks = registerHooks({ resolve(name, ctx, next) {
    if (ctx.parentURL !== target.href) return next(name, ctx);
    if (name === './scenePools') return next('./scenePools.ts', ctx);
    return { shortCircuit: true, url: fake };
  } });
  t.after(() => hooks.deregister());
  const { DecalPool } = await import(target.href);
  const p = new DecalPool('ring');
  const a = { scene: lifecycle() }, b = { scene: lifecycle() };
  const original = p.take(a, 'spark', 4);
  original.release();
  const slots = [p.take(b, 'spark', 4), p.take(a, 'spark', 8), p.take(a, 'spark', 4, 'subtract')];
  for (const item of slots) {
    assert.notEqual(item, original);
    item.release();
  }
  const live = { scene: lifecycle() };
  const retired = p.take(live, 'spark', 4);
  live.scene.dispose();
  retired.release();
  assert.equal(retired.decal.releases, 0, 'Babylon already disposed the scene');
  assert.equal(p.take(a, 'spark', 4), original);
  p.clear();
  original.release();
  p.clear();
  for (const item of [original, ...slots]) {
    assert.equal(item.decal.hidden, 1);
    assert.equal(item.decal.releases, 1);
  }
});
