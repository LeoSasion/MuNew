import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { observeStartup, watchWorldReady } from './startup-network.mjs';

function request(path, body = 100, headers = 25, type = 'fetch') {
  return {
    url: () => new URL(path, 'http://localhost:4173').href,
    resourceType: () => type,
    sizes: async () => ({ responseBodySize: body, responseHeadersSize: headers }),
  };
}

function complete(context, r) {
  context.emit('request', r);
  context.emit('requestfinished', r);
}

function readyFixture() {
  let now = 0;
  const renders = new Set(), raf = new Set();
  const canvas = { isConnected: true, clientWidth: 1280, clientHeight: 800, checkVisibility: () => true };
  const scene = {
    getEngine: () => ({ getRenderingCanvas: () => canvas }),
    activeCamera: {},
    onAfterRenderObservable: {
      add(fn) { renders.add(fn); return fn; },
      remove(fn) { renders.delete(fn); },
    },
  };
  const hero = {
    worldIndex: 0, modelObject: { Ready: true, PartsPending: 0 }, charAppearance: { changed: false },
  };
  const world = { mapIndex: 0, terrain: {}, playerEntity: hero, scene };
  const store = { isOffline: true, uiState: 5, isLoading: false, spritesLoading: false, sceneLoading: false };
  const window = { __store: store, __world: world };
  window.top = window;
  const document = { hidden: false, querySelector: selector => selector === '.loading-screen' && document.overlay };
  // A fresh realm catches accidental references to module-level helpers.
  runInNewContext('(' + watchWorldReady.toString() + ')()', {
    window, document, performance: { now: () => now },
    requestAnimationFrame(fn) { raf.add(fn); return fn; },
    cancelAnimationFrame(fn) { raf.delete(fn); },
  });
  const attach = () => {
    window.__scene = scene;
    for (const fn of [...raf]) { raf.delete(fn); fn(); }
  };
  const render = time => { now = time; for (const fn of renders) fn(); };
  return { window, attach, render, read: window.__muReadWorldReady, raf, renders, document, canvas, world, hero, store };
}

test('records the first visible dressed frame, even before the host polls, and detaches', () => {
  const { attach, render, read, raf, renders, hero, document } = readyFixture();
  assert.equal(raf.size, 1);
  attach();
  hero.modelObject.PartsPending = 1;
  render(50);
  hero.modelObject.PartsPending = 0;
  document.overlay = true;
  render(60);
  document.overlay = false;
  render(70);
  assert.equal(renders.size + raf.size, 0);
  document.hidden = true;
  render(100);
  assert.deepEqual({ ...read() }, { worldReadyMs: 70, worldReadyBlocker: null });
});

test('reports unfinished world gates at the warm cutoff without waiting for another frame', () => {
  const cases = [
    ['scene', f => { f.world.scene.activeCamera = null; }],
    ['world-page', f => { f.store.uiState = 4; }],
    ['terrain', f => { f.world.terrain = null; }],
    ['player-map', f => { f.hero.worldIndex = 1; }],
    ['model-failed', f => { f.hero.modelObject.LoadFailed = true; }],
    ['model', f => { f.hero.modelObject.Ready = false; }],
    ['appearance', f => { f.hero.charAppearance.changed = true; }],
    ['appearance', f => { f.hero.modelObject.PartsPending = 2; }],
    ['loading-screen', f => { f.store.isLoading = true; }],
    ['loading-screen', f => { f.store.spritesLoading = true; }],
    ['loading-screen', f => { f.store.sceneLoading = true; }],
    ['loading-screen', f => { f.document.overlay = true; }],
    ['hidden', f => { f.document.hidden = true; }],
    ['hidden', f => { f.canvas.checkVisibility = () => false; }],
    ['hidden', f => { f.canvas.clientWidth = 0; }],
  ];
  for (const [reason, block] of cases) {
    const f = readyFixture();
    f.attach();
    block(f);
    f.render(12);
    assert.deepEqual({ ...f.read() }, { worldReadyMs: null, worldReadyBlocker: reason });
    assert.equal(f.renders.size + f.raf.size, 0);
  }
  const early = readyFixture();
  assert.equal(early.read().worldReadyBlocker, 'scene');
  assert.equal(early.raf.size, 0);
  const idle = readyFixture();
  idle.attach();
  assert.equal(idle.read().worldReadyBlocker, 'no-render');
});

test('hero and warm counters freeze independently and include requests spanning both markers', async () => {
  const context = new EventEmitter();
  const hero = observeStartup(context), warm = observeStartup(context);
  complete(context, request('/client.js', 50));
  const model = request('/Player/Helm.glb', 1000);
  context.emit('request', model);
  const first = hero();
  context.emit('requestfinished', model);
  complete(context, request('/Interface/icon.webp', 200));
  const second = warm();
  complete(context, request('/late.png', 100));
  const a = await first(), b = await second();
  assert.deepEqual([a.requests, a.pending, a.encodedBodyBytes], [2, 1, 50]);
  assert.deepEqual([b.requests, b.pending, b.encodedBodyBytes], [3, 0, 1250]);
  assert.deepEqual(context.eventNames(), []);
});

test('freezes at ready, skips non-HTTP URLs and defers size lookup until after sampling', async () => {
  const context = new EventEmitter();
  const stop = observeStartup(context);
  const document = request('/offline', 200, 30, 'document');
  let reads = 0;
  const sizes = document.sizes;
  document.sizes = async () => { reads++; return sizes(); };
  complete(context, document);
  complete(context, request('blob:http://localhost/1'));
  complete(context, request('data:image/png;base64,AA=='));
  const pending = request('/Player/player-v1.rig');
  const failed = request('/map.ktx2');
  context.emit('request', pending);
  context.emit('request', failed);
  context.emit('requestfailed', failed);
  const read = stop();
  assert.deepEqual(context.eventNames(), []);
  context.emit('requestfinished', pending);
  complete(context, request('/after.js'));
  assert.equal(reads, 0);
  const result = await read();
  assert.equal(reads, 1);
  assert.equal(result.requests, 3);
  assert.equal(result.finished, 1);
  assert.equal(result.byCategory.models.pending, 1);
  assert.equal(result.byCategory.textures.failed, 1);
  assert.equal(result.byCategory.document.estimatedTransferBytes, 230);
  assert.equal(result.encodedBodyBytes, 200);
  assert.equal(result.estimatedTransferBytes, 230);
});

test('counts repeated requests beyond the default Resource Timing limit and isolates cache hits', async () => {
  const context = new EventEmitter();
  const stop = observeStartup(context);
  for (let i = 0; i < 300; ++i) complete(context, request('/asset.GLB.gz?v=7'));
  complete(context, request('/asset.GLB.gz?v=7', -25));
  complete(context, request('/munew-sprites/a.webp', 0, 0));
  complete(context, request('/Data/Interface/a.OZT'));
  complete(context, request('/Data/World2/mini_map.OZT'));
  complete(context, request('/worker.wasm.br'));
  complete(context, request('/Data/Monster/face.OZJ'));
  const result = await stop()();
  assert.equal(result.requests, 306);
  assert.equal(result.finished, 306);
  assert.equal(result.zeroTransfer, 2);
  assert.equal(result.byCategory.models.requests, 301);
  assert.equal(result.byCategory.models.encodedBodyBytes, 30000);
  assert.equal(result.byCategory.ui.estimatedTransferBytes, 250);
  assert.equal(result.byCategory.code.requests, 1);
  assert.equal(result.byCategory.textures.requests, 1);
  assert.equal(result.estimatedTransferBytes, 304 * 125);
});

test('unavailable sizes are flagged without dropping the other responses', async () => {
  const context = new EventEmitter();
  const stop = observeStartup(context);
  complete(context, { ...request('/x'), sizes: async () => { throw Error('unavailable'); } });
  complete(context, request('/y', -1));
  complete(context, request('/z', NaN));
  complete(context, request('/ok'));
  const result = await stop()();
  assert.equal(result.finished, 4);
  assert.equal(result.unknownSize, 3);
  assert.equal(result.estimatedTransferBytes, 125);
});

test('keeps model catalogs, shared images and model bodies in the model budget', async () => {
  const context = new EventEmitter();
  const stop = observeStartup(context);
  for (const file of ['Object1.json', 'a.bin', 'b.img']) complete(context, request('/munew-models/' + file));
  assert.equal((await stop()()).byCategory.models.encodedBodyBytes, 300);
});

test('counts compressed terrain and its indexes in the texture budget', async () => {
  const context = new EventEmitter();
  const stop = observeStartup(context);
  for (const file of ['World1.json', 'a.bin']) complete(context, request('/munew-terrain/' + file));
  assert.equal((await stop()()).byCategory.textures.encodedBodyBytes, 200);
});

test('counts equipment sets and their indexes in the model budget', async () => {
  const context = new EventEmitter();
  const stop = observeStartup(context);
  for (const file of ['Class.json', 'a.bin']) complete(context, request('/munew-gear/' + file));
  assert.equal((await stop()()).byCategory.models.encodedBodyBytes, 200);
});

test('reports Vite script and style starts from navigation, including duplicates and failed requests', async () => {
  const context = new EventEmitter();
  const stop = observeStartup(context);
  const at = (startTime, req) => ({ ...req, timing: () => ({ startTime }) });
  complete(context, at(900, request('/offline', 250, 25, 'document')));
  const path = '/client/assets/boot-Q2_k-2.js?v=not-logged';
  complete(context, at(931, request(path, 500)));
  complete(context, at(941, request(path, -25)));
  complete(context, request('/assets/base.css', 90));
  complete(context, request('/js/unrelated.js', 10));
  const failed = at(953, request('/assets/bjs-wgsl-a2.js'));
  context.emit('request', failed);
  context.emit('requestfailed', failed);
  context.emit('request', at(963, request('/assets/world-23.js')));
  const result = await stop()();
  assert.deepEqual(result.buildFiles, [
    { name: 'boot-Q2_k-2.js', state: 'finished', startMs: 31, encodedBodyBytes: 500 },
    { name: 'boot-Q2_k-2.js', state: 'finished', startMs: 41, encodedBodyBytes: 0 },
    { name: 'base.css', state: 'finished', startMs: null, encodedBodyBytes: 90 },
    { name: 'bjs-wgsl-a2.js', state: 'failed', startMs: 53, encodedBodyBytes: null },
    { name: 'world-23.js', state: 'pending', startMs: 63, encodedBodyBytes: null },
  ]);
  assert.equal(result.byCategory.code.encodedBodyBytes, 600);
});

test('a new warp waits for the requested map and the matching dressed hero', () => {
  const { window, attach, render, read, renders, hero, world } = readyFixture();
  attach();
  render(1);
  assert.equal(window.__muReady(), true);
  window.__muRestart(3);
  render(2);
  assert.equal(window.__muReady(), false);
  assert.equal(read().worldReadyBlocker, 'target-map');
  window.__muRestart(2);
  window.__muRestart(3);
  assert.equal(renders.size, 1);
  world.mapIndex = 3;
  render(3);
  assert.equal(window.__muReady(), false);
  hero.worldIndex = 3;
  render(4);
  assert.equal(window.__muReady(), true);
  assert.equal(read().worldReadyMs, 4);
  assert.equal(renders.size, 0);
});
