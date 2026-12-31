// Exercise real cast callbacks in the same path and tail order as spawnPathSet.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import test from 'node:test';

class Vector3 {
  constructor(x = 0, y = 0, z = 0) { this.set(x, y, z); }
  clone() { return new Vector3(this.x, this.y, this.z); }
  static Zero() { return new Vector3(); }
  set(x, y, z) { Object.assign(this, { x, y, z }); return this; }
  copyFrom({ x, y, z }) { return this.set(x, y, z); }
}

const effects = {}, lighting = {};
let now, reads, interpolations, bones;
const pending = [];
const matrix = { multiply: () => matrix };
const fixture = {
  Matrix: { RotationX: () => matrix, RotationY: () => matrix, RotationZ: () => matrix },
  Quaternion: { FromRotationMatrix: () => ({ toEulerAngles: Vector3.Zero }) },
  delay: (seconds, fn) => pending.push({ seconds, fn }),
  playCombat() {}, playSfx() {}, stopCombat() {}, playLandingSound() {},
  novaStageOf: e => e, storeRef: () => ({}),
  bonePos: (caster, bone, out) => { bones++; return out.set(caster.x, bone, caster.z); },
  lerp: (a, b, t) => { interpolations++; return a + (b - a) * t; },
  entityGone: caster => !!caster.gone,
  Vector3, effects, lighting, PlayerAction: { PLAYER_ATTACK_STRIKE: 1, PLAYER_SKILL_SLEEP: 3, PLAYER_SKILL_SLEEP_FENRIR: 5 }, TEX: { spark3: 'spark3' }, MODEL: {}, RGBS: { white: [1, 1, 1] },
  fxNow: () => { reads++; return now; },
  entityYaw: caster => caster.yaw,
  entityPos: (caster, height, out) => out.set(caster.x, height, caster.z),
  effectLight: (...args) => args,
  scaleRGB: (rgb, scale) => rgb.map(v => v * scale),
};

// Load module-level recipes without starting Babylon. Keep private cast helpers out of the production API.
async function load(name, extra = '') {
  const file = new URL('../client/src/common/skillVisuals/' + name + '.ts', import.meta.url);
  const code = stripTypeScriptTypes(readFileSync(file, 'utf8'), { mode: 'transform' })
    .replace(/^import (\{[^}]+\}) from .*;/gm, 'const $1 = globalThis.castFixture;');
  globalThis.castFixture = fixture;
  try {
    const mod = await import('data:text/javascript,' + encodeURIComponent(code + '\n' + extra + '\n//# sourceURL=' + file.href));
    Object.assign(fixture, mod);
    return mod;
  } finally {
    delete globalThis.castFixture;
  }
}
const { repeatTicks, repeat } = await load('shared');
const { summonerSkills } = await load('summoner');
const { iceStormGraded, novaBurst } = await load('wizard', 'export { iceStormGraded, novaBurst };');
const { darkLordSkills } = await load('darkLord');
const { spearCone, spearFlares } = await load('knight', 'export { spearCone, spearFlares };');
const { hydra } = await load('misc', 'export { hydra };');

function sample({ paths, maxTails }, tick) {
  now = tick * 0.04;
  reads = 0;
  const points = [];
  for (let k = 0; k < paths.count; k++) {
    for (let j = 0; j <= maxTails; j++) {
      const out = new Vector3();
      if (paths.fill(k, j, out)) points.push(out);
    }
  }
  assert.equal(reads, 1);
  return points;
}

test('Impale keeps the closed head slots and ten staggered pairs of flares', t => {
  let joint;
  effects.spawn = (_, scene, at, opts) => { joint = opts; };
  now = 0;
  const random = t.mock.method(Math, 'random', () => 0);
  spearCone({ caster: { x: 5, z: 2, yaw: 0 } });
  assert.equal(random.mock.callCount(), 20);
  assert.equal(joint.width, 0.5);
  const sin = t.mock.method(Math, 'sin');
  const points = sample(joint, 0);
  assert.equal(sin.mock.callCount(), 4);
  assert.equal(points.length, 400);
  assert.deepEqual(points[0], points[197]);
  assert.notDeepEqual(points[197], points[198]);
  assert.deepEqual(points[198], points[199]);
  assert.equal(points[0].z, 1.46);
  assert.equal(sample(joint, 9).length, 4000);
  assert.equal(sample(joint, 18).length, 400);
  assert.equal(sample(joint, 19).length, 0);
});

test('Death Stab reserves future flares and closes the trailing slots on the first point', () => {
  let joint;
  effects.spawn = (_, scene, at, opts) => { joint = opts; };
  const flares = [{ emitter: new Vector3(), forward: { x: 1, z: 0 }, born: 5, phase: 0 }];
  spearFlares({}, 0, flares, 2, 1);
  assert.equal(joint.width, 1);
  assert.equal(sample(joint, 4).length, 0);
  const points = sample(joint, 5);
  assert.equal(points.length, 50);
  assert.equal(points[0].x, 0.4);
  assert.equal(points[9].x, 0.04);
  assert.deepEqual(points[9], points[49]);
  flares.push({ ...flares[0], born: 6 });
  assert.equal(sample(joint, 6).length, 100);
  assert.equal(sample(joint, 11).length, 50);
  assert.equal(sample(joint, 12).length, 0);
});

test('Hydra shares the 180 card options and retains tier-specific lights and cores', () => {
  for (const graded of [false, true]) {
    const cards = [], lights = [], beams = [];
    effects.spawn = (type, scene, at, opts) => {
      if (opts.texture === 'spark3') cards.push(opts);
      if (type === 'joint') beams.push(opts);
    };
    lighting.flash = (scene, light, opts) => lights.push(opts.position);
    for (let n = 0; n <= 2; n++) hydra(n, new Vector3(), { caster: { yaw: 0 } }, graded);
    assert.equal(cards.length, 180);
    assert.equal(new Set(cards).size, 1);
    assert.equal(cards[0].size, graded ? 3 : 5.12);
    assert.equal(beams.length, graded ? 9 : 0);
    assert.equal(lights.length, graded ? 9 : 18);
  }
});

test('Force Wave captures the packet skill, waits for the strike and keeps its glow on the lance', () => {
  const followers = [], lights = [];
  effects.spawn = (type, scene, at, opts) => {
    if (opts.follow) followers.push(opts.follow);
  };
  lighting.skillStrike = (scene, skill) => lights.push(skill);
  const modelObject = { CurrentAction: 1, actionFrame: () => 2 };
  const caster = { x: 0, z: 0, yaw: 0, modelObject, transform: { pos: new Vector3() } };
  const c = { caster, base: 66, target: { transform: {} } };
  now = 0;
  darkLordSkills[66].enhanced.area(new Vector3(), c);
  assert.equal(followers.length, 0);
  assert.equal(pending.length, 1);
  c.base = 60;
  modelObject.actionFrame = () => 3;
  pending.shift().fn();
  assert.deepEqual(lights, [66]);
  assert.deepEqual(pending.map(job => job.seconds), [0, 0.04, 0.08, 0.12, 0.16]);
  assert.equal(followers.length, 2);
  assert.equal(followers[0], followers[1]);
  assert.equal(followers[0](new Vector3()).z, -0.48);
  now = 0.16;
  assert.equal(followers[1](new Vector3()).z, -1.2);
  pending.length = 0;
});

test('anchored timers share a callback, while positional repeats keep their own snapshots', () => {
  const times = [], action = () => times.push(now);
  pending.length = now = 0;
  repeatTicks(0, action);
  repeatTicks(4, action);
  assert.deepEqual(times, [0]);
  assert.deepEqual(pending.map(p => p.seconds), [.04, .08, .12]);
  for (const event of pending.splice(0)) {
    assert.equal(event.fn, action);
    now = event.seconds;
    event.fn();
  }
  assert.deepEqual(times, [0, .04, .08, .12]);
  const at = new Vector3(4), snapshots = [];
  repeat(3, .04, point => { snapshots.push(point.x); point.x++; })(at, {});
  at.x = 7;
  for (const event of pending.splice(0)) event.fn();
  assert.deepEqual(snapshots, [4, 4, 4]);
});

test('ice shards interpolate once per sample for all eight consumers without sharing mutable output', t => {
  t.mock.method(Math, 'random', () => .5);
  const sources = [];
  effects.spawn = (_, scene, at, opts) => { if (opts.follow) sources.push(opts.follow); };
  lighting.skillSpot = () => {};
  pending.length = now = 0;
  iceStormGraded(new Vector3(), { caster: { yaw: 0 }, scene: {} });
  assert.equal(sources.length, 80);
  now = .02;
  interpolations = 0;
  for (let i = 0; i < sources.length; i += 8) {
    const expected = sources[i](new Vector3());
    const origin = 6 + (i / 8) * .25;
    assert.equal(expected.y, (origin + Math.fround(origin - .45)) / 2);
    for (const follow of sources.slice(i + 1, i + 8)) {
      const out = new Vector3();
      assert.equal(follow(out), out);
      assert.deepEqual(out, expected);
      out.x += 100;
    }
  }
  assert.equal(interpolations, 30);
  now = .04;
  assert.equal(sources[0](new Vector3()).y, Math.fround(5.55));
  assert.equal(interpolations, 33);
  pending.length = 0;
});

test('full Nova keeps all four waves and the slower ring with shared light and size curves', t => {
  t.mock.method(Math, 'random', () => .5);
  const heads = [];
  effects.spawn = (type, scene, at, opts) => { if (type === 'sprite') heads.push(opts); };
  pending.length = now = 0;
  novaBurst(new Vector3(), { caster: { x: 1, z: 2, netId: 12, transform: {} } });
  const start = pending.shift();
  assert.equal(start.seconds, 14 * .04);
  now = start.seconds;
  start.fn();
  assert.deepEqual(pending.map(p => p.seconds), [.16, .32, .48]);
  for (const event of pending.splice(0)) { now = start.seconds + event.seconds; event.fn(); }
  assert.equal(heads.length, 180);
  assert.equal(new Set(heads.map(o => o.sizeAt)).size, 1);
  assert.equal(new Set(heads.map(o => o.intensity)).size, 1);
  assert.equal(heads[0].sizeAt(.5), 6);
  assert.equal(heads[0].intensity(.5), 1);
  now += .2;
  assert.ok(heads[108].follow(new Vector3()).z < heads[109].follow(new Vector3()).z);
});

test('summoner hand cards share a moving anchor and release the light when the clip exits', () => {
  const caster = { x: 1, z: 2, playerAnimation: { action: 3 } };
  const cards = [], lights = [];
  let stops = 0;
  effects.spawn = (type, scene, at, opts) => cards.push(opts);
  lighting.flash = (scene, recipe, opts) => { lights.push(opts); return { stop() { stops++; } }; };
  bones = 0;
  summonerSkills[221].enhanced.cast(new Vector3(), { caster });
  assert.equal(cards.length, 7);
  assert.equal(bones, 1);
  assert.deepEqual(lights[0].position, { x: 1, y: 37, z: 2 });
  caster.x = 6;
  const point = {};
  lights[0].follow(point);
  assert.equal(point.x, 6);
  assert.equal(stops, 0);
  caster.playerAnimation.action = 6;
  assert.ok(cards.every(c => c.until()));
  lights[0].follow(point);
  assert.equal(stops, 1);
  caster.playerAnimation.action = 5;
  summonerSkills[220].cast(new Vector3(), { caster });
  assert.equal(lights.length, 1);
  assert.ok(cards.slice(7, 11).every(c => c.blend === 'subtract'));
});

test('Weakness rain reuses its scales without mixing origins between simultaneous casts', t => {
  t.mock.method(Math, 'random', () => .6);
  const drops = [];
  effects.spawn = (type, scene, point, opts) => { if (type === 'sprite') drops.push([point.x, opts]); };
  pending.length = 0;
  for (const x of [2, 17]) {
    const caster = { x, z: 1 };
    summonerSkills[221].impact(new Vector3(), { caster });
    const landing = pending.pop();
    assert.equal(landing.seconds, 14 * .04);
    landing.fn();
    caster.x = 99;
  }
  assert.equal(pending.length, 2 * (23 + 39));
  assert.equal(new Set(pending.map(p => p.fn)).size, 4);
  for (const event of pending.splice(0)) event.fn();
  assert.equal(new Set(drops.map(p => p[1])).size, 3);
  for (const x of [2.5, 17.5]) assert.equal(drops.filter(p => p[0] === x).length, 24 * 2 + 40);
});
