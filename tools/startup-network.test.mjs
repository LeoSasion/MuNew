import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { observeStartup } from './startup-network.mjs';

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
