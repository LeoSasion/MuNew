// Serialized verbatim by Playwright. Observe the first rendered offline world
// frame independently of the historical hero poll. This does not send input
// or measure the compositor's presentation time.
export function watchWorldReady() {
  if (window !== window.top) return;
  let scene, observer, frame, target, worldReadyMs = null;
  function blocker() {
    const { __store: store, __world: world } = window;
    if (!scene || scene !== window.__scene || scene.isDisposed || !scene.activeCamera) return 'scene';
    // UIState.World is 5 in the pinned client. Index 0 is a valid world.
    if (!store?.isOffline || store.uiState !== 5) return 'world-page';
    if (!world?.terrain || world.scene !== scene || !Number.isInteger(world.mapIndex)) return 'terrain';
    if (target !== undefined && world.mapIndex !== target) return 'target-map';
    const hero = world.playerEntity;
    if (hero?.worldIndex !== world.mapIndex) return 'player-map';
    const model = hero.modelObject;
    if (model?.LoadFailed) return 'model-failed';
    if (!model?.Ready) return 'model';
    if (model.PartsPending !== 0 || hero.charAppearance?.changed !== false) return 'appearance';
    if (store.sceneLoading || store.spritesLoading || store.isLoading ||
        document.querySelector('.loading-screen')) return 'loading-screen';
    const canvas = scene.getEngine().getRenderingCanvas();
    if (document.hidden || !canvas?.isConnected || !canvas.clientWidth || !canvas.clientHeight ||
        canvas.checkVisibility?.({ opacityProperty: true, visibilityProperty: true }) === false) return 'hidden';
    return null;
  }
  function stop() {
    if (frame !== undefined) cancelAnimationFrame(frame);
    if (observer) scene.onAfterRenderObservable.remove(observer);
    frame = observer = undefined;
  }
  function attach() {
    scene = window.__scene;
    if (!scene?.onAfterRenderObservable) {
      frame = requestAnimationFrame(attach);
      return;
    }
    observer = scene.onAfterRenderObservable.add(() => {
      if (worldReadyMs !== null || blocker()) return;
      worldReadyMs = performance.now();
      stop();
    });
  }
  window.__muReady = () => worldReadyMs !== null;
  window.__muRestart = map => {
    stop();
    target = map;
    worldReadyMs = null;
    attach();
  };
  window.__muReadWorldReady = () => {
    stop();
    return { worldReadyMs, worldReadyBlocker: worldReadyMs === null ? blocker() ?? 'no-render' : null };
  };
  attach();
}

// Paths identify MU assets even for fetch() requests with no image/model type.
function category(request) {
  const path = new URL(request.url()).pathname.toLowerCase().replace(/\.(gz|br)$/, '');
  if (request.resourceType() === 'document') return 'document';
  if (/\/(munew-sprites|interface)\/|\/mini_map\.ozt$/.test(path)) return 'ui';
  if (/\/munew-(?:models|gear)\//.test(path) || /\.(glb|gltf|rig)$/.test(path)) return 'models';
  if (/\/munew-terrain\//.test(path) || /\.(ozj|ozt|jpg|jpeg|png|webp|ktx2|dds|tga|avif)$/.test(path)) return 'textures';
  if (/\.(js|mjs|ts|wasm|css)$/.test(path) || request.resourceType() === 'script') return 'code';
  if (/\.(ogg|mp3|wav|m4a)$/.test(path)) return 'audio';
  return 'other';
}

function counters() {
  return { requests: 0, finished: 0, pending: 0, failed: 0, unknownSize: 0,
    zeroTransfer: 0, encodedBodyBytes: 0, estimatedTransferBytes: 0 };
}

// Context events avoid the document Resource Timing buffer limit. Freeze at
// the observed ready marker, then query sizes only after frame sampling.
export function observeStartup(context) {
  const requests = new Map();
  function start(request) {
    if (/^https?:/i.test(request.url())) requests.set(request, 'pending');
  }
  function finish(request) {
    if (requests.has(request)) requests.set(request, 'finished');
  }
  function fail(request) {
    if (requests.has(request)) requests.set(request, 'failed');
  }
  context.on('request', start);
  context.on('requestfinished', finish);
  context.on('requestfailed', fail);
  return () => {
    context.off('request', start);
    context.off('requestfinished', finish);
    context.off('requestfailed', fail);
    return () => summarize(requests);
  };
}

async function summarize(requests) {
  const byCategory = {};
  const buildFiles = [];
  let navigationStart;
  const completed = [];
  for (const [request, state] of requests) {
    const group = category(request);
    const stats = byCategory[group] ??= counters();
    stats.requests++;
    stats[state]++;
    let file;
    if (group === 'document') navigationStart ??= request.timing?.().startTime;
    if (group === 'code') {
      // Keep each Vite request, including duplicate or failed preload hits.
      // Omit query strings and server details from the trace.
      const match = /\/assets\/([\w.-]+\.(?:m?js|css))$/.exec(new URL(request.url()).pathname);
      if (match) {
        const offset = request.timing?.().startTime - navigationStart;
        file = { name: match[1], state, startMs: Number.isFinite(offset) ? offset : null,
          encodedBodyBytes: null };
        buildFiles.push(file);
      }
    }
    if (state === 'finished') completed.push([request, stats, file]);
  }
  // Response bytes reported by Chrome, excluding requests and TLS. A cache
  // hit can report a negative body offset by reconstructed response headers.
  // Do not replace a zero transfer with the decoded or Content-Length size.
  async function measure([request, stats, file]) {
    const sizes = await request.sizes().catch(() => null);
    const body = sizes?.responseBodySize, headers = sizes?.responseHeadersSize;
    if (!Number.isSafeInteger(body) || !Number.isSafeInteger(headers) || headers < 0)
      stats.unknownSize++;
    else if (headers + body === 0) {
      stats.zeroTransfer++;
      if (file) file.encodedBodyBytes = 0;
    }
    else if (body < 0) stats.unknownSize++;
    else {
      if (file) file.encodedBodyBytes = body;
      stats.encodedBodyBytes += body;
      stats.estimatedTransferBytes += headers + body;
    }
  }
  for (let i = 0; i < completed.length; i += 32)
    await Promise.all(completed.slice(i, i + 32).map(measure));
  const totals = counters();
  for (const group of Object.values(byCategory))
    for (const key of Object.keys(totals)) totals[key] += group[key];
  return { ...totals, byCategory, buildFiles };
}
