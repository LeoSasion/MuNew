// Compare one frozen offline shot. Playwright is kept outside the game build.
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';

const work = fileURLToPath(new URL('../work/', import.meta.url));
const { chromium } = createRequire(work + 'package.json')('playwright-core');
const url = new URL(
  '/offline?renderer=webgl&ray=lorencia',
  process.argv[2] ?? 'http://127.0.0.1:5173'
);
assert(
  ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) && /^https?:$/.test(url.protocol)
);
const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH,
  headless: process.env.HEADLESS === '1',
  args: [
    '--mute-audio',
    ...(process.env.MU_SWIFTSHADER === '1'
      ? [
          '--enable-features=Vulkan',
          '--disable-vulkan-surface',
          '--use-vulkan=swiftshader',
          '--disable-gpu-watchdog',
          '--enable-unsafe-webgpu',
          '--enable-unsafe-swiftshader',
          '--ignore-gpu-blocklist',
          '--use-gl=angle',
          '--use-angle=swiftshader',
        ]
      : []),
  ],
});
try {
  const page = await browser.newPage({
    viewport: { width: 1280, height: 720 },
    deviceScaleFactor: 1,
  });
  const results = [];
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.text().startsWith('[Lorencia]')) errors.push(m.text());
  });
  // Read the live preset, then start a fresh offline session with these settings.
  await page.goto(url.href, { waitUntil: 'domcontentloaded', timeout: 120000 });
  const options = await page.evaluate(async () => {
    const { FIDELITY } = await import('/src/ui/components/optionsWindow/qualityProfiles.ts');
    localStorage.setItem('mu_options', JSON.stringify(FIDELITY));
    return FIDELITY;
  });
  const live = process.env.MU_LIVE === '1';
  if (live) {
    url.searchParams.delete('ray');
    await page.goto(url.href, { waitUntil: 'domcontentloaded', timeout: 120000 });
  } else await page.reload({ waitUntil: 'domcontentloaded', timeout: 120000 });
  await page.waitForFunction(
    () =>
      window.__store?.isOffline &&
      !__store.sceneLoading &&
      !__store.spritesLoading &&
      window.__world?.mapIndex === 0 &&
      __world.playerEntity?.modelObject?.Ready &&
      __scene.meshes.length > 500,
    null,
    { timeout: 420000, polling: 600 }
  );
  await page.evaluate(async () => {
    for (let i = 0; i < 6; i++) await new Promise((resolve) => requestAnimationFrame(resolve));
  });
  if (live) {
    // A fallback still draws a valid game. Require the new canvas to be
    // active across multiple frames, not just a non-blank screenshot.
    const state = () => page.evaluate(() => __scene.getEngine().getRenderingCanvas().dataset.ray);
    await page.waitForFunction(
      () =>
        ['active', 'failed', 'cancelled'].includes(
          __scene.getEngine().getRenderingCanvas().dataset.ray
        ) || !navigator.gpu,
      null,
      { timeout: 900000, polling: 500 }
    );
    assert.equal(
      await state(),
      'active',
      'RaySynapse did not take over the scene. Check GPU support and console.'
    );
    const dir = work + 'lorencia-live-' + Date.now() + '/';
    mkdirSync(dir, { recursive: true });
    for (const i of [0, 1]) {
      await page.evaluate(async () => {
        for (let i = 0; i < 12; i++) await new Promise((resolve) => requestAnimationFrame(resolve));
      });
      assert.equal(await state(), 'active');
      const layer = page.locator('#lorencia-live');
      assert.equal(await layer.isVisible(), true);
      const file = await page.screenshot({ path: dir + 'live-' + i + '.png', timeout: 90000 });
      results.push(createHash('sha256').update(file).digest('hex'));
    }
    assert.notEqual(results[0], results[1], 'No time variation in the live scene');
    assert.deepEqual(errors, []);
    console.log(dir);
  } else {
    const offscreen = process.env.MU_OFFSCREEN === '1';
    let shot,
      files = [],
      projection,
      features;
    if (offscreen) {
      const { readFrame, renderOffscreen } = await import('./lorencia-offscreen.mjs');
      const frame = await readFrame(page);
      await browser.close();
      const { draws, position, direction, fov, width, height, omitted } = frame.shot;
      shot = { draws: draws.length, position, direction, fov, width, height, omitted };
      console.log('Rendering frozen camera', shot);
      ({ files, projection, features } = await renderOffscreen(frame));
    } else {
      const panel = page.locator('#lorencia-comparison');
      const btn = panel.getByRole('button', { name: '酒馆固定机位' });
      await btn.click({ timeout: 120000 });
      await page.waitForFunction(
        () =>
          ['ready', 'error'].includes(
            document.querySelector('#lorencia-comparison')?.dataset.state
          ),
        null,
        { timeout: 1800000, polling: 500 }
      );
      const state = await panel.getAttribute('data-state');
      assert.equal(state, 'ready', await panel.locator('output').textContent());
      shot = JSON.parse(await panel.getAttribute('data-capture'));
      features = JSON.parse((await panel.getAttribute('data-features')) || 'null');
      for (let index = 0; index < 4; index++) {
        await page.keyboard.press(String(index + 1));
        const encoded = await panel.locator('img').getAttribute('src');
        assert(encoded?.startsWith('data:image/png;base64,'));
        const file = Buffer.from(encoded.slice(encoded.indexOf(',') + 1), 'base64');
        files.push(file);
      }
      await page.keyboard.press('Escape');
      assert.equal(await panel.getAttribute('data-state'), 'idle');
    }
    const dir = work + 'lorencia-' + Date.now() + '/';
    mkdirSync(dir, { recursive: true });
    for (const [index, name] of [
      'Babylon',
      'RaySynapse-Basic',
      'RaySynapse-Dusk',
      'RaySynapse-Ember',
    ].entries()) {
      const file = files[index];
      assert.equal(file.readUInt32BE(16), shot.width);
      assert.equal(file.readUInt32BE(20), shot.height);
      const hash = createHash('sha256').update(file).digest('hex');
      assert(!results.some((r) => r.hash === hash));
      results.push({ name, hash });
      writeFileSync(dir + 'Lorencia-' + name + '.png', file);
    }
    writeFileSync(
      dir + 'capture.json',
      JSON.stringify({ shot, options, results, errors, offscreen, projection, features }, null, 2)
    );
    console.log(dir);
    assert.deepEqual(errors, []);
  }
} finally {
  if (browser.isConnected()) await browser.close();
}
