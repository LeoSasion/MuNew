import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { frameStats, primeSession, visitMaps } from './render-session.mjs';

test('nearest-rank frame tails and strict 50 ms stalls preserve the raw sample', () => {
  const frames = Array.from({ length: 100 }, (_, i) => 100 - i);
  assert.deepEqual(frameStats(frames), { p95: 95, p99: 99, over50ms: 50 });
  assert.equal(frames[0], 100);
  assert.deepEqual(frameStats([]), { p95: null, p99: null, over50ms: 0 });
});

function fixture() {
  const store = {
    setProfile(p) { this.profile = p; }, supportsProfiles: true, cached: new Set(['core']),
    expected: 123, done: true,
  };
  const window = {
    __store: { isOffline: true, sceneLoading: false }, __world: { mapIndex: 0 },
    __scene: { meshes: [1], materials: [], textures: [], geometries: [] },
    __muReady: () => true, __muRestart: target => { window.target = target; },
    __muBench: {
      downloads: () => ({ ensureCacheWorker: () => true, loadAssetsIndex: () => true,
        assetDownload: store, startDownload() {} }),
      warp(map) { assert.equal(map, window.target); window.__world.mapIndex = map; },
    },
    __muReadWorldReady: () => ({ worldReadyMs: 42 }),
  };
  const context = {
    window, navigator: { serviceWorker: { controller: {} } }, document: { hidden: false },
    performance: { now: () => 12 }, caches: { open: () => ({ keys: () => ['core'] }) },
  };
  const evaluate = (fn, arg) => runInNewContext('(' + fn + ')(arg)', { ...context, arg });
  const page = { evaluate, goto() {}, waitForTimeout() {}, waitForFunction: fn => assert.ok(evaluate(fn)) };
  return { page, window, store };
}

test('only a completed quick download may prime the timed session', async () => {
  const { page, store } = fixture();
  assert.deepEqual({ ...await primeSession(page, 'local') }, { profile: 'quick', entries: 1, plannedBytes: 123 });
  store.done = false;
  await assert.rejects(primeSession(page, 'local'), /Incomplete/);
});

test('each settled map is recorded twice and a wrong destination invalidates the run', async () => {
  const { page, window } = fixture();
  const result = await visitMaps(page);
  assert.equal(result.valid, true);
  assert.deepEqual(result.visits.map(v => v.map), [3, 2, 0, 3, 2, 0]);
  assert.ok(result.visits.every(v => v.readyMs === 30 && v.meshes === 1));
  window.__muBench.warp = () => {};
  assert.equal((await visitMaps(page)).valid, false);
});

test('on timeout keep the blocker and stop at the failed destination', async () => {
  const { page, window } = fixture();
  page.waitForFunction = () => { throw Object.assign(Error(), { name: 'TimeoutError' }); };
  window.__muReadWorldReady = () => ({ worldReadyMs: null, worldReadyBlocker: 'appearance' });
  const result = await visitMaps(page);
  assert.equal(result.valid, false);
  assert.equal(result.visits.length, 1);
  assert.equal(result.visits[0].worldReadyBlocker, 'appearance');
});
