import type { HtmlTagDescriptor, IndexHtmlTransformContext, Plugin, Rollup } from 'vite';

const wgsl = /\/@babylonjs\/core\/ShadersWGSL\//;
const gpu = /\/(WebGPU\/|webgpuEngine\.|thinWebGPUEngine\.|computeShaderParticleSystem\.)/;

// Rollup calls manualChunks once per module, before assigning dependencies.
// Only isolate shader registrations that no static path needs outside the
// WebGPU backend. A shared include must not pull the entire group into WebGL.
type Graph = Pick<Rollup.PluginContext, 'getModuleInfo' | 'getModuleIds'>;

function gpuOnly(id: string, graph: Graph) {
  const seen = new Set([id]);
  for (const current of seen) {
    const info = graph.getModuleInfo(current);
    if (!info || info.isEntry) return false;
    for (const parent of info.importers) {
      if (!wgsl.test(parent) && !gpu.test(parent) &&
          !parent.endsWith('/src/libs/babylon/webgpu.ts')) return false;
      seen.add(parent);
    }
  }
  return true;
}

const packets = /\/src\/common\/packets\/(ServerToClient|ClientToServer|ConnectServer)Packets\.ts$/;
const early = new WeakMap<Graph, Map<string, string>>();

// Rollup 4.44 and 4.63 allocate implicit manual dependencies in different
// orders. Never let boot claim i18n, the Vite preload helper or packet
// utilities: the shell and both version modules must run before boot.
function earlyChunks(graph: Graph) {
  const names = new Map<string, string>();
  const roots = { shell: new Set<string>(), packets: new Set<string>() };
  for (const id of graph.getModuleIds()) {
    if (id.endsWith('/index.html') || id.endsWith('/src/main.tsx')) roots.shell.add(id);
    if (packets.test(id) || id.endsWith('/src/version/contract.ts')) roots.packets.add(id);
  }
  for (const [name, ids] of Object.entries(roots)) {
    for (const id of ids) {
      if (names.has(id)) continue;
      const info = graph.getModuleInfo(id);
      if (!info || info.isExternal) continue;
      names.set(id, name);
      for (const dep of info.importedIds) ids.add(dep);
    }
  }
  early.set(graph, names);
  return names;
}

export function clientChunk(id: string, graph: Graph, split: boolean) {
  const name = (early.get(graph) ?? earlyChunks(graph)).get(id);
  if (name) return name;
  // Store builds a socket dispatch table from the active version's packet
  // bindings at module scope. Keep that cycle within the deferred boot chunk
  // so Rollup can initialise the bindings before createSocket reads them.
  if (id.endsWith('/src/store.ts') || id.endsWith('/src/boot.tsx')) return 'boot';
  if (gpu.test(id)) return;
  if (split && wgsl.test(id) && gpuOnly(id, graph)) return 'bjs-wgsl';
  if (/@babylonjs\/(core|loaders|materials)\//.test(id)) return 'bjs';
}

function staticFiles(root: Rollup.OutputChunk, bundle: Rollup.OutputBundle) {
  const chunks = new Set([root]);
  const files = new Set<string>();
  for (const chunk of chunks) {
    files.add(chunk.fileName);
    for (const css of chunk.viteMetadata?.importedCss ?? []) files.add(css);
    for (const file of chunk.imports) {
      const dep = bundle[file];
      if (dep?.type === 'chunk') chunks.add(dep);
    }
  }
  return { chunks, files };
}

// main.tsx always awaits version + i18n before importing boot. Let the
// browser fetch that one edge early, leaving evaluation and CSS activation
// to Vite. Follow only emitted static edges on either side of the boundary.
export function bootHints({ path, chunk, bundle }: IndexHtmlTransformContext): HtmlTagDescriptor[] {
  if (path !== '/index.html' || !bundle || !chunk) return [];
  const shell = staticFiles(chunk, bundle);
  const targets = new Set<Rollup.OutputChunk>();
  for (const entry of shell.chunks) {
    for (const file of entry.dynamicImports) {
      const dep = bundle[file];
      if (dep?.type === 'chunk' && (dep.facadeModuleId?.endsWith('/src/boot.tsx') ||
          dep.moduleIds.some(id => id.endsWith('/src/boot.tsx')))) targets.add(dep);
    }
  }
  if (targets.size !== 1) {
    console.warn('[munew] Expected a single dynamic boot entry. Skipping startup hints.');
    return [];
  }
  const [boot] = targets;
  const tags: HtmlTagDescriptor[] = [];
  for (const file of staticFiles(boot, bundle).files) {
    // The client uses base './' and a root index. Ignore external URLs,
    // assets outside Vite's output and anything already linked by Vite.
    if (shell.files.has(file) || !/^assets\/[\w.-]+\.(?:m?js|css)$/.test(file) ||
        !bundle[file]) continue;
    const attrs: HtmlTagDescriptor['attrs'] = { href: './' + file, fetchpriority: 'low' };
    if (file.endsWith('.css')) {
      attrs.rel = 'preload';
      attrs.as = 'style';
    } else {
      attrs.rel = 'modulepreload';
      attrs.crossorigin = true;
    }
    tags.push({ tag: 'link', attrs });
  }
  return tags;
}

export const preloadBoot: Plugin = {
  name: 'munew-preload-boot',
  apply: 'build',
  transformIndexHtml: {
    order: 'post',
    handler(_, ctx) {
      const children = bootHints(ctx);
      if (!children.length) return;
      return [{ tag: 'template', attrs: { id: 'mu-boot' }, children, injectTo: 'head' }];
    },
  },
};
