import test from 'node:test';
import assert from 'node:assert/strict';
import { replaceInventory } from '../client/src/common/inventorySnapshot.ts';

test('an empty full snapshot on switch or trade empties both grids', () => {
  const bag = ['old', null, 'gear'], stall = ['shop', null];
  assert.equal(replaceInventory([], bag, stall, 4), true);
  assert.deepEqual(bag, [null, null, null]);
  assert.deepEqual(stall, [null, null]);
});

test('equipment, inventory extensions and personal shop use disjoint slots', () => {
  const bag = ['old', 'previous'], stall = ['shop', 'sold'];
  const rows = [{slot:0,item:'helm'}, {slot:2,item:'extension'}, {slot:4,item:'list'}];
  assert.equal(replaceInventory(rows, bag, stall, 3), true);
  assert.deepEqual(bag, ['helm', null, 'extension']);
  assert.deepEqual(stall, [null, 'list']);
});

test('a malformed final row invalidates the snapshot before any stale item is removed', () => {
  const bag = ['safe'], stall = ['shop'];
  for (const slot of [-1, 0, 0.5, 4]) {
    const entries = [{slot:0,item:'item'}, {slot,item:'bad'}];
    assert.equal(replaceInventory(entries, bag, stall, 3), false);
    assert.deepEqual([bag, stall], [['safe'], ['shop']]);
  }
});
