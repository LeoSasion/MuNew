import assert from 'node:assert/strict';
import { test } from 'node:test';
import { minimapWarmer, panelSheets } from '../client/src/libs/mu/spriteDemand.ts';

test('panel list excludes the persistent HUD, shared window chrome and map markers', () => {
  const sheets = new Set(panelSheets);
  assert.equal(sheets.size, panelSheets.length);
  for (const file of ['newui_item_weapon(L).OZT', 'newui_Bt_lock02.OZT', 'newui_Bt_mix.OZT',
    'newui_chainfo_btn_master.OZT', 'newui_Party_Lifebar02.OZJ']) assert.ok(sheets.has(file));
  for (const file of ['newui_menu01.OZJ', 'newui_menu_blue.OZJ', 'newui_skillbox.OZJ',
    'mini_map_ui_cha.OZT', 'newui_item_box.OZT', 'newui_exit_00.OZT', 'newui_myquest_Line.OZT'])
    assert.ok(!sheets.has(file));
});

test('an inactive corner map avoids even the catalog lookup and a packed picture skips the TGA', async () => {
  const calls = [];
  const warmer = minimapWarmer(async path => { calls.push(path); return 'packed.webp'; },
    async () => { throw Error('unexpected raw file'); });
  await warmer.start('hidden', () => false);
  await warmer.start('visible', () => true);
  assert.deepEqual(calls, ['visible']);
});

test('suppress duplicate hints, a foreground read and stale completions across A-B-A warps', async () => {
  const pending = [], reads = [];
  const warmer = minimapWarmer(() => new Promise(resolve => pending.push(resolve)),
    async path => { reads.push(path); });
  const wanted = () => true;
  const first = warmer.start('A', wanted);
  await warmer.start('A', wanted);
  assert.equal(pending.length, 1);
  warmer.reset();
  const second = warmer.start('B', wanted);
  warmer.reset();
  const third = warmer.start('A', wanted);
  pending[1]();
  pending[0]();
  await Promise.all([first, second]);
  assert.deepEqual(reads, []);
  await warmer.start('A', wanted);
  assert.equal(pending.length, 3);
  pending[2]();
  await third;
  assert.deepEqual(reads, ['A']);

  let visibleRead = false;
  const late = warmer.start('C', () => !visibleRead);
  visibleRead = true;
  pending[3]();
  await late;
  assert.deepEqual(reads, ['A']);
});

test('a failed speculative read never blocks a later hint', async () => {
  let attempts = 0;
  const warmer = minimapWarmer(async () => undefined, async () => {
    if (++attempts === 1) throw Error('offline');
  });
  await assert.rejects(warmer.start('A', () => true), /offline/);
  await warmer.start('A', () => true);
  assert.equal(attempts, 2);
});
