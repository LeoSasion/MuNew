// Freeze the actual offline client, close Chromium to free memory, then
// render exactly those meshes, textures, lights and camera matrices on Dawn.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { mkdirSync, writeFileSync } from 'node:fs';
import { readFrame, renderOffscreen } from './lorencia-offscreen.mjs';

const views = {
  street: { target: [219.45, 2.65, 24.5], yaw: -1.42, pitch: 29, radius: 10.3, fov: 43 },
  lane: { target: [219.5, 2.68, 24.5], yaw: 1.35, pitch: 19, radius: 8.4, fov: 45 },
  drifts: { target: [235.5, 2.8, 31.5], yaw: 1.12, pitch: 26, radius: 12, fov: 46 },
  ice: { target: [181, 1.78, 15], yaw: -0.74, pitch: 37, radius: 12, fov: 46 },
};
const name = process.argv[2] ?? 'lane';
assert(Object.hasOwn(views, name), 'Select street, lane, drifts or ice');
const url = new URL(
  '/offline?map=devias&renderer=webgl&ray=legacy',
  process.argv[3] ?? 'http://127.0.0.1:5173'
);
assert(
  ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) && /^https?:$/.test(url.protocol)
);
const work = fileURLToPath(new URL('../work/', import.meta.url));
const { chromium } = createRequire(work + 'package.json')('playwright-core');
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.CHROME_PATH,
  args: [
    '--mute-audio',
    ...(process.env.MU_SWIFTSHADER === '1'
      ? [
          '--enable-unsafe-swiftshader',
          '--use-gl=angle',
          '--use-angle=swiftshader',
          '--disable-gpu-watchdog',
        ]
      : []),
  ],
});
let frame;
const view = { map: 2, ...views[name] };
try {
  const page = await browser.newPage({
    viewport: { width: 960, height: 540 },
    deviceScaleFactor: 1,
  });
  await page.goto(url.href, { waitUntil: 'domcontentloaded', timeout: 120000 });
  await page.waitForFunction(
    () =>
      window.__store?.isOffline &&
      !__store.sceneLoading &&
      !__store.spritesLoading &&
      __world.mapIndex === 2 &&
      __world.playerEntity?.modelObject?.Ready &&
      __scene.meshes.length > 250,
    null,
    { polling: 500, timeout: 300000 }
  );
  await page.evaluate(async () => {
    for (let i = 0; i < 9; i++) await new Promise((r) => requestAnimationFrame(r));
  });
  frame = await readFrame(page, view);
  assert(frame.shot.draws.some((d) => d.name === 'Devias' && d.paving?.normal));
  assert(frame.shot.winterLamps?.length);
} finally {
  await browser.close();
}
const { files, projection, features, weather } = await renderOffscreen(frame, 2);
const dir = work + 'devias-' + name + '-' + Date.now() + '/';
mkdirSync(dir, { recursive: true });
writeFileSync(dir + 'original.png', files[0]);
writeFileSync(dir + 'winter.png', files[1]);
writeFileSync(
  dir + 'capture.json',
  JSON.stringify({ view, projection, features, weather }, null, 2)
);
console.log(dir, projection);
