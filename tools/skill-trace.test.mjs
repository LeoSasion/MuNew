import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {skillHarness} from './skill-trace.mjs';

// Snapshot the dispatch boundary for a caster with no bow. This catches
// changes in identity, placement, order, timing and quality tier fan-out.
function round(value) {
  if (value == null) return null;
  assert.ok(Number.isFinite(value), 'invalid cast coordinate or time');
  return Math.round(value * 1e5);
}

function castTrace(h) {
  const rows = [];
  let count = 0;
  for (const key of Object.keys(h.env.SKILL_VISUALS)) {
    const id = Number(key);
    const row = h.env.skillVisualFor(id);
    const modes = row.area && row.travel ? ['area', 'target'] : row.area ? ['area'] : ['target'];
    for (const mode of modes) {
      const {events} = h.cast(id, mode);
      h.flush();
      rows.push([id, mode, events.map(({kind,time,at,opts}) => [
        kind, round(time), round(at?.x), round(at?.y), round(at?.z),
        typeof opts?.model === 'string' ? opts.model : opts?.model?.model,
        opts?.texture, opts?.count, opts?.seconds, opts?.speed,
        round(opts?.to?.x), round(opts?.to?.y), round(opts?.to?.z),
      ])]);
      count += events.length;
    }
  }
  return [rows.length, count, createHash('sha256').update(JSON.stringify(rows)).digest('hex')];
}

// Derived from 912041a, before the weapon-specific visual changes.
const full = [129, 5668, '57cd949e643151be7c271aafb4dd604002691c2a487bd69e3756175815a4bbf0'];
const expected = [
  [129, 4846, '1f2d43e86ad293c6305c4551b9e5b77c04ad0c9522b1f46afdf2295b1662c01a'],
  full,
  full,
];

for (const [tier, trace] of expected.entries()) {
  test('R215 unarmed skill dispatch and delayed effects at tier ' + tier, () => {
    assert.deepEqual(castTrace(skillHarness(tier)), trace);
  });
}
