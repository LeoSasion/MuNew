import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareStarts } from './check-prop-start.mjs';

const spot = (id, x, y, scale = 1) => ({ id, pos: { x: x * 100, y: y * 100, z: 999999 }, scale });
const origin = { x: 0, z: 0 };

test('spawn audit counts the complete hold, with the extra 16 tiles, not just the first eight jobs', () => {
  const records = Array.from({ length: 20 }, (_, id) => spot(id, 56, 0));
  records.push(spot(0, 240, 0), spot(25, 230, 120, 3), spot(26, 250, 3, NaN));
  assert.deepEqual(compareStarts(records, origin, 40),
    { placements: 23, types: 22, grid32: 22, grid8: 22 });
});

test('spawn comparison drops invalid map blocks, ignores elevation and never counts a type twice', () => {
  const records = [spot(0, 1, 1), spot(0, 2, 2), spot(1, 63, 40), spot(2, 64, 0),
    spot(3, NaN, 1), spot(4, 256, 1), spot(5, -1, 1), spot(6, 0, Infinity)];
  assert.deepEqual(compareStarts(records, origin, 40),
    { placements: 4, types: 3, grid32: 2, grid8: 1 });
  assert.deepEqual(compareStarts(records, origin, 480),
    { placements: 4, types: 3, grid32: 3, grid8: 3 });
  assert.deepEqual(compareStarts([], origin, 40),
    { placements: 0, types: 0, grid32: 0, grid8: 0 });
});
