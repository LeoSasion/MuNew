import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { audit, summarizeRuns } from './audit-assets.mjs';

test('separate shipped bytes and cold selections, counting shared replacements and revisions once', t => {
  const root = mkdtempSync(join(process.cwd(), 'munew-audit-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const index = {
    sidecars: true,
    variants: [['./munew-sprites/' + 'a'.repeat(24) + '.webp', 7, 1], ['./munew-sprites/index.json', 5]],
    groups: [
      { id: 'core', kind: 'core', dirs: [['./Data/', [['a.ozt', 100, 50, 0]]]], updates: ['x', 4] },
      { id: 'language:Chi', kind: 'language', dirs: [['./Data/Local/Chi/', [['text.bmd', 99, 30]]]] },
      { id: 'map:1', kind: 'map', world: 1, dirs: [['./Data/World1/', [['b.ozt', 100, 50, 0], ['c.map', 90]]]],
        updates: ['x', 4] },
      { id: 'icons', kind: 'icons', dirs: [], iconList: ['y', 8], transfer: 120 },
    ],
  };
  const raw = JSON.stringify(index);
  writeFileSync(join(root, 'assets-index.json'), raw);
  writeFileSync(join(root, 'assets-index-v097d.json'), raw);
  mkdirSync(join(root, 'packs'));
  writeFileSync(join(root, 'packs/test.webp'), 'sample');
  writeFileSync(join(root, 'test.glb'), Buffer.alloc(100));
  writeFileSync(join(root, 'test.glb.gz'), Buffer.alloc(70));
  const { dist, coldBytes, observed } = audit(root);
  assert.equal(dist.files, 5);
  assert.equal(dist.bytes, raw.length * 2 + 176);
  assert.equal(dist.categories.find(c => c.group === 'hd').bytes, 6);
  assert.equal(observed, null);
  const min = raw.length + 7 + 5 + 4 + 30;
  const compare = { maps: ['map:1'], bytes: min + 90, unrestrictedSameMaps: min + 90, savedPercent: 0 };
  assert.deepEqual(coldBytes.season6, { language: 'Chi', coreAndLanguage: min,
    presets: { quick: compare, standard: compare },
    withWorld1: min + 90, allGroups: min + 90 + 128 });
  assert.equal(coldBytes.v097d.coreAndLanguage, raw.length + 50 + 4 + 30);
  assert.equal(audit(root, 'Jpn').coldBytes.season6.withWorld1, null);
  assert.equal(audit(root, 'Eng').coldBytes.season6.coreAndLanguage, min - 30);
});

test('measure only complete transfers while keeping valid world readiness by mode and quality', () => {
  const row = { valid: true, mode: 'webgl', tier: 1, worldReadyMs: 140,
    startup: { encodedBodyBytes: 1500, pending: 0, unknownSize: 0, failed: 0 } };
  const [gl, gpu, low] = summarizeRuns([
    row, { ...row, worldReadyMs: 190, startup: { ...row.startup, pending: 3 } },
    { ...row, valid: false, worldReadyMs: 1 },
    { ...row, mode: 'webgpu', startup: { ...row.startup, unknownSize: 1 } },
    { ...row, tier: 0, valid: false },
  ]);
  assert.deepEqual(gl, { modeAndTier: 'webgl/1', samples: 3, valid: 2, completeTransfers: 1,
    worldReadyMsMedian: 165, heroResponseBytesMedian: 1500 });
  assert.equal(gpu.heroResponseBytesMedian, null);
  assert.equal(low.worldReadyMsMedian, null);
});
