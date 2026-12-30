// Optional real-device check. Install Playwright Core in ignored work/ only.
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { observeStartup, watchWorldReady } from './startup-network.mjs';

const dir = fileURLToPath(new URL('../work/', import.meta.url));
const { chromium } = createRequire(dir + 'package.json')('playwright-core');
const [origin = 'http://localhost:4173', tier = '0', baseline] = process.argv.slice(2);
function localURL(address) {
  const url = new URL('/offline', address);
  if (!/^https?:$/.test(url.protocol) || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))
    throw Error('Expected a local server');
  return url;
}
if (!/^[012]$/.test(tier)) throw Error('Quality must be 0, 1 or 2');
const compareStream = process.env.MU_COMPARE_STREAM === '1';
if (compareStream && baseline) throw Error('Use one local preview for the stream comparison');
const current = localURL(origin);
const old = compareStream ? localURL(origin) : baseline && localURL(baseline);
const sharedModels = process.env.MU_SHARED_MODELS === '1';
const sharedGear = process.env.MU_SHARED_GEAR === '1';
const sharedTerrain = process.env.MU_SHARED_TERRAIN === '1';
const out = dir + 'render-' + Date.now();
mkdirSync(out);
const records = [];
// Balance both backends and both versions across all four positions.
const orders = old ? [
  ['old-webgl', 'webgl', 'webgpu', 'old-webgpu'],
  ['old-webgpu', 'webgpu', 'webgl', 'old-webgl'],
  ['webgpu', 'old-webgpu', 'old-webgl', 'webgl'],
  ['webgl', 'old-webgl', 'old-webgpu', 'webgpu'],
] : [
  ['webgl', 'webgpu', 'compute'], ['webgpu', 'compute', 'webgl'], ['compute', 'webgl', 'webgpu'],
];
for (const [round, order] of orders.entries()) {
  for (const mode of order) {
    const wanted = mode === 'compute' ? 'webgpu' : mode.replace(/^old-/, '');
    const control = mode.startsWith('old-');
    const url = control ? old : current;
    url.search = '?renderer=' + wanted + (mode === 'compute' ? '&gpuBones=1&gpuBatch=1' : '');
    // Keep the same build and optional caches, changing only the scenery policy.
    if (compareStream) url.searchParams.set('streamProps', control ? '0' : '1');
    const useSharedModels = sharedModels && (compareStream || !control);
    if (useSharedModels) url.searchParams.set('sharedModels', '1');
    const useSharedGear = sharedGear && (compareStream || !control);
    if (useSharedGear) url.searchParams.set('sharedGear', '1');
    const useSharedTerrain = sharedTerrain && (compareStream || !control);
    if (useSharedTerrain) url.searchParams.set('sharedTerrain', '1');
    const browser = await chromium.launch({ channel: 'chrome', headless: false });
    try {
      const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, serviceWorkers: 'block' });
      const errors = [];
      page.on('pageerror', e => errors.push(e.message));
      page.on('console', m => {
        if (/GPUValidationError|uncaptured error|device lost|unable to compile effect/i.test(m.text()))
          errors.push(m.text().slice(0, 300));
      });
      await page.addInitScript(level => {
        localStorage.setItem('mu_options', JSON.stringify({
          lightingQuality: level, materialQuality: level, shadows: true,
          postProcessing: level > 0, msaa: level ? 2 : 0,
        }));
      }, Number(tier));
      await page.addInitScript(watchWorldReady);
      const stopStartup = observeStartup(page.context());
      // The second cumulative sample counts requests shifted past hero ready.
      const stopAfterWarm = observeStartup(page.context());
      await page.goto(url.href, { waitUntil: 'domcontentloaded' });
      const readiness = () => page.evaluate(() => window.__muReadWorldReady());
      try {
        await page.waitForFunction(() => window.__store?.isOffline && !__store.sceneLoading &&
          !__store.spritesLoading && window.__world?.playerEntity?.modelObject?.Ready,
          undefined, { timeout: 120000 });
      } catch (error) {
        const state = await readiness().catch(e => ({ probeError: e.message }));
        throw new Error(JSON.stringify({ mode, round, ...state, errors, message: error.message }), { cause: error });
      }
      const heroMs = await page.evaluate(() => performance.now());
      const readStartup = stopStartup();
      await page.waitForTimeout(old ? 4700 : 3000);
      const readAfterWarm = stopAfterWarm();
      const ready = await readiness();
      const measure = moving => page.evaluate(moving => new Promise(resolve => {
        const scene = window.__scene, engine = scene.getEngine(), canvas = engine.getRenderingCanvas();
        const info = engine._adapter?.info;
        const c = scene.activeCamera, alpha = c.alpha, radius = c.radius;
        const move = moving && scene.onBeforeRenderObservable.add(() => {
          const a = start ? (performance.now() - start) * Math.PI / 3000 : 0;
          c.alpha = alpha + 0.86 * Math.sin(a);
          c.radius = radius * (1 + 0.19 * (1 - Math.cos(a)));
        });
        const frames = [];
        let start, prev, hidden = document.hidden;
        const observer = scene.onAfterRenderObservable.add(() => {
          const now = performance.now();
          hidden ||= document.hidden;
          start ??= now;
          if (prev !== undefined) frames.push(now - prev);
          prev = now;
          const duration = now - start;
          if (duration < (moving ? 6000 : 10000)) return;
          clearTimeout(timer);
          if (move) {
            scene.onBeforeRenderObservable.remove(move);
            c.alpha = alpha;
            c.radius = radius;
          }
          scene.onAfterRenderObservable.remove(observer);
          const sorted = frames.slice().sort((a, b) => a - b);
          resolve({
            renderer: canvas.dataset.renderer, hidden,
            device: engine.isWebGPU ? [info?.vendor, info?.architecture, info?.description].join(' ')
              : engine.getGlInfo().renderer,
            software: info?.isFallbackAdapter || engine._adapter?.isFallbackAdapter || false,
            size: [engine.getRenderWidth(), engine.getRenderHeight()],
            fps: frames.length * 1000 / duration, p95: sorted[Math.ceil(frames.length * .95) - 1],
            poses: canvas.gpuBones, grass: window.__muGrassGpu, frames,
          });
        });
        const timer = setTimeout(() => resolve({ timeout: true }), 30000);
      }), moving);
      const sample = await measure(false);
      const sweep = old && !sample.timeout ? await measure(true) : undefined;
      const { frames, ...summary } = sample;
      const valid = Number.isFinite(ready.worldReadyMs) && !sweep?.timeout && !sweep?.hidden &&
        !errors.length && !sample.hidden && sample.renderer === wanted && !sample.software &&
        !/swiftshader|llvmpipe|software/i.test(sample.device) &&
        (mode !== 'compute' || (sample.poses?.dispatches > 0 && sample.grass?.dispatches > 0 &&
          !sample.poses.failed && !sample.grass.failed));
      const startup = await readStartup();
      const row = {
        tier, round, mode, browser: browser.version(), valid, heroMs, ...ready,
        streamProps: compareStream ? !control : undefined,
        sharedModels: useSharedModels, sharedTerrain: useSharedTerrain, sharedGear: useSharedGear,
        startup, afterWarm: await readAfterWarm(), ...summary, errors,
      };
      console.log(row, sweep?.fps);
      if (!valid) process.exitCode = 1;
      records.push({ ...row, frames, sweep });
      writeFileSync(out + '/runs.json', JSON.stringify(records, null, 2));
      await page.screenshot({ path: out + '/' + round + '-' + mode + '.png' });
    } finally {
      await browser.close();
    }
  }
}
console.log(out);
