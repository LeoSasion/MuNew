// Dispatch the client's visual recipes with deterministic effect, clock and world
// boundaries. The trace describes requests; GPU, particles and audio do not run.
import { stripTypeScriptTypes } from 'node:module';
import { readFileSync } from 'node:fs';

export class V {
  constructor(x = 0, y = 0, z = 0) { this.set(x, y, z); }
  set(x, y, z) { this.x = x; this.y = y; this.z = z; return this; }
  static Zero() { return new V(); }
  static Distance(a, b) { return Math.hypot(a.x-b.x, a.y-b.y, a.z-b.z); }
  static LerpToRef(a, b, t, out) { return out.set(a.x+(b.x-a.x)*t, a.y+(b.y-a.y)*t, a.z+(b.z-a.z)*t); }
  clone() { return new V(this.x, this.y, this.z); }
  copyFrom(p) { return this.set(p.x, p.y, p.z); }
  add(p) {return this.clone().addInPlace(p);}
  addInPlaceFromFloats(x,y,z) {return this.set(this.x+x,this.y+y,this.z+z);}
  scaleToRef(s,out) {return out.copyFrom(this).scaleInPlace(s);}
  addInPlace(p) { return this.set(this.x+p.x, this.y+p.y, this.z+p.z); }
  subtractInPlace(p) { return this.set(this.x-p.x, this.y-p.y, this.z-p.z); }
  subtract(p) { return this.clone().subtractInPlace(p); }
  scale(s) {return this.clone().scaleInPlace(s);}
  scaleInPlace(s) { return this.set(this.x*s, this.y*s, this.z*s); }
  lengthSquared() { return this.x*this.x + this.y*this.y + this.z*this.z; }
  normalize() { return this.scaleInPlace(1/(Math.hypot(this.x,this.y,this.z) || 1)); }
}

const read = name => readFileSync(new URL('../client/src/common/' + name + '.ts', import.meta.url), 'utf8');
function load(source, env) {
  const code = stripTypeScriptTypes(source, { mode: 'transform' })
    .replace(/^import (\{[^}]+\}) from .*;/gm, 'const $1 = env;')
    .replace(/^export \{.*?\} from .*;/gm, '')
    .replaceAll('import.meta.env.DEV', 'false');
  const keys = Array.from(code.matchAll(/^export (?:const|function|class) (\w+)/gm), m => m[1]);
  const body = code.replace(/^export /gm, '');
  Object.assign(env, Function('env', 'const {Math,globalThis}=env;\n'+body+'\nreturn {'+keys+'};')(env));
}

export function skillHarness(tier, options = {}) {
  const events = [], pending = [];
  let clock = 0, seed = 1, reads = 0;
  const label = new Proxy({}, { get: (_, key) => key });
  const store = { world: { mapIndex: 0, netObjsQuery:{entities:[]}, getTerrainLight:()=>null, getTerrainHeight: () => 0, getTerrainFlag: () => 0 } };
  const random = () => ((seed = (Math.imul(seed,1664525) + 1013904223) >>> 0) / 4294967296);
  const handle = { setAngle() {}, add() {}, stop() {}, aimAlong() {}, yawTo() {}, pitchTo() {} };
  function spawn(kind, scene, at, opts) {
    events.push({kind, at: at?.clone?.(), opts, time: clock});
    return handle;
  }
  const matrix = { multiply: () => matrix };
  const env = {
    GROUP_BOW: 4, GROUP_SHIELD: 6, RIGHT_HAND_BONE: 33, LEFT_HAND_BONE: 42,
    boneLocalPos: (e,b,local,out) => out.set(e.x,b/100,e.z).addInPlace(local),
    fenrirVariant:()=>'red', effectTexture:async()=>null, emitBurst: (scene,recipe,at,count)=>spawn('burst',scene,at,{recipe,count}),
    fixedPoint: p=>out=>out.copyFrom(p),
    globalThis: {location:{search:options.search ?? ''}}, Math: Object.assign(Object.create(Math), {random}),
    inHellas:()=>false, ENUM_WORLD:label, Vector3: V, TEX: label, MODEL: options.models ?? label, PlayerAction: label, TWFlags: {}, SKILL_SOUNDS: {},
    Matrix:{RotationX:()=>matrix, RotationY:()=>matrix, RotationZ:()=>matrix},
    Quaternion:{FromRotationMatrix:()=>({toEulerAngles:V.Zero})},
    RGBS: new Proxy({white:[1,1,1],steel:[0.85,0.85,0.95],ice:[0.55,0.75,1],arc:[0.75,0.85,1],
      holy:[1,0.95,0.7],venom:[0.35,0.9,0.3],energy:[0.8,0.85,1]}, {
      get: (colors, k) => colors[k] ?? [0.4,0.6,0.9],
    }),
    effects: {spawn}, weather:{burnGrass(){},meltSnow(){}},
    lighting: new Proxy({}, {get:(_,key)=> () => {
      events.push({kind:'light.'+key, time:clock});
      return key === 'arrow' ? null : handle;
    }}),
    combat: { equippedLauncher(w) { reads++; return w; }, novaCharging: () => false },
    heldWeapons: e => e.launcher, storeRef: () => store, tierIndex: () => tier,
    entityGone: e => !!e.gone, entityYaw: () => 0, fxNow: () => clock*1000,
    entityPos: (e,h,out) => out.set(e.x,h,e.z),
    bonePos: (e,b,out) => out.set(e.x,b/100,e.z), followEntity: (e,h) => out => out.set(e.x,h,e.z),
    lerp:(a,b,t)=>a+(b-a)*t, novaStageOf: () => undefined,
    delay: (s,callback) => { pending.push({time:clock+s,callback}); return handle; },
    playCombat(){}, playSfx(){}, stopCombat(){}, playLandingSound(){}, earthQuake(){},
    effectLight:(...args)=>args, skillDefinition:()=>undefined,
    scaleRGB: (rgb,n)=>rgb.map(c=>c*n), warmGLTF:async()=>{},
    spawnModel: (...args)=>spawn('model',...args), spawnLinkedModel: (...args)=>spawn('linked',...args),
  };
  for (const part of ['shared','knight','darkLord','gladiator','misc','summoner','wizard']) {
    load((options.read ?? read)('skillVisuals/'+part), env);
  }
  load((options.read ?? read)('skillVisuals'), env);
  function cast(id, mode, launcher) {
    events.length = pending.length = reads = clock = 0;
    seed = 37;
    const caster = { x:0,z:0,transform:{pos:new V()},launcher }, target = { x:0,z:6,transform:{pos:new V(0,0,6)} };
    const scene = {isDisposed:false};
    if (mode === 'area') env.playAreaSkillVisual(scene,id,caster,{x:0,y:6},()=>0,target);
    else if (mode === 'plain') env.playBowShotVisual(scene,caster,target);
    else env.playTargetedSkillVisual(scene,id,caster,target);
    return {caster,target,events,reads};
  }
  function flush() {
    for(let count=0; pending.length; count++) {
      if(count>=512) throw Error('unbounded skill timer');
      pending.sort((a,b)=>a.time-b.time);
      const job=pending.shift();
      clock=job.time;
      job.callback();
    }
  }
  return {env,cast,flush};
}
