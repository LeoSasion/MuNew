import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { registerHooks, stripTypeScriptTypes } from 'node:module';
import { bindClips, loadedClips, rigClips } from '../client/src/common/rigClips.ts';

test('a sidecar binds the rest clip immediately and later indices exactly once', () => {
  const created = [], bound = [];
  const clips = rigClips(284, i => {
    const group = { i };
    created.push(i);
    return group;
  });
  assert.ok(Array.isArray(clips));
  assert.equal(clips.length, 284);
  const first = clips[0];
  bindClips(clips, (clip, i) => {
    // The timing callback may itself request the same animation.
    assert.equal(clip, clips[i]);
    bound.push(i);
  });
  assert.equal(clips[0], first);
  assert.equal(clips[283].i, 283);
  assert.equal(clips[1].i, 1);
  assert.equal(clips[283], clips.at(-1));
  for (const k of ['02','-0','lengthx', NaN, 1.5, '1e0', -1, 284]) assert.equal(clips[k], undefined);
  const released = loadedClips(clips).map(clip => clip.i);
  assert.deepEqual(released, [0,283,1]);
  assert.deepEqual(created, released);
  assert.deepEqual(bound, released);
});

test('legacy groups and explicit full traversal keep their original order', () => {
  const plain = ['idle', 'move', 'hit'], visited = [];
  bindClips(plain, (name, i) => visited.push([name, i]));
  assert.deepEqual(visited, plain.map((s, i) => [s, i]));
  assert.equal(loadedClips(plain), plain);
  const table = rigClips(3, i => plain[i]);
  assert.deepEqual(table.map(s => s), plain);
  assert.deepEqual([...table], plain);
});

test('the 284-action player sidecar creates only played groups, with shared keys and independent targets', async t => {
  let groups = 0;
  class Animation {
    constructor(name) { this.name = name; }
    setKeys(keys) { this.keys = keys; }
  }
  class AnimationGroup {
    targetedAnimations = [];
    constructor(name) { groups++; this.name = name; }
    addTargetedAnimation(animation,target) { this.targetedAnimations.push({animation,target}); }
    start() { this.started = true; }
  }
  const targets = Array.from({length:100}, (_, i) => ['t'+i, i % 2 === 0]);
  const clips = Array.from({length:284}, (_, i) => ['c'+i, 0, 2, Array(100).fill(2)]);
  const data = new Float32Array([0,0.125,1,2,3,4,5,6,7,8]);
  const meta = JSON.stringify({scene:{},size:data.byteLength,targets,clips});
  const header = Buffer.from(meta.padEnd(Math.ceil(meta.length/4)*4));
  const size = Buffer.alloc(4);
  size.writeUInt32LE(header.length);
  const packed = gzipSync(Buffer.concat([size, header, new Uint8Array(data.buffer)]));
  const root = () => {
    const transformNodes = targets.map(([name]) => ({name}));
    return {transformNodes,getDescendants: () => transformNodes};
  };
  const loaderUrl = new URL('../client/src/common/playerRig.ts', import.meta.url);
  const source = 'data:text/javascript,' + encodeURIComponent(
    'export const {Animation, AnimationGroup, Vector3, Quaternion, SceneLoader} = globalThis.rigTest;');
  const hooks = registerHooks({ resolve(name, ctx, next) {
    if (ctx.parentURL !== loaderUrl.href) return next(name,ctx);
    if (name === './rigClips') return next('./rigClips.ts',ctx);
    return {url:source,shortCircuit:true};
  },load(url,ctx,next) {
    if (url !== loaderUrl.href) return next(url,ctx);
    const source = stripTypeScriptTypes(readFileSync(loaderUrl,'utf8'), {mode:'transform'});
    return {format:'module',source,shortCircuit:true};
  }});
  t.after(() => { hooks.deregister(); delete globalThis.rigTest; });
  globalThis.rigTest = {
    Animation, AnimationGroup, SceneLoader: {LoadAssetContainerAsync: root},
    Vector3: {FromArray: (a,i) => [...a.slice(i,i+3)]},
    Quaternion: {FromArray: (a,i) => [...a.slice(i,i+4)]},
  };
  t.mock.method(globalThis, 'fetch', async () => new Response(packed));
  const { loadRig, attachRig } = await import(loaderUrl.href);
  const template = await loadRig('Player/player.glb',{});
  assert.ok(template);
  assert.equal(attachRig({},root(),{}), undefined);
  const players = Array.from({length:40}, () => attachRig(template,root(),{}));
  for (const list of players) {
    list[0].start();
    const indices = [];
    bindClips(list, (_, i) => indices.push(i));
    list[31].start();
    list[31].start();
    list[212].start();
    assert.deepEqual(indices,[0,31,212]);
    assert.equal(list[31].targetedAnimations.length,100);
    assert.equal(loadedClips(list).length,3);
  }
  assert.equal(groups,120);
  const a = players[0][31].targetedAnimations;
  const b = players[1][31].targetedAnimations;
  assert.notEqual(a[0].target,b[0].target);
  assert.equal(a[0].animation,b[0].animation);
  assert.deepEqual(a[0].animation.keys[1], {frame:7.5,value:[5,6,7,8]});
  assert.deepEqual(a[1].animation.keys[1], {frame:7.5,value:[4,5,6]});
});
