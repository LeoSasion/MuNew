import { test } from 'node:test';
import assert from 'node:assert/strict';
import { warmBoot } from '../client/src/common/preloadBoot.ts';
import { bootHints, clientChunk, preloadBoot } from '../client/src/build/startup.ts';

const core = '/client/node_modules/@babylonjs/core/';
const app = '/client/src/';
const loader = app + 'libs/babylon/webgpu.ts';
const engine = core + 'Engines/webgpuEngine.js';
const shader = core + 'ShadersWGSL/geometry.fragment.js';
const include = core + 'ShadersWGSL/ShadersInclude/bump.js';
const material = core + 'Materials/standardMaterial.js';
const bootId = app + 'boot.tsx';

function graph(edges, entries = []) {
  const nodes = new Map(Object.entries(edges).map(([id, importedIds]) => [id, {
    isEntry: entries.includes(id), importedIds, importers: [],
  }]));
  for (const [id, info] of nodes)
    for (const child of info.importedIds) nodes.get(child)?.importers.push(id);
  return { getModuleIds: () => nodes.keys(), getModuleInfo: id => nodes.get(id) ?? null };
}

test('the shell and packet lists explicitly own their shared dependencies in either traversal order', () => {
  const html = '/client/index.html', main = app + 'main.tsx', store = app + 'store.ts';
  const packets = app + 'common/packets/ServerToClientPackets.ts';
  const helpers = app + 'common/binaryUtils.ts';
  const edges = {
    [html]: [main], [main]: ['i18n', 'version', 'external'], version: ['helper'],
    helper: [], i18n: ['mobx'], mobx: ['i18n'],
    [packets]: [helpers], [helpers]: [], [app + 'version/contract.ts']: [],
    [bootId]: [store, 'i18n', 'helper', helpers, material],
    [store]: ['mobx', 'version', packets], [material]: [],
    'season6': [packets], 'v097d': [packets], 'chinese': [], 'map': [],
  };
  for (const reverse of [false, true]) {
    const entries = Object.entries(edges);
    const g = graph(Object.fromEntries(reverse ? entries.reverse() : entries), [html]);
    const names = new Map([...g.getModuleIds()].map(id => [id, clientChunk(id, g, reverse)]));
    for (const id of [main, html, 'i18n', 'mobx', 'helper', 'version']) assert.equal(names.get(id), 'shell');
    for (const id of [packets, helpers, app + 'version/contract.ts']) assert.equal(names.get(id), 'packets');
    assert.equal(names.get(store), names.get(bootId));
    assert.equal(names.get(bootId), 'boot');
    assert.equal(names.get(material), 'bjs');
    for (const id of ['season6', 'v097d', 'chinese', 'map']) assert.equal(names.get(id), undefined);
  }
});

test('the socket table and active packet bindings cannot form a cycle across boot chunks', () => {
  const store = app + 'store.ts', socket = app + 'libs/sockets/createSocket.ts';
  const active = app + 'common/packets/index.ts';
  const edges = {
    [bootId]: [active, store], [store]: [socket], [socket]: [active],
    [active]: ['version'], version: [], [app + 'main.tsx']: ['version'],
  };
  for (const split of [true, false]) {
    const g = graph(edges);
    assert.equal(clientChunk(store, g, split), 'boot');
    assert.equal(clientChunk(bootId, g, split), 'boot');
    assert.equal(clientChunk(active, g, split), undefined);
    assert.equal(clientChunk('version', g, split), 'shell');
  }
});

test('defer WGSL registered through WebGPU or dynamic edges, without shifting GLSL or translators', () => {
  const deps = { [loader]: [engine, shader], [engine]: [], [shader]: [include], [include]: [] };
  const g = graph(deps);
  for (const id of [shader, include]) {
    assert.equal(clientChunk(id, g, true), 'bjs-wgsl');
    assert.equal(clientChunk(id, g, false), 'bjs');
  }
  assert.equal(clientChunk(shader, graph({ [shader]: [] }), true), 'bjs-wgsl');
  for (const id of [engine, loader, core + 'Engines/WebGPU/device.js', core + 'Particles/computeShaderParticleSystem.js'])
    assert.equal(clientChunk(id, g, true), undefined);
  for (const id of [core + 'Shaders/geometry.fragment.js', material, core + 'assets/twgsl/twgsl.wasm?url'])
    assert.equal(clientChunk(id, g, true), 'bjs');
});

test('protect a static include, mixed cycles and shader dependencies of a statically used backend', () => {
  const deps = { [loader]: [engine], [engine]: [shader], [shader]: [include], [include]: [] };
  const g = graph({ ...deps, [material]: [include] });
  assert.equal(clientChunk(shader, g, true), 'bjs-wgsl');
  assert.equal(clientChunk(include, g, true), 'bjs');
  for (const host of [loader, engine, shader, include]) {
    const mixed = graph({ ...deps, [material]: [host], [include]: [shader] });
    assert.equal(clientChunk(shader, mixed, true), 'bjs');
    assert.equal(clientChunk(include, mixed, true), 'bjs');
  }
  assert.equal(clientChunk(shader, graph(deps, [loader]), true), 'bjs');
  assert.equal(clientChunk(shader, graph({}), true), 'bjs');
});

function emitted() {
  const bundle = {};
  function insert(name, imports, dynamicImports, id = '') {
    const fileName = 'assets/' + name + '.js';
    return bundle[fileName] = {
      type: 'chunk', fileName, facadeModuleId: id, moduleIds: [],
      imports: imports.map(n => 'assets/' + n + '.js'),
      dynamicImports: dynamicImports.map(n => 'assets/' + n + '.js'),
      viteMetadata: { importedCss: new Set() },
    };
  }
  const chunk = insert('index', ['shell'], []);
  const entry = insert('shell', ['common'], ['boot', 'season6', 'chinese']);
  entry.viteMetadata.importedCss.add('assets/shell.css');
  insert('common', [], []);
  const boot = insert('boot', ['world', 'bjs', 'common'], ['map', 'webgpu'], bootId);
  insert('world', ['bjs', 'packets', 'boot'], []);
  insert('packets', [], []);
  insert('bjs', ['common'], ['bjs-wgsl']);
  for (const name of ['map', 'chinese', 'season6', 'webgpu', 'bjs-wgsl']) insert(name, [], []);
  for (const name of ['boot', 'shell']) {
    const file = 'assets/' + name + '.css';
    boot.viteMetadata.importedCss.add(file);
    bundle[file] = { type: 'asset', fileName: file };
  }
  return { path: '/index.html', chunk, bundle };
}

test('post-transform hints cover just the boot static graph, keeping script execution and CSS activation deferred', () => {
  const ctx = emitted();
  assert.equal(preloadBoot.apply, 'build');
  assert.equal(preloadBoot.transformIndexHtml.order, 'post');
  const [template] = preloadBoot.transformIndexHtml.handler('', ctx);
  assert.equal(template.tag, 'template');
  assert.equal(template.attrs.id, 'mu-boot');
  assert.equal(template.injectTo, 'head');
  const tags = template.children;
  assert.deepEqual(tags.map(t => t.attrs.href).sort(), [
    './assets/bjs.js', './assets/boot.css', './assets/boot.js', './assets/packets.js', './assets/world.js',
  ]);
  for (const { tag, attrs } of tags) {
    assert.equal(tag, 'link');
    assert.equal(attrs.fetchpriority, 'low');
    if (attrs.href.endsWith('.css')) {
      assert.equal(attrs.rel, 'preload');
      assert.equal(attrs.as, 'style');
      assert.equal(attrs.crossorigin, undefined);
    } else {
      assert.equal(attrs.rel, 'modulepreload');
      assert.equal(attrs.crossorigin, true);
    }
  }
});

test('skip other pages, external or missing files and handle a merged boot facade', () => {
  const ctx = emitted();
  assert.deepEqual(bootHints({ path: '/index.html' }), []);
  assert.deepEqual(bootHints({ ...ctx, path: '/marketplace.html' }), []);
  const boot = ctx.bundle['assets/boot.js'];
  boot.moduleIds = [bootId];
  boot.facadeModuleId = null;
  boot.imports.push('https://cdn.test/external.js', 'assets/deleted.js');
  boot.viteMetadata.importedCss.add('assets/missing.css');
  ctx.bundle['assets/shell.js'].imports.push('assets/packets.js');
  assert.deepEqual(bootHints(ctx).map(t => t.attrs.href).sort(), [
    './assets/bjs.js', './assets/boot.css', './assets/boot.js', './assets/world.js',
  ]);
});

test('activate the inert links once under a relative base, reusing packet preloads from the version', () => {
  const base = 'https://example.test/sub/online';
  const active = [{ href: 'https://example.test/sub/assets/packets.js' }];
  let template = {
    content: bootHints(emitted()),
    remove() { template = null; },
  };
  const doc = {
    querySelector: sel => sel === 'template#mu-boot' ? template : null,
    querySelectorAll: () => active,
    importNode: tags => {
      const nodes = tags.map(t => ({
        href: new URL(t.attrs.href, base).href, remove() { this.removed = true; },
      }));
      return { querySelectorAll: () => nodes };
    },
    head: { append: fragment => active.push(...fragment.querySelectorAll().filter(n => !n.removed)) },
  };
  warmBoot(doc);
  warmBoot(doc);
  assert.equal(active.length, 5);
  assert.equal(active.filter(n => n.href.endsWith('packets.js')).length, 1);
  assert.ok(active.every(n => n.href.startsWith('https://example.test/sub/assets/')));
  assert.equal(template, null);
});
