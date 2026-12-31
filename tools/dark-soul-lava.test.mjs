import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { createLavaMask } from '../client/src/common/darkSoulLava.ts';

const panels = [
  ['Armor', 'upper_15m', 256, 256],
  ['Helm', 'head_15m', 128, 128],
  ['Glove', 'gloves_15m', 128, 128],
  ['Boot', 'boots_15m', 128, 256],
  ['Pant', 'lower_15m', 256, 256],
  ['Pant', 'lower2_15m', 128, 128],
];

test('six repeatable UV masks keep most of the dark metal intact', () => {
  for (const [, name, width, height] of panels) {
    const mask = createLavaMask(name);
    assert.deepEqual(mask, createLavaMask(name));
    assert.deepEqual([mask.width, mask.height], [width, height]);
    let hot = 0, dark = 0;
    for (let i = 0; i < mask.data.length; i += 4) {
      assert.equal(mask.data[i + 3], 255);
      if (mask.data[i + 2] > 160) hot++;
      if (mask.data[i] === 0) dark++;
    }
    assert.ok(hot > 50 && dark > width * height * .7, name);
  }
  const { data, width } = createLavaMask('upper_15m');
  const heat = (x, y) => data[(y * 2 * width + x * 2) * 4 + 1];
  // Chest, front and back of the pauldron, then unheated metal.
  for (const [x, y] of [[66, 47], [102, 29], [26, 31]]) assert.ok(heat(x, y) > 180);
  assert.equal(heat(65, 100), 0);
  assert.equal(createLavaMask('level_man022'), undefined);
});

test('only matching S6 panels get a scene-local mask, with live effects toggles', async t => {
  const url = new URL('../client/src/common/darkSoulGear.ts', import.meta.url);
  const options = { version: 'season6', improved: true, lava: null };
  const uploads = [];
  globalThis.lavaFixture = {
    RawTexture: { CreateRGBATexture(data, w, h, scene, mipmaps, invertY, mode) {
      uploads.push({ w, h, scene, mipmaps, invertY, mode });
      assert.equal(data.length, w * h * 4);
      return { scene };
    } },
    Texture: { TRILINEAR_SAMPLINGMODE: 3 },
    textureSourceName: texture => texture.source,
    gameVersion: { get id() { return options.version; } },
    devQuery: key => options[key],
    improvedItemEffectsOn: () => options.improved,
  };
  const stub = 'data:text/javascript,' + encodeURIComponent(
    'export const {' + Object.keys(globalThis.lavaFixture) + '} = globalThis.lavaFixture');
  const hooks = registerHooks({ resolve(name, ctx, next) {
    if (ctx.parentURL !== url.href) return next(name, ctx);
    return { url: name === './darkSoulLava' ? new URL(name + '.ts', url).href : stub, shortCircuit: true };
  } });
  t.after(() => { hooks.deregister(); delete globalThis.lavaFixture; });
  const { wearDarkSoulLava, darkSoulMask } = await import(url.href);
  const a = {}, b = {};
  const root = (scene, ...meshes) => ({ getScene: () => scene, getChildMeshes: () => meshes });
  const panel = (source, extra) => ({
    metadata: { diffuseTexture: Object.freeze({ source }), ...extra },
  });
  for (const [part, source, w, h] of panels) {
    const path = 'Player/' + part + 'Male23.glb';
    const base = panel(source);
    const clone = { metadata: { ...base.metadata } };
    assert.equal(wearDarkSoulLava(root(a, clone), path), true);
    assert.deepEqual(uploads.at(-1), { w, h, scene: a, mipmaps: true, invertY: false, mode: 3 });
    assert.equal(darkSoulMask(base), null);
    const other = panel(source);
    wearDarkSoulLava(root(a, other), path);
    assert.equal(darkSoulMask(other), darkSoulMask(clone));
    assert.equal(darkSoulMask(clone).gammaSpace, false);
    options.improved = false;
    assert.equal(darkSoulMask(clone), null);
    options.improved = true;
    assert.ok(darkSoulMask(clone));
    clone.metadata.bodyShine = { star: true };
    assert.equal(darkSoulMask(clone), null);
  }
  assert.equal(uploads.length, 6);
  const path = 'Player/ArmorMale23.glb';
  const armor = panel('upper_15m');
  for (const wrong of ['Player/ArmorMale22.glb', 'Item/ArmorMale23.glb', 'Player/BootMale23.glb']) {
    assert.equal(wearDarkSoulLava(root(b, armor), wrong), false);
  }
  for (const flag of ['skinTexture', 'hiddenByScript', 'brightMesh']) {
    assert.equal(wearDarkSoulLava(root(b, panel('upper_15m', { [flag]: true })), path), false);
  }
  assert.equal(wearDarkSoulLava(root(b, panel('level_man022'), panel('head_13m')), 'Player/HelmMale23.glb'), false);
  assert.equal(wearDarkSoulLava(root(b, panel('hide')), 'Player/PantMale23.glb'), false);
  options.version = 'v097d';
  assert.equal(wearDarkSoulLava(root(b, armor), path), false);
  options.version = 'season6';
  options.lava = '0';
  assert.equal(wearDarkSoulLava(root(b, armor), path), false);
  assert.equal(uploads.length, 6);
  options.lava = null;
  assert.equal(wearDarkSoulLava(root(b, armor), path), true);
  assert.equal(darkSoulMask(armor).scene, b);
  assert.equal(uploads.length, 7);
});
