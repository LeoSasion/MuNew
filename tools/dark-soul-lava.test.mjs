import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';

const gear = new URL('../client/src/common/darkSoulGear.ts', import.meta.url);
const maps = new URL('./munew-dark-soul/', gear);
const manifest = JSON.parse(readFileSync(new URL('manifest.json', maps), 'utf8'));
const panels = [
  ['Armor', 'upper_15m', 'armor'],
  ['Helm', 'head_15m', 'helm'],
  ['Glove', 'gloves_15m', 'gloves'],
  ['Boot', 'boots_15m', 'boots'],
  ['Pant', 'lower_15m', 'pants'],
  ['Pant', 'lower2_15m', 'mantle'],
];
const files = panels.flatMap(([, , name]) =>
  ['', '-emit', '-flow', '-normal', '-mr'].map(s => name + s + '.webp'));

test('the six Dark Soul panels ship a complete WebP set', () => {
  assert.deepEqual(readdirSync(maps).filter(f => f.endsWith('.webp')).sort(), [...files].sort());
  for (const file of files) {
    const data = readFileSync(new URL(file, maps));
    assert.equal(data.toString('ascii', 0, 4), 'RIFF', file);
    assert.equal(data.readUInt32LE(4) + 8, data.length, file);
    assert.match(data.toString('ascii', 8, 16), /^WEBPVP8[ LX]$/, file);
    assert.ok(data.length >= 30, file);
  }
});

test('six relief atlases pair flow and metric profiles at emission resolution', () => {
  const sizes = {
    armor: [384, 384], helm: [384, 384], gloves: [192, 192], boots: [160, 320],
    pants: [256, 256], mantle: [224, 224],
  };
  for (const [name, expected] of Object.entries(sizes)) {
    const field = readFileSync(new URL(name + '-flow.webp', maps));
    assert.equal(field.toString('ascii', 12, 16), 'VP8L', name);
    const header = field.readUInt32LE(21);
    assert.equal((header >>> 28) & 1, name === 'armor' ? 1 : 0, name + ' projection metadata');
    const data = readFileSync(new URL(name + '-emit.webp', maps));
    assert.equal(data.toString('ascii', 12, 16), 'VP8L', name);
    assert.equal(data[20], 0x2f, name);
    // VP8L packs width - 1 and height - 1 into two 14-bit fields.
    const dims = data.readUInt32LE(21);
    assert.deepEqual([1 + (header & 0x3fff), 1 + ((header >>> 14) & 0x3fff)],
      [expected[0] * 2, expected[1]], name + ' needs two equal charts');
    assert.deepEqual([1 + (dims & 0x3fff), 1 + ((dims >>> 14) & 0x3fff)], expected, name);
  }
});

const root = (scene, ...meshes) => ({ getScene: () => scene, getChildMeshes: () => meshes });
const panel = (source, extra) => ({
  metadata: { diffuseTexture: Object.freeze({ source }), ...extra },
});

let serial = 0;
async function setup(t) {
  const options = { version: 'season6', improved: true, lava: null, lavaNormal: null };
  const uploads = [];
  class Texture {
    static TRILINEAR_SAMPLINGMODE = 3;
    internal = { label: 'vite-hash.webp' };
    onLoadObservable = { addOnce: cb => { this.loaded = cb; } };
    getInternalTexture() { return this.internal; }
    set ready(value) {
      this.loadedOk = value;
      if (value) { this.loaded?.(); this.loaded = undefined; }
    }
    get ready() { return this.loadedOk ?? false; }
    gammaSpace = true;
    constructor(url, scene, noMips, invertY, mode, onLoad, onError) {
      assert.deepEqual([noMips, invertY, mode], [false, false, Texture.TRILINEAR_SAMPLINGMODE]);
      const path = new URL(url, gear);
      assert.ok([maps.href, new URL('./Data/PBR/munew-dark-soul/', gear).href].includes(new URL('.', path).href));
      this.url = path.href;
      this.file = path.pathname.split('/').at(-1);
      this.scene = scene;
      this.fail = onError;
      uploads.push(this);
    }
    isReady() { return this.ready; }
    getScene() { return this.scene; }
  }
  const key = 'lavaFixture' + ++serial;
  globalThis[key] = {
    Texture, filterAnisotropy: () => 4,
    textureSourceName: texture => texture.source,
    resolveDataUrl: path => './Data/' + path,
    authoredPbrEntry: async texture => manifest[texture.getInternalTexture().label],
    gameVersion: { get id() { return options.version; } },
    devQuery: key => options[key],
    improvedItemEffectsOn: () => options.improved,
  };
  const url = gear.href + '?' + key;
  const stub = 'data:text/javascript,' + encodeURIComponent(
    'export const {' + Object.keys(globalThis[key]) + '} = globalThis.' + key);
  const hooks = registerHooks({ resolve(name, ctx, next) {
    return ctx.parentURL === url ? { url: stub, shortCircuit: true } : next(name, ctx);
  } });
  t.after(() => { hooks.deregister(); delete globalThis[key]; });
  const get = file => uploads.find(texture => texture.file === file);
  return { ...await import(url), options, uploads, get };
}

test('worn clones share each ready map per scene, with lazy relief and live glow', async t => {
  const { wearDarkSoulLava, darkSoulSurface, darkSoulMask, darkSoulFlow, darkSoulDetail, options, uploads, get } = await setup(t);
  const scene = {};
  for (const [part, source, name] of panels) {
    const path = 'Player/' + part + 'Male23.glb';
    const base = panel(source);
    const clone = { metadata: { ...base.metadata } };
    assert.equal(wearDarkSoulLava(root(scene, clone), path), true);
    assert.equal(clone.metadata.diffuseTexture, base.metadata.diffuseTexture);
    assert.equal(darkSoulSurface(base), null);
    assert.equal(darkSoulMask(base), null);
    const surface = clone.metadata.darkSoulLava;
    const other = panel(source);
    wearDarkSoulLava(root(scene, other), path);
    assert.equal(other.metadata.darkSoulLava, surface);
    assert.equal(darkSoulSurface(clone), null);
    assert.equal(darkSoulMask(clone), null);
    assert.equal(surface.albedo, get(name + '.webp'));
    assert.equal(surface.albedo.gammaSpace, true);
    surface.albedo.ready = true;
    await Promise.resolve();
    assert.equal(surface.albedo.name, 'munew-dark-soul-' + name + '.webp');
    assert.equal(surface.files, manifest[surface.albedo.name]);
    assert.equal(darkSoulSurface(clone), surface);
    options.improved = false;
    assert.equal(darkSoulMask(clone), null);
    assert.equal(get(name + '-emit.webp'), undefined);
    options.improved = true;
    assert.equal(darkSoulMask(clone), null);
    assert.equal(darkSoulDetail(surface, 0), null);
    assert.equal(get(name + '-normal.webp'), undefined);
    assert.equal(get(name + '-mr.webp'), undefined);
    const emit = get(name + '-emit.webp');
    assert.equal(emit.gammaSpace, false);
    assert.equal(emit.name, 'pbr_' + surface.files.emissive);
    assert.ok(emit.url.endsWith('/Data/PBR/' + surface.files.emissive));
    emit.ready = true;
    assert.equal(darkSoulMask(clone), emit);
    assert.equal(darkSoulFlow(clone), null);
    const flow = get(name + '-flow.webp');
    assert.equal(flow.gammaSpace, false);
    flow.ready = true;
    assert.equal(darkSoulFlow(other), flow);
    clone.metadata.bodyShine = { aura: { x: 1, y: 0, z: 0 } };
    assert.equal(darkSoulFlow(clone), null);
    clone.metadata.bodyShine = null;
    flow.fail();
    assert.equal(darkSoulFlow(clone), null);
    assert.equal(darkSoulMask(other), emit);
    options.improved = false;
    assert.equal(darkSoulMask(clone), null);
    options.improved = true;
    clone.metadata.bodyShine = { star: true };
    assert.equal(darkSoulMask(clone), null);
    clone.metadata.bodyShine = null;
    clone.metadata.brightMesh = true;
    assert.equal(darkSoulMask(clone), null);
    assert.equal(darkSoulMask(other), emit);

    const pending = darkSoulDetail(surface, 1);
    assert.ok(!pending?.normal && !pending?.metallicRoughness);
    const normal = get(name + '-normal.webp'), mr = get(name + '-mr.webp');
    assert.equal(normal.name, 'pbr_' + surface.files.normal);
    assert.equal(mr.name, 'pbr_' + surface.files.metallicRoughness);
    for (const map of [normal, mr]) assert.equal(map.gammaSpace, false);
    normal.ready = mr.ready = true;
    const ready = darkSoulDetail(other.metadata.darkSoulLava, .5);
    assert.equal(ready.normal, normal);
    assert.equal(ready.metallicRoughness, mr);
    assert.equal(ready.emissive, null);
    assert.equal(darkSoulDetail(surface, 0), null);
  }
  assert.deepEqual(uploads.map(t => t.file).sort(), [...files].sort());
  assert.ok(uploads.every(t => t.scene === scene && !t.isBlocking && t.anisotropicFilteringLevel === 4));
  const anotherScene = {}, armor = panel('upper_15m');
  wearDarkSoulLava(root(anotherScene, armor), 'Player/ArmorMale23.glb');
  assert.equal(armor.metadata.darkSoulLava.albedo.scene, anotherScene);
  assert.equal(darkSoulSurface(armor), null);
});

test('ignore unrelated panels and honor the development comparison switches', async t => {
  const { wearDarkSoulLava, darkSoulDetail, options, uploads, get } = await setup(t);
  const scene = {}, armor = panel('upper_15m');
  const path = 'Player/ArmorMale23.glb';
  for (const wrong of ['Player/ArmorMale22.glb', 'Item/ArmorMale23.glb', 'Player/BootMale23.glb']) {
    assert.equal(wearDarkSoulLava(root(scene, armor), wrong), false);
  }
  for (const flag of ['skinTexture', 'hiddenByScript', 'brightMesh']) {
    assert.equal(wearDarkSoulLava(root(scene, panel('upper_15m', { [flag]: true })), path), false);
  }
  const face = panel('level_man022'), hair = panel('head_13m');
  assert.equal(wearDarkSoulLava(root(scene, face, hair), 'Player/HelmMale23.glb'), false);
  assert.equal(wearDarkSoulLava(root(scene, panel('hide')), 'Player/PantMale23.glb'), false);
  options.version = 'v097d';
  assert.equal(wearDarkSoulLava(root(scene, armor), path), false);
  options.version = 'season6';
  options.lava = '0';
  assert.equal(wearDarkSoulLava(root(scene, armor), path), false);
  assert.equal(uploads.length, 0);

  options.lava = null;
  options.lavaNormal = '0';
  assert.equal(wearDarkSoulLava(root(scene, face, armor), path), true);
  assert.equal(face.metadata.darkSoulLava, undefined);
  const surface = armor.metadata.darkSoulLava;
  surface.albedo.ready = true;
  await Promise.resolve();
  assert.ok(!darkSoulDetail(surface, 1)?.normal);
  assert.equal(get('armor-normal.webp'), undefined);
  const mr = get('armor-mr.webp');
  mr.ready = true;
  assert.equal(darkSoulDetail(surface, 1).metallicRoughness, mr);
});

test('an image failure keeps fallbacks and never retries per frame', async t => {
  const { wearDarkSoulLava, darkSoulSurface, darkSoulMask, darkSoulDetail, uploads, get } = await setup(t);
  const scene = {}, armor = panel('upper_15m'), boots = panel('boots_15m');
  wearDarkSoulLava(root(scene, armor), 'Player/ArmorMale23.glb');
  wearDarkSoulLava(root(scene, boots), 'Player/BootMale23.glb');
  get('boots.webp').fail();
  get('armor.webp').ready = true;
  await Promise.resolve();
  const surface = darkSoulSurface(armor);
  darkSoulMask(armor);
  darkSoulDetail(surface, 1);
  get('armor-emit.webp').fail();
  get('armor-normal.webp').fail();
  // A loader can report ready after installing its own error placeholder.
  for (const texture of uploads) texture.ready = true;
  const count = uploads.length;
  for (let i = 0; i < 3; i++) {
    assert.equal(darkSoulSurface(boots), null);
    assert.equal(darkSoulMask(boots), null);
    assert.equal(darkSoulSurface(armor), surface);
    assert.equal(darkSoulMask(armor), null);
    assert.equal(darkSoulDetail(surface, 1).normal, null);
    assert.equal(darkSoulDetail(surface, 1).metallicRoughness, get('armor-mr.webp'));
  }
  assert.equal(uploads.length, count);
});

test('only the paired worn helmet tucks the plume and a chest swap restores it', async t => {
  const { wearDarkSoulLava, syncDarkSoulPlume } = await setup(t);
  const scene = {}, armor = root(scene, panel('upper_15m'));
  const plume = Object.assign(panel('head_13m', { skinTexture: true }), {
    enabled: true, isDisposed: () => false,
    isEnabled() { return this.enabled; }, setEnabled(v) { this.enabled = v; },
  });
  const helm = root(scene, panel('head_15m'), plume);
  wearDarkSoulLava(helm, 'Player/HelmMale23.glb');
  syncDarkSoulPlume(helm, armor);
  assert.ok(plume.enabled);
  wearDarkSoulLava(armor, 'Player/ArmorMale23.glb');
  syncDarkSoulPlume(helm, armor);
  assert.equal(plume.enabled, false);
  syncDarkSoulPlume(helm, root(scene, panel('upper_15m')));
  assert.ok(plume.enabled);
  plume.enabled = false; // disabled by an unrelated system
  syncDarkSoulPlume(helm, armor);
  syncDarkSoulPlume(helm);
  assert.equal(plume.enabled, false);
  assert.equal(plume.metadata.darkSoulLava, undefined);
});
