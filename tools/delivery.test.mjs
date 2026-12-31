import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { gzipSync } from 'node:zlib';
import { detachIcons, downloadCatalog, languages, markTerrainGzip } from '../client/tools/downloadCatalog.ts';
import { downloadPlan, preferences } from '../client/src/common/downloadPlan.ts';
import { expandIcons, warmDownloads } from '../client/src/common/warmDownloads.ts';

const digest = data => createHash('sha256').update(data).digest('hex');
const trim = new URL('../client/tools/trimDist.mjs', import.meta.url);

function fixture(t) {
  const root = mkdtempSync('./delivery-test-');
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dist = join(root, 'dist');
  const file = path => join(dist, path);
  function write(path, data) {
    mkdirSync(dirname(file(path)), { recursive: true });
    writeFileSync(file(path), data);
  }
  write('index.html', 'test');
  const script = join(root, 'tools/trimDist.mjs');
  mkdirSync(dirname(script));
  copyFileSync(trim, script);
  const run = opts => execFileSync(process.execPath, [script], {
    env: { ...process.env, MU_FULL_DIST: '', MU_SPLIT_PACKS: '', MU_PRUNE_PACKS: '', ...opts }, stdio: 'pipe',
  });
  return { root, dist, file, write, run };
}

test('trim verifies both copies before removing wrappers and intermediate images', t => {
  const { write, run, file } = fixture(t);
  for (const suffix of ['', '-v097d']) {
    const w = 'game-assets' + suffix + '/World1/';
    const raw = Buffer.from('headcontents');
    write(w + 'mini_map.OZT', raw);
    write(w + 'mini_map.tga', 'contents');
    write('Data' + suffix + '/World1/mini_map.OZT', raw);
    write(w + 'leaf01.OZT', raw);
    write('Data' + suffix + '/World1/leaf01.OZT', 'headchanged!');
    write(w + 'leaf01.tga', 'differen');
    write(w + 'tile.OZJ', Buffer.concat([Buffer.alloc(24), raw]));
    write(w + 'tile.jpg', raw);
    write(w + 'alone.jpg', 'content');
    write('game-assets' + suffix + '/Player/custom.jpg', 'keep');
  }
  run({ MU_FULL_DIST: '1' });
  assert.ok(existsSync(file('game-assets/World1/mini_map.tga')));
  run();
  run();
  for (const suffix of ['', '-v097d']) {
    const w = 'game-assets' + suffix + '/World1/';
    for (const name of ['mini_map.OZT', 'mini_map.tga', 'tile.jpg']) assert.ok(!existsSync(file(w + name)));
    for (const name of ['leaf01.OZT', 'leaf01.tga', 'tile.OZJ', 'alone.jpg']) assert.ok(existsSync(file(w + name)));
    assert.ok(existsSync(file('Data' + suffix + '/World1/mini_map.OZT')));
    assert.ok(existsSync(file('game-assets' + suffix + '/Player/custom.jpg')));
  }
});

test('trim refuses a redirected world', t => {
  const { write, run, file } = fixture(t);
  write('outside/a.OZT', 'headcontent');
  write('outside/a.tga', 'content');
  mkdirSync(file('game-assets'));
  symlinkSync('../outside', file('game-assets/World1'), 'dir');
  assert.throws(() => run());
  assert.ok(existsSync(file('outside/a.tga')));
});

test('tag only complete S6 terrain sets and clear stale hints on rebuild', t => {
  const { dist, write, file } = fixture(t);
  const html = '<head><title>游戏</title></head><body>entry</body>';
  write('index.html', html);
  const build = world => ({
    kind: 'map', world, dirs: [[`./game-assets/World${world}/`, [
      [`EncTerrain${world}.map`, 300, 80], [`EncTerrain${world}.att`, 200, 90],
      [`EncTerrain${world}.obj`, 100, 55], ['TerrainHeight.OZB', 150, 70],
    ]]],
  });
  const groups = [1, 2, 3, 4, 5].map(build);
  groups[1].dirs[0][1][0][2] = 0;
  groups[2].dirs[0][1].pop();
  groups[3].dirs[0][0] = './game-assets-v097d/World4/';
  for (let i = 0; i < 2; i++) {
    markTerrainGzip(dist, groups);
    assert.equal(readFileSync(file('index.html'), 'utf8'),
      html.replace('</head>', '<meta name="munew-terrain-gzip" content="1 5"></head>'));
  }
  markTerrainGzip(dist, []);
  assert.equal(readFileSync(file('index.html'), 'utf8'), html);
});

test('separates HD packs only by request and refuses to overwrite a different export', t => {
  const { write, run, root, file } = fixture(t);
  const split = { MU_SPLIT_PACKS: '1' };
  const copy = () => {
    write('packs/index.json', '{"packs":[{"id":"hd"}]}');
    write('packs/hd/icon.webp', 'hd1');
  };
  copy();
  run();
  assert.ok(existsSync(file('packs/hd/icon.webp')));
  run(split);
  assert.ok(!existsSync(file('packs/hd/icon.webp')));
  copy();
  run(split);
  copy();
  write('packs/hd/icon.webp', 'hd2');
  assert.throws(() => run(split));
  assert.equal(readFileSync(join(root, 'dist-packs/hd/icon.webp'), 'utf8'), 'hd1');
  assert.equal(readFileSync(file('packs/hd/icon.webp'), 'utf8'), 'hd2');
});

function hdPack({ write }, size = 512) {
  const id = 'upscaled-' + size;
  const name = 'Upscaled ' + size;
  const textures = {
    'Object71/stone|64x128|ozj': 'Object71/stone.ozj.webp',
    'Object71/stone|64x128|ozt': 'Object71/stone.ozt.webp',
    'Object8/tile|512x512': 'tile.webp',
    'Player/LuckyItem|32x16': 'Player/Lucky item.webp',
  };
  const base = 'packs/' + id + '/';
  write(base + 'pack.json', JSON.stringify({ id, name, built: 'fixture', textures }));
  for (const file of Object.values(textures))
    write(base + file, file.endsWith('.ozt.webp') ? 'blue' : 'grey');
  write(base + 'unused.webp', 'grey');
  return { id, name, textures: 4, bytes: 16 };
}

test('HD pack aliases keep every lookup, preserve old URLs, and match cold and warm traffic', async t => {
  const tree = fixture(t);
  const { file, write, run } = tree;
  const packs = [hdPack(tree), hdPack(tree, 1024), { id: 'custom', bytes: 19 }];
  write('packs/index.json', JSON.stringify({ packs }));
  write('packs/custom/pack.json', 'custom manifest');
  const read = path => JSON.parse(readFileSync(file(path)));
  const original = read('packs/upscaled-512/pack.json');
  run({ MU_FULL_DIST: '1', MU_PRUNE_PACKS: '1' });
  assert.deepEqual(read('packs/upscaled-512/pack.json'), original);
  assert.deepEqual(read('packs/index.json'), { packs });
  run();
  const index = read('packs/index.json');
  const updated = read('packs/upscaled-512/pack.json');
  run();
  assert.deepEqual(read('packs/index.json'), index);
  assert.deepEqual(read('packs/upscaled-512/pack.json'), updated);
  assert.equal(readFileSync(file('packs/custom/pack.json'), 'utf8'), 'custom manifest');
  assert.deepEqual(index.packs[2], packs[2]);

  for (const info of index.packs.slice(0, 2)) {
    assert.equal(info.textures, 4);
    assert.equal(info.bytes, 8);
    const base = './packs/' + info.id + '/';
    const { textures } = read(base + 'pack.json');
    assert.deepEqual(Object.keys(textures), Object.keys(original.textures));
    for (const [key, name] of Object.entries(textures)) {
      assert.deepEqual(readFileSync(file(base + name)), readFileSync(file(base + original.textures[key])));
    }
    assert.equal(textures['Player/LuckyItem|32x16'], 'tile.webp');
    assert.equal(textures['Object71/stone|64x128|ozt'], 'Object71/stone.ozt.webp');
  }

  const plan = (pack, info) => downloadPlan({}, [], { gzip: false }, () => false, {
    extras: Object.values(pack.textures).map(name => './packs/' + info.id + '/' + name),
    extraBytes: info.bytes,
  });
  const stored = new Map();
  const cache = {
    match: async url => stored.get(url)?.clone(),
    put: async (url, response) => stored.set(url, response),
  };
  let bytes = 0, requests = 0;
  t.mock.method(globalThis, 'fetch', async path => {
    requests++;
    const data = readFileSync(file(path));
    bytes += data.length;
    return new Response(data);
  });
  const verify = async (jobs, count) => {
    bytes = requests = 0;
    let credited = 0;
    const result = await warmDownloads(jobs, cache, new AbortController().signal, 4, n => credited += n);
    assert.equal(result.failed.size, 0);
    assert.equal(credited, jobs.total);
    assert.equal(bytes, count ? jobs.total : 0);
    assert.equal(requests, count);
  };
  const fresh = plan(updated, index.packs[0]);
  await verify(plan(original, packs[0]), 4);
  await verify(fresh, 0); // Upgrade can reuse originals.
  stored.clear();
  await verify(fresh, 2);
  await verify(fresh, 0);
});

test('prune removes only remapped HD copies and repeated split exports are stable', t => {
  const tree = fixture(t);
  const { root, file, write, run } = tree;
  const populate = () => write('packs/index.json', JSON.stringify({ packs: [hdPack(tree)] }));
  const opts = { MU_PRUNE_PACKS: '1' };
  populate();
  run(opts);
  run(opts);
  const dir = 'packs/upscaled-512/';
  assert.ok(!existsSync(file(dir + 'Object71/stone.ozj.webp')));
  assert.ok(!existsSync(file(dir + 'Player/Lucky item.webp')));
  for (const name of ['tile.webp', 'unused.webp', 'Object71/stone.ozt.webp'])
    assert.ok(existsSync(file(dir + name)));
  const split = { ...opts, MU_SPLIT_PACKS: '1' };
  run(split);
  populate();
  run(split);
  assert.ok(existsSync(join(root, 'dist-packs/upscaled-512/tile.webp')));
  assert.ok(!existsSync(join(root, 'dist-packs/upscaled-512/Player/Lucky item.webp')));
});

test('a malformed, redirected or incomplete pack cannot authorize deleting any image', t => {
  const tree = fixture(t);
  const { file, write, run } = tree;
  const info = hdPack(tree);
  const path = 'packs/upscaled-512/pack.json';
  const data = JSON.parse(readFileSync(file(path)));
  write('packs/index.json', JSON.stringify({ packs: [info] }));
  const key = 'Player/LuckyItem|32x16';
  const opts = { MU_PRUNE_PACKS: '1' };
  write('packs/outside.webp', 'grey');
  write('packs/external/file.webp', 'grey');
  symlinkSync('../external', file('packs/upscaled-512/link'), 'dir');
  symlinkSync('../outside.webp', file('packs/upscaled-512/alias.webp'));
  for (const target of ['../outside.webp', 'missing.webp', 'alias.webp', 'TILE.webp', 'link/file.webp']) {
    data.textures[key] = target;
    write(path, JSON.stringify(data));
    if (target.startsWith('link/')) assert.throws(() => run(opts));
    else run(opts);
    assert.deepEqual(JSON.parse(readFileSync(file(path))), data);
    assert.deepEqual(JSON.parse(readFileSync(file('packs/index.json'))), { packs: [info] });
    for (const name of ['outside.webp', 'external/file.webp', 'upscaled-512/Object71/stone.ozj.webp'])
      assert.equal(readFileSync(file('packs/' + name), 'utf8'), 'grey');
  }
});

function build(t) {
  const { write, dist, file } = fixture(t);
  const img = Buffer.from('synthetic sprite');
  const imgName = digest(img).slice(0, 24) + '.png';
  write('munew-sprites/' + imgName, img);
  write('munew-sprites/index.json', JSON.stringify({ 'interface/a.ozt': imgName, 'interface/b.ozt': imgName }));
  write('game-assets/Player/player.glb', 'glb');
  write('game-assets/Player/player-v1.rig', gzipSync('rig'));
  const part = gzipSync('set');
  const key = digest(part).slice(0, 32);
  write('munew-gear/Class.json', JSON.stringify({ '01': [key, 3, part.length, [50, 50, 0, 0, 0]] }));
  write('munew-gear/' + key + '.bin', part);
  write('munew-terrain/' + key + '.bin', part);
  for (const n of [1, 2]) {
    write('munew-terrain/World' + n + '.json', JSON.stringify({ files: { 'TerrainLight.OZJ': [key] } }));
  }
  const c = downloadCatalog(dist);
  const make = (id, prefix, names) => {
    const rows = names.map(name => {
      const packed = name.endsWith('.OZJ') ? 0 : 50;
      return [name, 100, packed, c.replacement(prefix + name)];
    });
    return { id, dirs: [['./' + prefix, rows]] };
  };
  const groups = [
    make('player', 'game-assets/Player/', ['player.glb', 'ArmorClass01.glb', 'HelmClass01.glb']),
    make('core', 'Data/Interface/', ['a.OZT', 'b.OZT']),
    ...[1, 2].map(i => make('map:' + i, 'game-assets/World' + i + '/', ['TerrainLight.OZJ'])),
  ];
  const index = { groups, variants: c.variants };
  const prefs = { gzip: true, rig: true, sprites: true, terrain: true, gear: true };
  const plan = (selected = groups, policy = prefs) =>
    downloadPlan(index, selected, policy, () => false);
  const calls = [], stored = new Map();
  const cache = {
    match: async url => stored.has(url) ? new Response(stored.get(url)) : undefined,
    delete: async url => stored.delete(url),
    put: async (url, response) => stored.set(url, Buffer.from(await response.arrayBuffer())),
  };
  t.mock.method(globalThis, 'fetch', async url => {
    calls.push(url);
    return new Response(readFileSync(file(url)));
  });
  const run = async (plan, signal = new AbortController().signal) => {
    let received = 0;
    const result = await warmDownloads(plan, cache, signal, 6, n => { received += n; });
    return { ...result, received };
  };
  return { plan, c, groups, prefs, calls, stored, run, write, key, file };
}

test('warms one rig, one sprite, one armour and one shared terrain pack plus their indexes', async t => {
  const { plan, c, groups, run, calls, stored } = build(t);
  assert.ok(c.skip('game-assets/Player/player-v1.rig'));
  assert.equal(c.replacement('game-assets/Player/BootClass01.glb'), undefined);
  const all = plan();
  assert.equal(all.jobs.size, 4);
  assert.equal(all.catalogs.size, 4);
  assert.deepEqual([...plan([groups[3]]).catalogs.keys()], ['./munew-terrain/World2.json']);
  assert.equal((await run(all)).received, all.total);
  assert.equal(calls.length, 8);
  assert.equal([...stored.values()].reduce((n, b) => n + b.length, 0), all.total);
  assert.ok(!calls.some(url => /\.(glb|gz|OZT|OZJ)$/.test(url)));
  await run(all);
  assert.equal(calls.length, 8);
  stored.set('./munew-gear/Class.json', Buffer.from('{}'));
  await run(all);
  assert.deepEqual(calls.slice(8), ['./munew-gear/Class.json']);
});

test('a smaller rig replaces a larger cached version without stalling on stream cancellation',
  { timeout: 3000 }, async t => {
    const { plan, run, stored, calls, file } = build(t);
    const path = './game-assets/Player/player-v1.rig';
    const bytes = readFileSync(file(path));
    stored.set(path, Buffer.alloc(bytes.length + 1024));
    const all = plan();
    assert.equal((await run(all)).failed.size, 0);
    assert.deepEqual(stored.get(path), bytes);
    await run(all);
    assert.equal(calls.filter(url => url === path).length, 1);
  });

test('oversized rig on the server falls back to the original player', { timeout: 3000 }, async t => {
  const { plan, run, stored, write } = build(t);
  const all = plan();
  write('game-assets/Player/player-v1.rig', Buffer.alloc(1024));
  assert.equal((await run(all)).failed.size, 0);
  assert.ok(!stored.has('./game-assets/Player/player-v1.rig'));
  assert.deepEqual(stored.get('./game-assets/Player/player.glb'), Buffer.from('glb'));
});

test('chooses original URLs with no decoder or alternate roots, and understands old indexes', t => {
  const { plan, groups } = build(t);
  globalThis.location = { search: '?sharedGear=1&sharedTerrain=1&nogz' };
  t.after(() => { delete globalThis.location; });
  const cold = plan(groups, preferences(true, false, false));
  assert.equal(cold.catalogs.size, 0);
  assert.equal(cold.jobs.size, 7);
  assert.equal(cold.total, 700);
  const legacy = downloadPlan({}, [{ id: 'core', dirs: [['/old/', [['x.glb', 100]]]] }],
    { gzip: true }, () => true);
  assert.ok(legacy.jobs.has('/old/x.glb.gz'));
  assert.ok(languages.has('Chi') && !languages.has('Eng') && !languages.has('partCharge1'));
});

test('corrupt packs fall back to every original and report failures only in affected groups', async t => {
  const { plan, run, calls, stored, write, key } = build(t);
  write('munew-gear/' + key + '.bin', gzipSync('bad'));
  write('game-assets/Player/HelmClass01.glb.gz', 'packed');
  const first = await run(plan());
  assert.deepEqual([...first.incomplete], ['player']);
  assert.ok(calls.includes('./game-assets/Player/ArmorClass01.glb.gz'));
  assert.ok(calls.includes('./game-assets/Player/ArmorClass01.glb'));
  assert.ok(stored.has('./game-assets/Player/HelmClass01.glb.gz'));
  write('game-assets/Player/ArmorClass01.glb', 'raw');
  assert.equal((await run(plan())).failed.size, 0);
});

test('missing catalog leaves no orphaned blob and recovers through original URLs', async t => {
  const { plan, run, calls, groups, write } = build(t);
  write('munew-sprites/index.json', '<html>404</html>');
  write('Data/Interface/a.OZT', 'a');
  write('Data/Interface/b.OZT', 'b');
  const only = plan([groups[1]]);
  const result = await run(only);
  assert.equal(result.received, only.total);
  assert.equal(result.failed.size, 0);
  assert.ok(!calls.some(url => url.endsWith('.png')));
});

test('an aborted run cannot credit or start later downloads', async t => {
  const { run, plan, calls } = build(t);
  const controller = new AbortController();
  controller.abort();
  assert.equal((await run(plan(), controller.signal)).received, 0);
  assert.deepEqual(calls, []);
});

test('counts the HD selection once, coalesces aliases and includes the full progress weight', () => {
  const result = downloadPlan({}, [], { gzip: false }, () => false,
    { extras: ['./p/a', './p/b', './p/a'], extraBytes: 501 });
  assert.equal(result.jobs.size, 2);
  assert.equal(result.total, 501);
  assert.deepEqual([...result.jobs.values()].map(job => job.bytes), [251, 250]);
});

test('defers the shared icon list until selected, validates and reuses it', async t => {
  const { dist, file } = fixture(t);
  const icons = {
    kind: 'icons', id: 'icons', transfer: 37, bytes: 37, files: 2,
    dirs: [['./items/', [['a.png', 12], ['b.png', 25]]]],
  };
  const v097d = structuredClone(icons);
  detachIcons(join(dist, 'assets-index.json'), icons);
  detachIcons(join(dist, 'assets-index-v097d.json'), v097d);
  assert.deepEqual(icons, v097d);
  assert.deepEqual(icons.dirs, []);
  const calls = [];
  const stored = new Map();
  const cache = {
    match: async url => stored.get(url)?.clone(),
    put: async (url, response) => stored.set(url, response),
  };
  const signal = new AbortController().signal;
  t.mock.method(globalThis, 'fetch', async url => {
    calls.push(url);
    return new Response(readFileSync(file(url)));
  });
  const plan = (groups, estimate) => downloadPlan({ variants: [] }, groups, { gzip: false },
    () => false, { estimate });
  assert.equal(plan([icons], true).total, 37 + icons.iconList[1]);
  await expandIcons([], './assets-index.json', cache, signal);
  assert.deepEqual(calls, []);
  const groups = await expandIcons([icons], './assets-index.json', cache, signal);
  assert.equal(plan(groups, false).total, plan([icons], true).total);
  assert.deepEqual([...plan(groups, false).jobs.keys()], ['./items/a.png', './items/b.png']);
  await expandIcons([v097d], './assets-index-v097d.json', cache, signal);
  assert.equal(calls.length, 1);
  stored.clear();
  for (const bad of ['broken', 'x'.repeat(icons.iconList[1] + 1)]) {
    t.mock.method(globalThis, 'fetch', async () => new Response(bad));
    await assert.rejects(expandIcons([icons], './assets-index.json', cache, signal));
  }
  assert.equal(stored.size, 0);
});

test('unused terrain rows share the representative pack only under shared terrain', t => {
  const { write, dist } = fixture(t);
  const pack = gzipSync('tile pack'), key = digest(pack).slice(0, 32);
  write('munew-terrain/' + key + '.bin', pack);
  write('munew-terrain/World1.json', JSON.stringify({
    files: { 'TileRock01.OZJ': [key] },
    layers: [Array(16).fill(1), { 'TileGrass01.OZJ': 'TileRock01.OZJ', 'TileWater01.OZJ': '../bad' }],
  }));
  const c = downloadCatalog(dist);
  const dir = 'game-assets/World1/';
  const rows = ['TileGrass01.OZJ', 'TileRock01.OZJ'].map(name => [name, 100, 0, c.replacement(dir + name)]);
  assert.equal(c.replacement(dir + 'TileWater01.OZJ'), undefined);
  const groups = [{ id: 'map:1', dirs: [['./' + dir, rows]] }];
  const plan = terrain => downloadPlan({ variants: c.variants, groups }, groups, { terrain }, () => false);
  assert.equal(plan(false).total, 200);
  const cached = plan(true);
  assert.equal(cached.jobs.size, 1);
  assert.equal(cached.jobs.get('./munew-terrain/' + key + '.bin').originals.size, 2);
  assert.equal(cached.catalogs.size, 1);
});

test('isolated builds retain referenced world copies and stock HD URLs, recalculate edited sizes', t => {
  const tree = fixture(t);
  const { write, file, run } = tree;
  const raw = 'game-assets/World1/tile.jpg';
  write('../.git/munew.json', JSON.stringify({ isolate_assets: true, keep_world_files: [raw] }));
  write(raw, 'pixels');
  write('game-assets/World1/tile.OZJ', Buffer.concat([Buffer.alloc(24), Buffer.from('pixels')]));
  write('packs/index.json', JSON.stringify({ packs: [hdPack(tree)] }));
  const original = readFileSync(file('packs/upscaled-512/pack.json'));
  write('packs/upscaled-512/tile.webp', 'new gray');
  run();
  assert.equal(readFileSync(file(raw), 'utf8'), 'pixels');
  assert.deepEqual(readFileSync(file('packs/upscaled-512/pack.json')), original);
  assert.equal(JSON.parse(readFileSync(file('packs/index.json'))).packs[0].bytes, 20);
});

test('versioned isolated HD URLs do not depend on who else uses a texture', t => {
  const build = color => {
    const tree = fixture(t);
    const { write, file, run } = tree;
    const dir = 'packs/upscaled-512/';
    const keep = 'Player/Lucky item.webp';
    write('../.git/munew.json', JSON.stringify({ isolate_assets: true, keep_hd_files: [dir + keep] }));
    write('packs/index.json', JSON.stringify({ packs: [hdPack(tree)] }));
    write(dir + 'tile.webp', color);
    run({ MU_PRUNE_PACKS: '1' });
    run({ MU_PRUNE_PACKS: '1' });
    const table = JSON.parse(readFileSync(file(dir + 'pack.json'))).textures;
    const fixed = table['Object71/stone|64x128|ozj'];
    assert.equal(table['Player/LuckyItem|32x16'], keep);
    assert.equal(readFileSync(file(dir + keep), 'utf8'), 'grey');
    assert.equal(readFileSync(file(dir + fixed), 'utf8'), 'grey');
    assert.equal(readFileSync(file(dir + table['Object8/tile|512x512']), 'utf8'), color);
    assert.equal(existsSync(file(dir + 'tile.webp')), false);
    assert.equal(JSON.parse(readFileSync(file('packs/index.json'))).packs[0].bytes,
      12 + (color === 'grey' ? 0 : color.length));
    return fixed;
  };
  assert.equal(build('grey'), build('orange'));
});

test('a versioned output collision preserves the original manifest and independent source files', t => {
  const tree = fixture(t);
  const { file, write, run } = tree;
  const info = hdPack(tree);
  const base = 'packs/' + info.id + '/';
  const dest = base + 'munew-' + digest('grey') + '.webp';
  const original = readFileSync(file(base + 'pack.json'));
  write('packs/index.json', JSON.stringify({ packs: [info] }));
  write('../.git/munew.json', JSON.stringify({ isolate_assets: true }));
  write(dest, 'local');
  assert.throws(() => run({ MU_PRUNE_PACKS: '1' }), /Conflicting HD texture/);
  assert.deepEqual(readFileSync(file(base + 'pack.json')), original);
  assert.equal(readFileSync(file(dest), 'utf8'), 'local');
  assert.equal(readFileSync(file(base + 'tile.webp'), 'utf8'), 'grey');
});

test('gear catalog resolves isolated slots without claiming another slot or an invalid pack', t => {
  const { dist, write } = fixture(t);
  const raw = gzipSync('helm'), key = digest(raw).slice(0, 32);
  write('munew-gear/Class.json', JSON.stringify({
    '01/Helm': [key, 4, raw.length, [500, 0, 0, 0, 0]],
    '01/Pant': ['a'.repeat(32), 4, raw.length, [0, 0, 500, 0, 0]],
  }));
  write('munew-gear/' + key + '.bin', raw);
  const c = downloadCatalog(dist);
  const id = c.replacement('game-assets/Player/HelmClass01.glb');
  assert.equal(c.variants[id][0], './munew-gear/' + key + '.bin');
  assert.equal(c.replacement('game-assets/Player/ArmorClass01.glb'), undefined);
  assert.equal(c.replacement('game-assets/Player/PantClass01.glb'), undefined);
});
