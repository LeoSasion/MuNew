// Exercise the installed classes after prepare.py --source-only. The scene,
// mesh and animation objects are doubles. Count groups, not CPU/GPU time.
import test from 'node:test';
import { resolve } from 'node:path';
import {stripTypeScriptTypes} from 'node:module';
import {readFileSync} from 'node:fs';
import * as rc from '../client/src/common/rigClips.ts';
import assert from 'node:assert/strict';
class Unit {
  static FromEulerAngles(){return new Unit();}
  static Identity(){return new Unit();}
  static Zero(){return new Unit();}
  static IdentityToRef(){}
  setParent(){}
  copyFrom(){}
  setAll(){}
  set(){}
  getChildMeshes(){return [];}
  dispose(){this.dead = true;}
}
class Obs{
  all=[];
  add(f){this.all.push(f)}
  emit(){this.all.forEach(f=>f())}
}
let made=0,disposed=0;
function group(id){
  made++;
  return {
   id,isStarted:false,isPlaying:false,
   targetedAnimations:[{animation:{getKeys:()=>[{frame:0},{frame:id+1},{frame:2*id+2}],framePerSecond:60}}],
   onAnimationGroupEndObservable:new Obs(),onAnimationGroupLoopObservable:new Obs(),from:0,to:2*id+2,
   start(loop,rate,from,to){this.isStarted = this.isPlaying = true; this.args=[loop,rate,from,to]},
   pause(){this.isPlaying=false},restart(){this.isPlaying=true},
   stop(skip){this.isStarted = this.isPlaying = false;if(!skip)this.onAnimationGroupEndObservable.emit()},
   dispose(){disposed++;this.stop(true)}
  };
}
const folder = resolve(process.argv[2] || 'runtime/client');
for (const mode of ['rig', 'glb']) {
 test('play, pause and release 40 players using ' + mode, async () => {
    const side = mode === 'rig';
    const ctx = {
    ...rc, PLAY_SPEED_TO_RATIO:1, Vector3:Unit, Matrix:Unit, Quaternion:Unit, BoundingBox:Unit, TransformNode:Unit,
    ENUM_WORLD:{}, NO_BLEND_MESH:-1,PlayerClass:{}, PlayerAction:{PLAYER_SKILL_INFERNO:78}, WING_BONE:1, BACK_BONE:2,IMP_BONE:3,LEFT_HAND_BONE:4,RIGHT_HAND_BONE:5,phoenixWingLink:()=>({bone:1}),angleLinkMatrix:()=>null,
    async loadGLTF(){
      const mesh = Object.assign(new Unit(),{name:'player',position:new Unit(),scaling:new Unit()});
      const skeleton = new Unit();
      const animationGroups = side ? rc.rigClips(284,group) : Array.from({length:284},(_,i)=>group(i));
      animationGroups[0].start(true);
      return {mesh,skeleton,animationGroups};
    }
    };
    function read(name, type){
     const js=stripTypeScriptTypes(readFileSync(folder+'/src/common/'+name+'.ts','utf8'),{mode:'transform'})
       .replace(/^(import |export \{).+?;$/gm,'').replaceAll('export ','');
     return Function(...Object.keys(ctx),js+'\n return '+type)(...Object.values(ctx));
    }
    const ModelObject = read('modelObject','ModelObject');
    ctx.ModelObject=ctx.WingObject=ModelObject;
    const PlayerObject = read('playerObject','PlayerObject');
    made=disposed=0;
    let overlaps=0;
    for(let i=0;i<40;i++){
      const p = new PlayerObject({},{});
      for(const name of ['applyBlendMesh','applyBrightMesh','applyMeshAnimation','applyHiddenMesh','applyHideSkin','applyWholeBodyHide','applyShadowHiddenMesh','attachShadow','updateBodyPartClassesAsync']) p[name]=()=>{};
      await p.init({}, {});
      const first=p.gltf.animationGroups;
      assert.equal(p.Ready,true);
      p.playAction(31,true);
      if(first[0].isPlaying)overlaps++;
      assert.equal(first[31].isPlaying,true);
      p.applyAnimationPause(true);
      assert.equal(first[31].isPlaying,false);
      p.applyAnimationPause(false);
      assert.equal(first[31].isPlaying,true);
      assert.equal(p.speedRatioFor(212),p.AnimationSpeed*24*(213/60));
      p.playAction(212,false);
      assert.equal(first[31].isPlaying,false);
      assert.equal(first[212].args[3],213);
      first[31].onAnimationGroupEndObservable.emit();
      assert.equal(p.ActionIterationWasFinished,false);
      first[212].onAnimationGroupEndObservable.emit();
      assert.equal(p.ActionIterationWasFinished,true);
      p.Unload();
      assert.equal(p.gltf,null);
    }
    console.log({mode,made,disposed,overlaps});
    assert.equal(made,40*(side?3:284));
    assert.equal(overlaps, 0);
    assert.equal(disposed, made);
 });
}
