import { afterEach, describe, expect, it, vi } from 'vitest';

const language = vi.hoisted(() => ({ folder: 'Chi' }));
vi.mock('../i18n', () => ({ i18n: { dataPack: language } }));
vi.mock('../version', () => ({gameVersion: {data: {assets: './game-assets/'}}}));
vi.mock('../libs/mu/dataFolder', () => ({resolveDataUrl: (name: string) => name}));
vi.mock('./compressedAssets', () => ({
  settleSidecars: vi.fn(async () => false), sidecarsAvailable: () => false
}));

import { settleSidecars } from './compressedAssets';
import { assetDownload as store, clearDownloaded, startDownload, cancelDownload, loadAssetsIndex } from './assetDownload';
import { rememberModel } from './downloadProfiles';

function setup(n: number) {
  const files: [string, number][] = Array.from({length:n}, (_,i)=>[String(i),10]);
  store.index = {built:'test',sidecars:false,groups:[{
    id:'core',kind:'core',name:'base',bytes:n*10,transfer:n*10,files:n,dirs:[['/x/',files]],
  }]};
  const cache = new Map<string,Response>();
  const put = vi.fn(async (k: string,r: Response)=>{cache.set(k,r);});
  const clear = vi.fn(async ()=>cache.clear());
  vi.stubGlobal('caches', {open: async()=>({match: async (k:string)=>cache.get(k),put}),delete:clear});
  vi.stubGlobal('navigator',{});
  return {cache,put,clear};
}

afterEach(async()=>{
  await clearDownloaded();
  vi.unstubAllGlobals();
});

describe('download lifecycle',()=>{
  it('rechecks the light core after a gear change on an unchanged build', async () => {
    setup(1);
    const core = { ...store.index!.groups[0], files: 2, bytes: 60, transfer: 60,
      dirs: [['./game-assets/Player/', [['HelmMale55.glb', 50], ['player.glb', 10]]]] as [string, [string, number][]][] };
    const index = { ...store.index!, variants: [], groups: [core] };
    store.index = index;
    vi.stubGlobal('fetch', async (url: string) =>
      new Response(url.endsWith('assets-index.json') ? JSON.stringify(index) : 'ok'));
    try {
      store.setProfile('quick');
      await startDownload();
      await loadAssetsIndex();
      expect(store.cached.has('core')).toBe(true);
      expect(store.selectedTransfer).toBe(10);
      rememberModel('./game-assets/Player/HelmMale55.glb', true);
      await loadAssetsIndex();
      expect(store.cached.has('core')).toBe(false);
      expect(store.done).toBe(false);
      expect(store.selectedTransfer).toBe(60);
    } finally {
      store.setProfile('custom');
    }
  });

  it('uses the same filtered core for estimates and requests, retaining custom choices', async () => {
    setup(1);
    const core = { ...store.index!.groups[0], files: 2, bytes: 60, transfer: 60,
      dirs: [['./game-assets/Item/', [['Event.glb', 50]]], ['./game-assets/Player/', [['player.glb', 10]]]] as [string, [string, number][]][] };
    const map = { ...core, kind: 'map' as const, id: 'map:1', world: 1, files: 1, bytes: 5, transfer: 5,
      dirs: [['./game-assets/World1/', [['Tile.OZJ', 5]]]] as [string, [string, number][]][] };
    store.index = { ...store.index!, variants: [], groups: [core, map] };
    const fetch = vi.fn(async (_url: string) => new Response('ok'));
    vi.stubGlobal('fetch', fetch);
    store.setProfile('custom');
    const previous = store.isChosen(map);
    try {
      store.setProfile('quick');
      expect(store.isChosen(map)).toBe(true);
      expect(store.groups[0].transfer).toBe(10);
      expect(store.selectedTransfer).toBe(15);
      const task = startDownload();
      store.setProfile('full');
      expect(store.profile).toBe('quick');
      await task;
      expect(fetch.mock.calls.map(([url]) => url).sort()).toEqual(
        ['./game-assets/Player/player.glb', './game-assets/World1/Tile.OZJ']);
      expect(store.expected).toBe(15);
      store.toggle(map);
      expect(store.selectedTransfer).toBe(10);
      store.setProfile('full');
      expect(store.cached.size).toBe(0);
      expect(store.selectedTransfer).toBe(65);
      expect(store.required(map)).toBe(true);
      await startDownload();
      expect(fetch.mock.calls.at(-1)?.[0]).toBe('./game-assets/Item/Event.glb');
    } finally {
      store.setProfile('custom');
      expect(store.isChosen(map)).toBe(previous);
    }
  });

  it('locks the current language with Core, keeping manually selected languages', async () => {
    setup(1);
    const make = (folder: string) => ({
      ...store.index!.groups[0], id: 'language:' + folder, kind: 'language' as const,
      dirs: [['./Data/Local/' + folder + '/', [['item.bmd', 10, 4]]]] as [string, [string, number, number][]][],
    });
    const chi = make('Chi'), ger = make('Ger'), pol = make('Pol');
    store.index = { ...store.index!, variants: [], groups: [...store.index!.groups, chi, ger, pol] };
    const fetch = vi.fn(async () => new Response('test'));
    vi.stubGlobal('fetch', fetch);
    try {
      store.toggle(chi);
      expect(store.chosen.has(chi.id)).toBe(false);
      expect(store.isChosen(chi)).toBe(true);
      store.toggle(pol);
      language.folder = 'Ger';
      expect(store.isChosen(chi)).toBe(false);
      expect(store.isChosen(ger)).toBe(true);
      expect(store.selectedTransfer).toBe(30);
      await startDownload();
      expect(fetch).toHaveBeenCalledTimes(3);
      expect([...store.cached]).toEqual(['core', ger.id, pol.id]);
    } finally {
      language.folder = 'Chi';
      if (store.chosen.has(pol.id)) store.toggle(pol);
    }
  });

  it('coalesces starts and URLs, limits concurrency and retries only failed files',async()=>{
    const {cache}=setup(1024);
    let active=0,peak=0,retry=false;
    const fetch=vi.fn(async (url:string)=>{
      peak=Math.max(peak,++active);
      await Promise.resolve();
      active--;
      if (!retry) {
        if (url==='/x/2') return new Response('missing',{status:404});
        if (url==='/x/3') return new Response('SPA',{headers:{'Content-Type':'text/html'}});
        if (url==='/x/4') throw new Error('offline');
      }
      return new Response('ok');
    });
    vi.stubGlobal('fetch',fetch);
    await Promise.all(Array.from({length:64},()=>startDownload(['/x/1','/x/1'])));
    expect(fetch).toHaveBeenCalledTimes(1024);
    expect(peak).toBeLessThanOrEqual(6);
    expect(cache.size).toBe(1021);
    expect(store.received).toBe(10210);
    expect(store.error).toBeTruthy();
    expect(store.cached.size).toBe(0);
    expect(store.done).toBe(false);
    retry=true;
    await startDownload();
    expect(fetch).toHaveBeenCalledTimes(1027);
    expect(store.done).toBe(true);
    expect(store.cached.has('core')).toBe(true);
  });

  it('clears while a shared compression probe is still pending', async () => {
    const { clear } = setup(1);
    let release!: (available: boolean) => void;
    const probe = new Promise<boolean>(resolve => { release = resolve; });
    vi.mocked(settleSidecars).mockReturnValueOnce(probe);
    const fetch = vi.fn(async () => new Response('ok'));
    vi.stubGlobal('fetch', fetch);
    const running = startDownload();
    await Promise.resolve();
    const clearing = clearDownloaded();
    try {
      await vi.waitFor(() => expect(clear).toHaveBeenCalledOnce());
    } finally {
      release(false);
      await Promise.all([running, clearing]);
    }
    expect(fetch).not.toHaveBeenCalled();
    await startDownload();
    expect(store.done).toBe(true);
  });

  it('cancels a pending pack manifest without starting a stale download', async () => {
    setup(1);
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    let release!: (urls: string[]) => void;
    const pending = new Promise<string[]>(resolve => { release = resolve; });
    const pack = vi.fn((_signal: AbortSignal) => pending);
    const running = startDownload(pack);
    expect(startDownload(pack)).toBe(running);
    await Promise.resolve();
    await clearDownloaded();
    release(['/late']);
    await running;
    expect(pack).toHaveBeenCalledOnce();
    expect(pack.mock.calls[0][0].aborted).toBe(true);
    expect(fetch).not.toHaveBeenCalled();
    expect(store.running || store.done).toBe(false);
  });

  it('reports a broken pack manifest instead of claiming completion', async () => {
    setup(1);
    await startDownload(async () => { throw Error('pack unavailable'); });
    expect(store.error).toBe('pack unavailable');
    expect(store.done).toBe(false);
  });

  it('drains outstanding writes before clearing without claiming completion',async()=>{
    const {cache,put,clear}=setup(1);
    vi.stubGlobal('fetch',async()=>new Response('ok'));
    let unblock!:()=>void;
    const writing=new Promise<void>(resolve=>{unblock=resolve;});
    let entered!:()=>void;
    const pending=new Promise<void>(resolve=>{entered=resolve;});
    put.mockImplementationOnce(async(k,r)=>{entered();await writing;cache.set(k,r);});
    const active=startDownload();
    await pending;
    const clearing=clearDownloaded();
    expect(clear).not.toHaveBeenCalled();
    unblock();
    await Promise.all([clearing,active]);
    expect(cache.size).toBe(0);
    expect(store.running||store.done).toBe(false);
    expect(store.received).toBe(0);
  });

  it('aborts outstanding network requests and can restart',async()=>{
    const {cache}=setup(20);
    const fetch=vi.fn((_:string,{signal}:{signal:AbortSignal})=>new Promise<Response>((_,reject)=>{
      signal.addEventListener('abort',()=>reject(new Error('abort')),{once:true});
    }));
    vi.stubGlobal('fetch',fetch);
    const running=startDownload();
    await vi.waitFor(()=>expect(fetch).toHaveBeenCalledTimes(6));
    cancelDownload();
    await running;
    expect(store.running || store.done).toBe(false);
    expect(cache.size).toBe(0);
    vi.stubGlobal('fetch',async()=>new Response('ok'));
    await startDownload();
    expect(store.done).toBe(true);
  });
});
