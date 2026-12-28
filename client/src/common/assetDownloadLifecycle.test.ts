import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../version', () => ({gameVersion: {data: {assets: './game-assets/'}}}));
vi.mock('../libs/mu/dataFolder', () => ({resolveDataUrl: (name: string) => name}));
vi.mock('./compressedAssets', () => ({
  settleSidecars: async () => {}, sidecarsAvailable: () => false
}));

import { assetDownload as store, clearDownloaded, startDownload, cancelDownload } from './assetDownload';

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
