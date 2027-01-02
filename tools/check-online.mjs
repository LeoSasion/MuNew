// Run after prepare.py --source-only. Use the installed handlers and packet
// layouts with in-memory browser/session doubles, never a network connection.
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { resolve } from 'node:path';
import test from 'node:test';
import { readAccountData } from '../client/src/common/accountData.ts';
import { replaceInventory } from '../client/src/common/inventorySnapshot.ts';

const root = resolve(process.argv[2] || 'runtime/client', 'src');
const source = file => readFileSync(resolve(root, file + '.ts'), 'utf8');
const only = (text, start, end) => {
  const i = text.indexOf(start);
  const j = text.indexOf(end, i + start.length);
  assert.ok(i >= 0 && j > i, start);
  return text.slice(i, j);
};
function bind(src, dependencies, output) {
  const local = src.replace(/^import .*$/gm, '').replace(/\bexport /g, '');
  const js = stripTypeScriptTypes(local, {mode:'transform'});
  return Function(...Object.keys(dependencies), js + '\nreturn ' + output)(...Object.values(dependencies));
}
const noop = () => {};
const mobx = { makeAutoObservable: noop, runInAction: fn => fn() };

test('saved accounts and direct links on a browser with no local server', () => {
  const disk = new Map([
    ['_mu_key', JSON.stringify({ username:'old', password:'fakeLegacy', sound:1 })],
    ['mu_accounts', JSON.stringify({ remote:{ username:'elf', password:'fakeRecent' } })],
  ]);
  const LocalStorage = { load:k => disk.get(k), save:(k,x)=>disk.set(k,x) };
  const urls = bind(source('common/serverConfig'), {
    ...mobx, LocalStorage, CS_HOST:'127.0.0.1', CS_PORT:44405, WS_HOST:'localhost', WS_PORT:3000,
    location:{ hostname:'demo.invalid', protocol:'https:', search:'' },
  }, '{urlOverride, ServerConfig, URL_PROFILE_ID}');
  assert.equal(urls.ServerConfig.profiles.length, 0);
  const saved = { profiles:[], activeId:'' };
  assert.equal(urls.urlOverride(saved, '?cs=demo.invalid:44405').profile.csHost, 'demo.invalid');
  assert.equal(urls.urlOverride(saved, '?version=S6EP3').profile.version, 'S6EP3');
  assert.match(urls.urlOverride(saved, '?ws=wss://demo.invalid').profile.wsUrl, /demo\.invalid/);
  const book = bind(source('common/serverAccounts'), {
    ...mobx, ...urls, readAccountData, LocalStorage, MAX_USERNAME_LENGTH:10,
  }, 'ServerAccounts');
  assert.equal(book.of('remote').username, 'elf');
  book.record('remote', { username:'knight', remember:true, password:'fakeNew' });
  book.record('remote', { username:'other', remember:false });
  assert.deepEqual(book.list('remote').map(r => r.username), ['elf','knight']);
  assert.equal(book.of('remote').username, 'knight');
  assert.equal(JSON.parse(disk.get('_mu_key')).sound, 1);
  for (const data of disk.values()) assert.doesNotMatch(data, /password|fake/);

  disk.delete('mu_accounts');
  disk.set('_mu_key', JSON.stringify({ username:'legacy', password:'fakeOld', sound:1 }));
  const reload = () => bind(source('common/serverAccounts'), {
    ...mobx, LocalStorage, readAccountData, URL_PROFILE_ID:'url', MAX_USERNAME_LENGTH:10,
    ServerConfig:{lastPlayedId:'world'},
  }, 'ServerAccounts');
  assert.equal(reload().of('world').username,'legacy');
  assert.equal(reload().of('world').username,'legacy');
  assert.deepEqual(JSON.parse(disk.get('_mu_key')), {sound:1});
  assert.doesNotMatch(disk.get('mu_accounts'), /password|fake/);
});

test('completed resumes can reconnect again, rejected and cancelled attempts cannot', () => {
  const characters = [];
  const session = bind(source('common/sessionResume'), {
    ...mobx, GameOptions:{autoReconnect:true}, setTimeout:()=>1, clearTimeout:noop, t:v=>v,
    Store: { username:'test', password:'dummy', lastGameServer:{}, loginRequest:noop,
      disconnectFromConnectServer:noop, selectCharacterRequest:n=>characters.push(n),
      addNotification:noop, disconnectFromGameServer:noop, playOnline:noop },
  }, 'SessionResume');
  session.remember('hero');
  assert.equal(session.begin(),true);
  session.onGameServerEntered();
  assert.equal(session.onLoginOk(),true);
  assert.deepEqual(characters,['hero']);
  session.finish();
  assert.equal(session.begin(),true);
  session.onGameServerEntered();
  session.onLoginFailed();
  assert.equal(session.begin(),false);
  session.remember('other');
  assert.equal(session.begin(),true);
  session.giveUp('cancelled');
  assert.equal(session.begin(),false);
});

const logic = source('logic');
const packets = source('common/packets/ServerToClientPackets');
const bits = bind(source('common/binaryUtils'), {}, '{GetByteValue,SetByteValue,GetBoolean,SetBoolean}');
const packet = name => bind(only(packets, 'export class '+name+'Packet {','export '),bits,name+'Packet');
const listener = name => only(logic,"EventBus.on('"+name+"',",'\n});')+'\n});';

test('empty and partial inventories, subviews and boundary between inventory and shop', () => {
  const inventory = new Array(76).fill(null);
  const stall = [null, null];
  let accept;
  bind(listener('CharacterInventory'), {
    ...mobx, EventBus:{ on:(_,fn)=>{accept=fn;} }, replaceInventory,
    CharacterInventoryPacket:packet('CharacterInventory'), InventoryConstants:{ FirstStoreItemSlotIndex:204 },
    ItemSerializer:{ DeserializeItem:b=>b[0] }, Economy:{ myShopItems:stall },
    Store:{ playerData:{items:inventory}, syncPlayerAppearance:noop }, prefetchItemIcons:noop,
  }, 'true');
  const data = new DataView(new ArrayBuffer(40), 8, 32);
  data.setUint8(5,2);
  data.setUint8(6,1);
  data.setUint8(7,72);
  data.setUint8(19,205);
  data.setUint8(20,98);
  accept(data);
  assert.deepEqual([inventory[1],stall[1]],[72,98]);
  accept(new DataView(data.buffer,8,31));
  assert.deepEqual([inventory[1],stall[1]],[72,98]);
  accept(new DataView(new ArrayBuffer(6)));
  assert.deepEqual([inventory[1],stall[1]],[null,null]);
});

const respawnPackets = Object.fromEntries(['', 'Extended', '075', '095'].map(suffix => {
  const name = 'RespawnAfterDeath' + suffix;
  return [name + 'Packet', packet(name)];
}));

for (const [className, Packet] of Object.entries(respawnPackets)) {
  const event = className.slice(0, -'Packet'.length);
  for (const map of [2, 0]) {
    const crossMap = map !== 0;
    test(event + ' cancels pre-death movement and approaches ' + (crossMap ? 'across maps' : 'in place'), () => {
      const old = {x:134,y:45}, spawn = {x:37,y:42}, start = {x:133,y:2,z:44};
      const hero = {
        localPlayer:true, dying:{}, attributeSystem:{setValue:noop}, playerAnimation:{},
        transform:{pos:{...start},rot:{y:1}},
        playerMoveTo:{handled:false, sendToServer:true, silent:true, point:{...old}},
        movement:{velocity:{x:2,y:-1}},
        pathfinding:{calculated:false, path:[old], sentThrough:old, from:{x:start.x,y:start.z}, to:old},
      };
      const world = {
        mapIndex:0, playerEntity:hero, attackTarget:{}, castApproach:{}, talkTarget:{}, pickupTarget:{},
        removeComponent:(obj,key)=>{delete obj[key];},
        getTerrainHeight(x,y) {
          assert.equal(world.mapIndex,map,'never sample the old map for a new spawn');
          assert.deepEqual({x,y},spawn);
          return 7;
        },
      };
      const handlers = {}, warps = [];
      const EventBus = {
        on:(name,fn)=>{handlers[name]=fn;},
        emit:(name,value)=>warps.push([name,value]),
      };
      const Store = {playerData:{currentHP:0},world};
      bind(only(logic,'let wideCurrent =','function applyCharacterInformation') +
        only(logic,'function handleRespawnAfterDeath',"EventBus.on('PoisonDamage'"), {
          ...mobx, ...respawnPackets, EventBus, Store, Commands:{stopFollowing:noop},
          PlayerAction:{PLAYER_STOP_MALE:0}, convertDirectionToAngle:n=>n,
        }, 'true');
      const life = Packet.createPacket();
      Object.assign(life,{MapNumber:map,PositionX:spawn.x,PositionY:spawn.y,CurrentHealth:120,Direction:3});
      handlers[event](life.buffer);
      assert.equal(Store.playerData.currentHP,120);
      assert.equal(hero.dying,undefined);
      const {pathfinding,playerMoveTo} = hero;
      if (crossMap) {
        assert.deepEqual(warps,[['requestWarp',{map,pos:spawn}]]);
        assert.deepEqual(hero.transform.pos,start);
        // Simulate the loader placing the player after terrain arrives. Its
        // path reset alone cannot cancel a pending controller request.
        world.mapIndex = map;
        Object.assign(hero.transform.pos,{x:spawn.x,y:7,z:spawn.y});
        pathfinding.from = {...spawn};
        pathfinding.to = {...spawn};
      } else {
        assert.deepEqual(warps,[]);
        assert.equal(hero.transform.rot.y,3);
      }
      // The next input pass must leave the hero on the spawn tile.
      const controller = source('ecs/systems/playerControllerSystem');
      bind(only(controller,'for (const entity of query) {\n        const { playerMoveTo','\n    },\n  };'), {
        query:[hero],world,teleportBusy:()=>false,teleportGate:{isPending:()=>false},
        moveTarget:{spawn:()=>assert.fail('stale move marker')},
      }, 'true');
      assert.deepEqual(pathfinding.to,spawn);
      assert.deepEqual(pathfinding.from,spawn);
      assert.equal(pathfinding.path,null);
      assert.equal(pathfinding.sentThrough,undefined);
      assert.equal(pathfinding.calculated,true);
      assert.deepEqual(hero.transform.pos,{x:spawn.x,y:7,z:spawn.y});
      assert.equal(playerMoveTo.handled,true);
      assert.equal(playerMoveTo.silent,false);
      assert.equal(playerMoveTo.sendToServer,false);
      assert.deepEqual(hero.movement.velocity,{x:0,y:0});
      for (const key of ['attackTarget','castApproach','talkTarget','pickupTarget']) assert.equal(world[key],null,key);
    });
  }
}

test('32-bit current and maximum stats outlive narrow packets, reset on character change', () => {
  const names = ['CurrentStatsExtended','CurrentHealthAndShield','CurrentManaAndAbility',
    'MaximumStatsExtended','MaximumHealthAndShield','MaximumManaAndAbility','PoisonDamage','CharacterStatIncreaseResponse'];
  const constructors = Object.fromEntries(names.map(n=>[n+'Packet',packet(n)]));
  const handlers = {}, values = {}, pd = {sta:1, points:3};
  const attr = { setValue:(k,v)=>{values[k]=v;} };
  const resetters = {reset:noop};
  const hooks = only(logic,'const GAME_MASTER_STATUS =',"\nEventBus.on('CharacterInformation'")
    .replace(/void import\('\.\/libs\/mu\/preloadSprites'\).+;/,'') +
    names.map(listener).join('\n') + '\n' +
    only(logic,'function applyLevelUpdate', "EventBus.on('CharacterLevelUpdate'") +
    only(logic,'function handleRespawnAfterDeath','// OpenMU Season 6 sends');
  // Character selection runs in full except for the sprite preloader.
  const actions = bind(hooks, {
    ...constructors, EventBus:{ on:(n,f)=>{handlers[n]=f;}, emit:noop },
    StatType:{Vitality:2}, t:v=>v, experienceForLevel:()=>0,
    Store:{ addNotification:noop,playerData:pd,world:{mapIndex:-1, playerEntity:{attributeSystem:attr, playerAnimation:{}, playerMoveTo:{point:{}}, pathfinding:{}}} },
    PlayerAction:{ PLAYER_STOP_MALE:0 }, Commands:{stopFollowing:noop},
    Social:resetters, Economy:resetters, Messenger:resetters, GmPanel:resetters,
    ...mobx, UIState:{ World:1 }, SessionResume:{remember:noop, finish:noop},
    ...respawnPackets,
  },'{ applyCharacterInformation, handleRespawnAfterDeath, applyLevelUpdate }');
  const fire = (name, fields) => {
    const C = constructors[name+'Packet'];
    const p = new C(new DataView(new ArrayBuffer(C.Length)));
    Object.assign(p,fields);
    handlers[name](p.buffer);
  };
  const narrow = () => {
    for (const prefix of ['Current','Maximum']) {
      fire(prefix+'HealthAndShield',{Health:4464,Shield:11});
      fire(prefix+'ManaAndAbility',{Mana:14,Ability:12});
    }
  };
  handlers.CurrentStatsExtended(new DataView(new ArrayBuffer(3)));
  narrow();
  assert.equal(pd.currentHP,4464);
  fire('CurrentStatsExtended',{Health:70000,Mana:80000,Ability:90000,Shield:100000});
  narrow();
  assert.deepEqual([pd.currentHP,pd.currentMP,pd.currentAG,pd.currentSD],[70000,80000,90000,100000]);
  assert.equal(pd.maxHP,4464);
  fire('MaximumStatsExtended',{Health:80000,Mana:90000,Ability:100000,Shield:110000});
  narrow();
  assert.deepEqual([pd.maxHP,pd.maxMP,pd.maxAG,pd.maxSD],[80000,90000,100000,110000]);
  actions.handleRespawnAfterDeath(new DataView(new ArrayBuffer(28)));
  assert.deepEqual([pd.currentHP,values.currentHealth,values.currentMana],[70000,70000,80000]);
  fire('PoisonDamage',{HealthDamage:7, CurrentShield:64});
  assert.deepEqual([pd.currentHP,pd.currentSD],[69993,100000]);
  fire('CharacterStatIncreaseResponse',{
    Attribute:2, Success:true, UpdatedDependentMaximumStat:5, UpdatedMaximumShield:6, UpdatedMaximumAbility:7,
  });
  assert.deepEqual([pd.sta,pd.points,pd.maxHP,pd.maxSD,pd.maxAG],[2,2,80000,110000,100000]);
  actions.applyLevelUpdate({ Level:405, MaximumHealth:4, MaximumMana:5 });
  assert.deepEqual([pd.level,pd.maxHP,pd.maxMP],[405,80000,90000]);
  actions.applyLevelUpdate({ Level:406, MaximumHealth:80002, MaximumMana:90002 },true);
  assert.deepEqual([pd.level,pd.maxHP,pd.maxMP],[406,80002,90002]);

  // A death clears HP in both places. Short respawn is the only
  // announcement of life on some worlds until another wide update.
  const shortLife = packet('RespawnAfterDeath').createPacket();
  shortLife.CurrentHealth = 2345;
  shortLife.CurrentMana = 567;
  shortLife.buffer.setBigUint64(16, 12345678901n, false);
  pd.currentHP = values.currentHealth = 0;
  actions.handleRespawnAfterDeath(shortLife.buffer);
  assert.deepEqual([pd.currentHP,values.currentHealth,pd.currentMP,values.currentMana],[2345,2345,80000,80000]);
  assert.equal(pd.exp,12345678901);
  fire('CurrentStatsExtended',{Health:101000,Mana:92000,Ability:47,Shield:12});
  actions.handleRespawnAfterDeath(shortLife.buffer);
  assert.deepEqual([pd.currentHP,values.currentHealth,pd.currentMP,values.currentMana],[101000,101000,92000,92000]);

  // A new hero's initial values can precede the periodic stats stream.
  const initial = packet('CharacterInformationExtended').createPacket();
  initial.CurrentHealth=90000;
  initial.MaximumHealth=95000;
  actions.applyCharacterInformation(initial);
  narrow();
  assert.deepEqual([pd.currentHP,pd.maxHP],[90000,95000]);
  const ordinary = packet('CharacterInformation').createPacket();
  actions.applyCharacterInformation(ordinary);
  actions.applyLevelUpdate({Level:350, MaximumHealth:100004, MaximumMana:100005},true);
  const longLife = packet('RespawnAfterDeathExtended').createPacket();
  longLife.CurrentHealth=86543;
  longLife.buffer.setBigUint64(24, 9876543210n, true);
  longLife.Money=123456;
  actions.handleRespawnAfterDeath(longLife.buffer);
  assert.deepEqual([pd.exp,pd.money],[9876543210,123456]);
  longLife.buffer.setBigUint64(24, 0n, true);
  actions.handleRespawnAfterDeath(longLife.buffer);
  assert.equal(pd.exp,9876543210);
  narrow();
  assert.deepEqual([pd.currentHP,pd.maxHP,pd.maxMP,values.currentHealth],[86543,100004,100005,86543]);
  actions.applyCharacterInformation(ordinary);
  narrow();
  assert.deepEqual([pd.currentHP,pd.maxHP,values.currentHealth],[4464,4464,4464]);
  for (const suffix of ['075','095']) {
    const life=packet('RespawnAfterDeath'+suffix).createPacket();
    life.CurrentHealth=123;
    life.CurrentMana=456;
    life.Experience=0xface;
    actions.handleRespawnAfterDeath(life.buffer);
    assert.deepEqual([pd.currentHP,pd.currentMP,pd.exp],[123,456,0xface]);
  }
});

test('UTF-8 notices, NULs, short legacy bytes and an intentional double-decode trap', () => {
  const wire = bind(source('common/chatWire'), {}, '{fromChatWire,toChatWire}');
  const messages = [];
  const server = packet('ServerMessage');
  let onNotice;
  bind(listener('ServerMessage'), {
    EventBus:{ on:(_,fn)=>{onNotice=fn;} }, ...wire, ServerMessagePacket:server,
    cleanName:x=>x.trim(), translateServerText:x=>x, Notices:{create:x=>messages.push(x)},
  }, 'true');
  for (const value of ['000000000勇者大陆', 'à', 'Ã©', 'Việt Nam', '世界\0tail']) {
    const bytes = Uint8Array.from(wire.toChatWire(value), c=>c.charCodeAt(0));
    const data = new Uint8Array(4+bytes.length);
    data.set(bytes,4);
    onNotice(new DataView(data.buffer));
  }
  onNotice(new DataView(Uint8Array.of(0,0,0,0,0xE9).buffer));
  assert.deepEqual(messages,['勇者大陆','à','Ã©','Việt Nam','世界','é']);
});

test('release and melee stop at the same tile once, correct a changed tile and never send offline', () => {
  const calls=[];
  const stopSource=only(source('store'),'  sendWalkStop(', '\n  }')+'\n  }';
  const Store=bind('const Store = {'+stopSource+'};',{
    WalkRequestPacket:{createPacket:()=>({})}, walkDirection:yaw=>yaw,
  },'Store');
  Store.uiState=1;
  Store.sendToGS=()=>calls.push([Store.lastWalkRequest.x,Store.lastWalkRequest.y]);
  const keySource=only(source('ecs/systems/playerControllerSystem'),'  function stopWalking(', '\n  }')+'\n  }';
  const attackSource=only(source('ecs/systems/attackSystem'),'      const { pathfinding } = playerEntity;',
    '      if (attackCooldown');
  const release=()=>bind('let walking=true, walkStepX=1, walkStepY=1;'+keySource,{Store,UIState:{World:1}},'stopWalking');
  const attack=bind('function cut(playerEntity){ const playerPos=playerEntity.transform.pos;'+attackSource+'}',{Store},'cut');
  const makePlayer=()=>({transform:{rot:{y:1},pos:{x:7,z:8}},pathfinding:{path:[{x:7,y:9},{x:8,y:9}]}});
  const hero=makePlayer(),end=release();
  end(hero);end(hero);attack(hero);
  assert.deepEqual(calls,[[7,9],[7,8]]);
  const close=makePlayer();
  close.transform.pos.z=8.6;
  release()(close);
  attack(close);
  assert.deepEqual(calls,[[7,9],[7,8],[7,9]]);
  const shifted=makePlayer();
  shifted.transform.pos={x:7.8,z:9};
  attack(shifted);
  assert.deepEqual(calls.at(-1),[8,9]);
  Store.lastWalkRequest={steps:3};
  attack(makePlayer());
  assert.deepEqual(calls.at(-1),[7,8]);
  Store.isOffline=true;Store.lastWalkRequest={steps:3};
  release()(makePlayer());
  attack(makePlayer());
  assert.equal(calls.length,5);
});
