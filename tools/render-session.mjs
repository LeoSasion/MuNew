// Optional local preview measurements. Warm runs include both browser caches
// and the controlled service worker. Neither is evidence of a network saving.
export function frameStats(frames) {
  const sorted = frames.slice().sort((a, b) => a - b);
  const p = q => sorted[Math.ceil(sorted.length * q) - 1] ?? null;
  return { p95: p(.95), p99: p(.99), over50ms: frames.filter(ms => ms > 50).length };
}

export async function primeSession(page, url) {
  await page.goto(url, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__muReady(), undefined, { timeout: 120000 });
  const loading = page.evaluate(async () => {
    if (!window.__muBench) throw Error('Build the local preview with VITE_MU_BENCH=1');
    const { assetDownload: store, ensureCacheWorker, loadAssetsIndex, startDownload } =
      await window.__muBench.downloads();
    if (!await ensureCacheWorker() || !await loadAssetsIndex() || !store.supportsProfiles)
      throw Error('The session check needs a service worker and a built S6 index');
    store.setProfile('quick');
    await startDownload();
    if (!store.done || store.error || !store.expected || !store.cached.has('core'))
      throw Error(store.error || 'Incomplete quick download');
    const cache = await caches.open('mu-assets-v1');
    return { profile: store.profile, entries: (await cache.keys()).length, plannedBytes: store.expected };
  });
  let timer, prime;
  try {
    prime = await Promise.race([loading, new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error('Quick download timed out')), 300000);
    })]);
  } finally {
    clearTimeout(timer);
  }
  if (prime.profile !== 'quick' || !prime.entries) throw Error('Missing quick cache');
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
  return prime;
}

// Report counts after a fixed settling period on every visit. Compare visits
// to the same map; counts include reusable pools and are not GPU byte usage.
export async function visitMaps(page) {
  const visits = [];
  const route = [3, 2, 0, 3, 2, 0];
  for (const map of route) {
    const start = await page.evaluate(target => {
      if (!window.__store.isOffline || document.hidden || !navigator.serviceWorker.controller)
        throw Error('Expected a visible offline preview controlled by the worker');
      window.__muRestart(target);
      const now = performance.now();
      window.__muBench.warp(target);
      return now;
    }, map);
    const ready = await waitForWorld(page);
    if (ready.worldReadyMs === null) {
      visits.push({ map, ...ready });
      break;
    }
    await page.waitForTimeout(2000);
    const counts = await page.evaluate(() => {
      const scene = window.__scene;
      return {
        actual: window.__world.mapIndex, hidden: document.hidden, loading: window.__store.sceneLoading,
        meshes: scene.meshes.length, materials: scene.materials.length, textures: scene.textures.length,
        geometry: scene.geometries.length, jsHeap: performance.memory?.usedJSHeapSize,
      };
    });
    visits.push({ map, readyMs: ready.worldReadyMs - start, ...counts });
  }
  return { visits, valid: visits.length === route.length && visits.every(v =>
    v.actual === v.map && !v.hidden && !v.loading && v.readyMs >= 0) };
}

export async function waitForWorld(page) {
  try {
    await page.waitForFunction(() => window.__muReady(), undefined, { timeout: 60000 });
  } catch (e) {
    if (e.name !== 'TimeoutError') throw e;
  }
  return page.evaluate(() => window.__muReadWorldReady());
}
