import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { gzipSync } from 'node:zlib';
import type { Plugin } from 'vite';

// RaySynapse 0.1.0-alpha.14 enumerates each WGSL group as a literal URL.
// Emit one opaque, content-hashed asset per group so no server configuration
// or global fetch hook is needed. Preserve lazy requests and assetBase.
const address = /new URL\('\.\/shaders\/([\w-]+)\.json', import\.meta\.url\)/g;
const original = 'async () => (await own(url)).json()';
const packed = `async () => {
    const response = await own(url);
    if (base !== undefined) return response.json();
    const stream = response.body.pipeThrough(new DecompressionStream('gzip'));
    return new Response(stream).json();
}`;

export function rayShaders(): Plugin {
  let urls = false,
    loader = false;
  return {
    name: 'munew-ray-shaders',
    apply: 'build',
    enforce: 'pre',
    buildStart() {
      urls = loader = false;
    },
    transform(source, id) {
      if (id.endsWith('/raysynapse/dist/native.js')) {
        if (!source.includes(original)) this.error('Check the RaySynapse shader reader');
        loader = true;
        return { code: source.replace(original, packed), map: null };
      }
      if (!id.endsWith('/raysynapse/dist/shaders.js')) return;
      const code = source.replace(address, (_, name: string) => {
        const path = join(dirname(id), 'shaders', name + '.json');
        const ref = this.emitFile({
          type: 'asset',
          name: name + '.rspack',
          source: gzipSync(readFileSync(path), { level: 9 }),
        });
        urls = true;
        return 'new URL(import.meta.ROLLUP_FILE_URL_' + ref + ', import.meta.url)';
      });
      if (!urls || code.includes('./shaders/')) this.error('Check RaySynapse shader addresses');
      return { code, map: null };
    },
    buildEnd(error) {
      if (!error && urls !== loader) this.error('Incomplete RaySynapse shader bundle');
    },
  };
}
