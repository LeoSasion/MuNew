import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import { gunzipSync } from 'node:zlib';
import type { Rollup } from 'vite';
import { expect, it } from 'vitest';
import { rayShaders } from './rayShaders';

const root = dirname(createRequire(import.meta.url).resolve('raysynapse'));

it('packs every shipped shader URL losslessly, leaving custom assetBase and dev intact', () => {
  const plugin = rayShaders();
  expect(plugin.apply).toBe('build');
  const ids = new Set<string>();
  const transform = plugin.transform;
  if (typeof transform !== 'function') throw Error('Missing shader transform');
  const context = {
    emitFile(asset: Rollup.EmittedAsset) {
      const name = asset.name!;
      if (typeof asset.source === 'string' || !asset.source)
        throw Error('Expected compressed bytes');
      const json = name.replace(/\.rspack$/, '.json');
      const src = readFileSync(join(root, 'shaders', json));
      if (!gunzipSync(asset.source).equals(src)) throw Error(name);
      ids.add(name);
      return String(ids.size);
    },
    error(message: string) {
      throw Error(message);
    },
  } as unknown as Rollup.TransformPluginContext;
  const load = (file: string) => {
    const path = join(root, file);
    return transform.call(context, readFileSync(path, 'utf8'), path.replace(/\\/g, '/'));
  };
  expect(load('shaders.js')).toMatchObject({ code: expect.stringContaining('ROLLUP_FILE_URL_') });
  expect(ids.size).toBe(98);
  expect(load('native.js')).toMatchObject({
    code: expect.stringContaining('if (base !== undefined) return response.json()'),
  });
  expect(load('camera.js')).toBeUndefined();
  expect(() => transform.call(context, '', '/raysynapse/dist/native.js')).toThrow(/reader/);
});
