import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gearSparkleRange, showGearSparkle } from '../client/src/common/gearSparkles.ts';

function wearer(x, z) {
  return {netId:2, playerAnimation:{}, transform:{pos:{x,y:0,z}}};
}
const hero = wearer(1, 1);

test('remote glints are unchanged by default and a malformed URL cannot hide them', () => {
  for (const value of ['', '0', '3', '-7', '1e1', '64.1', '65', 'NaN', 'null', ' 8']) {
    const range = gearSparkleRange('?gearSparkleRange='+value);
    assert.equal(range, 0);
    assert.equal(showGearSparkle(range, hero, wearer(50,50), false), true);
  }
  assert.equal(gearSparkleRange('?other=4'),0);
  assert.equal(gearSparkleRange('?other=4&gearSparkleRange=4'),4);
  assert.equal(gearSparkleRange('?gearSparkleRange=64'),64);
});

test('only known remote wearers are candidates, with uncertain positions kept visible', () => {
  const far = wearer(91,15);
  assert.equal(showGearSparkle(8, hero, far, true), false);
  for (const patch of [{localPlayer:true},{netId:undefined},{playerAnimation:undefined},
      {npcType:0},{transform:undefined},wearer(NaN,2),wearer(3,Infinity)]) {
    assert.equal(showGearSparkle(8, hero, {...far,...patch}, false), true);
  }
  for (const missing of [null, undefined, {}, far]) {
    assert.equal(showGearSparkle(8, missing, far, false), true);
  }
});

test('two tiles of hysteresis avoid repeated stop/start at the glint cutoff', () => {
  let running = false;
  const trace = [];
  for (const distance of [13,11,10,11,10,12,12.1,11,10]) {
    running = showGearSparkle(10, hero, wearer(distance+1, 1), running);
    trace.push(running);
  }
  assert.deepEqual(trace,[false,false,true,true,true,true,false,false,true]);
  assert.ok(showGearSparkle(10, hero, wearer(7,9), false));
});

test('a 20 by 20 crowd admits only glints within the opted-in radius at spawn', () => {
  const crowd = Array.from({length:400}, (_,i) => wearer(i % 20 - 9, Math.floor(i/20) - 9));
  const visible = r => crowd.filter(e => showGearSparkle(r, hero, e, false)).length;
  assert.equal(visible(0),400);
  assert.equal(visible(8),197);
});
