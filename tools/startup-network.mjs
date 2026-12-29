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
  const completed = [];
  for (const [request, state] of requests) {
    const stats = byCategory[category(request)] ??= counters();
    stats.requests++;
    stats[state]++;
    if (state === 'finished') completed.push([request, stats]);
  }
  // Response bytes reported by Chrome, excluding requests and TLS. A cache
  // hit can report a negative body offset by reconstructed response headers.
  // Do not replace a zero transfer with the decoded or Content-Length size.
  async function measure([request, stats]) {
    const sizes = await request.sizes().catch(() => null);
    const body = sizes?.responseBodySize, headers = sizes?.responseHeadersSize;
    if (!Number.isSafeInteger(body) || !Number.isSafeInteger(headers) || headers < 0)
      stats.unknownSize++;
    else if (headers + body === 0) stats.zeroTransfer++;
    else if (body < 0) stats.unknownSize++;
    else {
      stats.encodedBodyBytes += body;
      stats.estimatedTransferBytes += headers + body;
    }
  }
  for (let i = 0; i < completed.length; i += 32)
    await Promise.all(completed.slice(i, i + 32).map(measure));
  const totals = counters();
  for (const group of Object.values(byCategory))
    for (const key of Object.keys(totals)) totals[key] += group[key];
  return { ...totals, byCategory };
}
