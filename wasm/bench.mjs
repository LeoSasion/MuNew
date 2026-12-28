// Node 24+, after prepare.py. Deterministic mixed-size inputs, no game assets.
// Optional first argument: path to the unpatched tilePack.ts for a third arm.
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { packLayers } from '../runtime/client/src/common/terrain/tilePack.ts';
import { upscale128 } from '../runtime/client/src/common/terrain/upscale128.ts';

let seed = 42;
const tiles = Array.from({length: 9}, (_, index) => {
  const width = index % 3 ? 128 : 256;
  const data = new Uint8ClampedArray(width ** 2 * 4);
  for (let i = 0; i < data.length; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    data[i] = seed >>> 24;
  }
  return {width, height: width, data};
});
const base = process.argv[2] && (await import(pathToFileURL(resolve(process.argv[2])))).packLayers;
if (!upscale128(tiles[1].data, true)) throw new Error('Wasm unavailable');

for (const linear of [false, true]) {
  const cases = {
    ...(base && {original: () => base(tiles, 256, linear)}),
    tsCopy: () => packLayers(tiles, 256, linear),
    rustCopy: () => packLayers(tiles, 256, linear, upscale128),
  };
  const expected = Buffer.from((base || packLayers)(tiles, 256, linear));
  const order = Object.keys(cases);
  const timings = Object.fromEntries(order.map(k => [k, []]));
  for (let round = -6; round < 42; round++) {
    for (const key of order) {
      const start = performance.now();
      const output = cases[key]();
      const elapsed = performance.now() - start;
      if (!expected.equals(output)) throw new Error('Pixel mismatch in ' + key);
      if (round >= 0) timings[key].push(elapsed);
    }
    order.push(order.shift());
  }
  for (const [key, ms] of Object.entries(timings)) {
    ms.sort((a, b) => a - b);
    console.log(JSON.stringify({
      linear, key, n: ms.length, medianMs: (ms[20] + ms[21]) / 2, p95Ms: ms[39]
    }));
  }
}
