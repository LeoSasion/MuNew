import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { attachUpdates } from '../client/tools/downloadCatalog.ts';
import { recommendation, asProfile } from '../client/src/common/downloadProfiles.ts';
import { profileLabels } from '../client/src/common/profileLabels.ts';
import { downloadPlan } from '../client/src/common/downloadPlan.ts';
import { warmDownloads } from '../client/src/common/warmDownloads.ts';
import { installedLanguages, installedVersions } from '../client/src/common/installedAssets.ts';

const groups = [1, 2, 3, 7, 12].map(world => ({ kind: 'map', id: 'map:' + world, world }));
const root = './game-assets/';
const hints = { worlds: [99, 12, 7], worn: ['Player/HelmMale75.glb'], seen: ['Skill/active.glb'] };

test('presets keep rigs and known equipment, use installed maps, and respect full selection', () => {
  const quick = recommendation('quick', groups, hints);
  const standard = recommendation('standard', groups, hints);
  assert.deepEqual([...quick.suggested], ['map:12']);
  assert.deepEqual([...standard.suggested].sort(), ['map:1', 'map:12', 'map:7']);
  assert.equal(recommendation('full', groups).suggested.size, groups.length);
  assert.equal(recommendation('custom', groups).includeCore, undefined);
  assert.equal(recommendation('full', groups).includeCore, undefined);
  assert.equal(quick.signature, recommendation('quick', groups, { ...hints, seen: [] }).signature);
  assert.notEqual(standard.signature, recommendation('standard', groups, { ...hints, seen: [] }).signature);
  assert.notEqual(quick.signature, recommendation('quick', groups, { ...hints, worn: [] }).signature);
  assert.equal(asProfile('typo'), 'custom');
  for (const url of ['Player/player.glb', 'Player/ArmorClass301.glb', 'Player/HelmMale75.glb',
    'NPC/tables.bin', 'Logo/scene.glb', 'Other/custom.glb']) assert.ok(quick.includeCore(root + url));
  for (const url of ['NPC/guard.glb', 'Player/ArmorElfC02.glb', 'Instrument/demo.ogg', 'Skill/active.glb',
    'Item/Sword01.glb', 'Item/Event/Sword01.glb']) assert.ok(!quick.includeCore(root + url));
  assert.ok(quick.includeCore('./game-assets-v097d/Item/other.glb'));
  assert.ok(standard.includeCore(root + 'Skill/active.glb'));
  assert.ok(standard.includeCore(root + 'Item/Sword01.glb'));
  assert.ok(!standard.includeCore(root + 'Item/Event/Sword01.glb'));
  assert.equal(profileLabels('zh').options[1].label, '极速进入');
  assert.equal(profileLabels('unknown').options.length, 4);
});

test('partial core keeps revision offsets, drops stale old equipment, and upgrades without refetching hits', async t => {
  const dir = mkdtempSync('./profiles-');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const parts = new Map([['ArmorMale02.glb', 'edit'], ['player.glb', 'base'], ['HelmMale75.glb', 'keep']]);
  const folder = root + 'Player/';
  mkdirSync(join(dir, folder), { recursive: true });
  for (const [name, data] of parts) writeFileSync(join(dir, folder, name), data);
  const group = { id: 'core', kind: 'core', dirs: [[folder, [...parts.keys()].map(n => [n, 4])]] };
  attachUpdates(dir, join(dir, 'assets-index.json'), group);
  const index = { variants: [], groups: [group] };
  const store = new Map([[folder + 'ArmorMale02.glb', 'stale'], [folder + 'HelmMale75.glb', 'keep']]);
  const cache = {
    match: async k => store.has(k) ? new Response(store.get(k)) : undefined,
    put: async (k, res) => store.set(k, Buffer.from(await res.arrayBuffer())),
    delete: async k => store.delete(k),
  };
  const calls = [];
  t.mock.method(globalThis, 'fetch', async url => {
    calls.push(url);
    return new Response(readFileSync(join(dir, url)));
  });
  async function run(mode) {
    const { includeCore } = recommendation(mode, index.groups, hints);
    const plan = downloadPlan(index, index.groups, {}, () => false, { includeCore });
    const estimate = downloadPlan(index, index.groups, {}, () => false, { includeCore, estimate: true });
    let progress = 0;
    const { failed } = await warmDownloads(plan, cache, new AbortController().signal, 3, n => { progress += n; });
    assert.equal(failed.size, 0);
    assert.equal(progress, estimate.total);
  }
  await run('quick');
  assert.deepEqual(calls.slice(1), [folder + 'player.glb']);
  assert.equal(store.has(folder + 'ArmorMale02.glb'), false);
  assert.equal(store.get(folder + 'HelmMale75.glb'), 'keep');
  await run('quick');
  assert.equal(calls.length, 2);
  await run('full');
  assert.deepEqual(calls.slice(2), [folder + 'ArmorMale02.glb']);
  assert.equal(store.get(folder + 'ArmorMale02.glb').toString(), 'edit');
  await run('full');
  assert.equal(calls.length, 3);
});

test('deferred GLBs cannot bias shared model costs or leak requests through the model graph', () => {
  const body = './munew-models/' + 'a'.repeat(32) + '.bin';
  const catalog = './munew-models/Item.json';
  const index = { variants: [[catalog, 20, null, 'b'.repeat(32)], [body, 45], [body.replace('a'.repeat(32), 'c'.repeat(32)), 900]] };
  const core = { kind: 'core', id: 'core', dirs: [[root + 'Item/', [
    ['Sword01.glb', 300, 80, [0, 1]], ['Unused.glb', 200, 100, [0, 2]],
  ]]] };
  const { includeCore } = recommendation('standard', [core], hints);
  const p = downloadPlan(index, [core], { gzip: true, models: true }, () => false, { includeCore });
  assert.deepEqual([...p.jobs.keys()], [body]);
  assert.equal(p.total, 65);
  assert.equal(p.models.size, 1);
  assert.equal(core.dirs[0][1].length, 2);
});

test('local recommendations are bounded, validated against paths and erased with the cache', async t => {
  const data = new Map();
  globalThis.localStorage = { getItem: k => data.get(k), setItem: (k, v) => data.set(k, v), removeItem: k => data.delete(k) };
  t.after(() => { delete globalThis.localStorage; });
  const m = await import('../client/src/common/downloadProfiles.ts?local');
  try {
    m.rememberWorld(12);
    m.rememberModel(root + 'Item/worn.glb', true);
    m.rememberModel(root + 'Item/../evil.glb', true);
    m.rememberModel('https://example.org/Item/misc.glb', true);
    for (let i = 0; i < 110; i++) m.rememberModel(root + 'NPC/person' + i + '.glb');
    const quick = m.recommendation('quick', groups);
    assert.ok(quick.includeCore(root + 'Item/worn.glb'));
    assert.deepEqual([...quick.suggested], ['map:12']);
    assert.equal(quick.includeCore(root + 'Item/../evil.glb'), false);
    assert.equal(m.recommendation('standard', groups).includeCore(root + 'NPC/person0.glb'), false);
    assert.equal(m.recommendation('standard', groups).includeCore(root + 'NPC/person109.glb'), true);
  } finally { m.forgetRecent(); }
  assert.deepEqual([...m.recommendation('quick', groups).suggested], ['map:1']);
  assert.equal(m.recommendation('quick', groups).includeCore(root + 'Item/worn.glb'), false);
});

test('selective edition metadata gates version and language choices without affecting normal installs', t => {
  const versions = [{ id: 'season6' }, { id: 'v097d' }];
  const languages = [{ code: 'en' }, { code: 'zh' }, { code: 'fr' }];
  assert.equal(installedVersions(versions), versions);
  assert.equal(installedLanguages(languages, 'season6'), languages);
  const tags = new Map([['editions', 's6'], ['languages-s6', 'Eng Chi'], ['languages-v097d', 'Eng']]);
  globalThis.document = { querySelector: selector => {
    const name = /^meta\[name="munew-(.+)"\]$/.exec(selector)[1];
    return tags.has(name) ? { content: tags.get(name) } : null;
  } };
  t.after(() => { delete globalThis.document; });
  assert.deepEqual(installedVersions(versions), versions.slice(0, 1));
  assert.deepEqual(installedLanguages(languages, 'season6'), languages.slice(0, 2));
  tags.set('editions', 'v097d');
  assert.deepEqual(installedVersions(versions), versions.slice(1));
  assert.deepEqual(installedLanguages(languages, 'v097d'), languages.slice(0, 1));
  tags.set('editions', 'unsupported');
  assert.throws(() => installedVersions(versions));
});

test('extras already in the base plan do not inflate the estimate or create jobs', () => {
  const group = { id: 'core', kind: 'core', dirs: [['./', [['base', 100, 30]]]] };
  for (const extras of [['./base'], ['./base','./next','./next']]) {
    const plan = estimate => downloadPlan({ variants: [] }, [group], { gzip: true },
      () => true, { extras, extraBytes: 120, estimate });
    const estimated = plan(true);
    assert.equal(estimated.total, plan(false).total);
    assert.equal(estimated.total, extras.length === 1 ? 30 : 150);
    assert.equal(estimated.jobs.size, 0);
  }
});

test('shared model choices retain ordered repeated parts and reject invalid image links', () => {
  const key = '1'.repeat(32), dir = './munew-models/';
  const variants = [[dir+'Item.json', 6, null, key], [dir+key+'.bin', 12], [dir+key+'.img', 24]];
  const ids = Object.freeze([0,1,2,2]);
  const group = { id: 'core', kind: 'core', dirs: [[root+'Item/', [
    ['Sword01.glb', 100, 0, ids], ['Helm.glb', 120, 0, [0,1,1]], ['Hat.glb', 90, 0, [0,1,5]],
  ]]] };
  for (const estimate of [false,true]) {
    const p = downloadPlan({variants}, [group], {models:true}, () => false, {estimate});
    assert.equal(p.total, 42 + 120 + 90);
    assert.equal(p.costs.get('core'), p.total);
    assert.equal(p.jobs.size, estimate ? 0 : 4);
    if (!estimate) assert.deepEqual(p.models.get(root+'Item/Sword01.glb').parts,
      [variants[1][0],variants[2][0],variants[2][0]]);
  }
});
