import test from 'node:test';
import assert from 'node:assert/strict';
import { skillHarness, V } from './skill-trace.mjs';

const h = skillHarness(2);
const volley = (id, num, source=h) => {
  const area = [24,235,52,270,414,416,418,411,431].includes(id);
  const {events,reads,target}=source.cast(id,area?'area':'target',num==null?undefined:{num});
  const shots=events.filter(e=>e.kind==='projectile');
  return {shots,events,reads,target};
};

test('resolve the equipped arrow once per fan, including master skill aliases', () => {
  for (const id of [24,414,418,235,411,431,52,416]) {
    const {shots,reads}=volley(id,12);
    const count = {24:3,235:5,52:1}[h.env.baseSkill(id)];
    assert.equal(reads,1);
    assert.equal(shots.length,count);
    assert.equal(shots[0].opts.model.model,'arrowThunder');
    for(const {opts} of shots) {
      assert.equal(opts.speed,17.5);
      assert.equal(opts.model,shots[0].opts.model);
    }
    assert.ok(Math.abs(shots.reduce((x,e)=>x+e.opts.to.x,0))<1e-10);
    assert.equal(shots[(count-1)/2].opts.to.z,6);
  }
});

test('ice, poison and impact arrows retain their own payloads without contaminating another caster', () => {
  for(const id of [46,51,424,427,434]) {
    const prior = h.env.skillVisualFor(id).travel;
    const model = {...prior.model};
    const shot = volley(id,13).shots[0];
    assert.equal(shot.opts.model.model,'arrowWing');
    assert.equal(shot.opts.model.colour,model.colour);
    assert.equal(shot.opts.trail,prior.trail);
    assert.equal(shot.opts.speed,prior.speed);
    assert.deepEqual(volley(id,999).shots[0].opts.model,model);
    assert.deepEqual(volley(id).shots[0].opts.model,model);
    assert.deepEqual(prior.model,model);
  }
});

test('impact drops a despawned target, live ice arrow arrives with both ice models', () => {
  for(const gone of [false,true]) {
    const {shots,target,events}=volley(51,12);
    target.gone=gone;
    shots[0].opts.onArrive(new V(0,1,5));
    assert.equal(events.filter(e=>e.opts?.model==='ice').length,gone?0:2);
  }
});

test('archery opt-out keeps original fans, plain shots still read weapons and Phoenix is independent', () => {
  const old=skillHarness(0,{search:'?originalArrows=1'});
  assert.equal(volley(24,12,old).shots[0].opts.model.model,'arrow');
  assert.equal(volley(52,12,old).shots[0].opts.model.model,'arrowSteel');
  assert.equal(old.cast(0,'plain',{num:12}).events.find(e=>e.kind==='projectile').opts.model.model,'arrowThunder');
  const {shots,reads}=volley(270,12);
  assert.equal(reads,0);
  assert.equal(shots[0].opts.model.model,'phoenixShot');
  assert.equal(shots[0].opts.model.scale,1.5);
});
