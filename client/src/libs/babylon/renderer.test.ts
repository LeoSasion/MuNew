import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { rendererMode, selectRenderer, setRendererMode, winner, type Samples } from './renderer';

const webgl = { dispose: vi.fn() }, webgpu = { dispose: vi.fn() };
const gl = vi.fn(() => webgl);
const gpu = vi.fn(async (_limit: number) => webgpu);
const limits = { maxUniformBuffersPerShaderStage: 15 };
const probe = vi.fn(async () => ({ limits, info: { architecture: 'test' } }));
const samples = (a: number, b: number) => ({ webgl: Array(10).fill(a), webgpu: Array(10).fill(b) });
const compare = vi.fn(async () => samples(10, 6));
const auto = () => selectRenderer('auto', probe, gpu, gl, compare);
const data = new Map<string, string>();
const result = 'mu_renderer_benchmark';

beforeEach(() => {
  data.clear();
  vi.stubGlobal('navigator', { userAgent: 'test' });
  vi.stubGlobal('location', { href: 'https://game.local/offline?renderer=webgpu&lang=zh#start' });
  vi.stubGlobal('history', { state: null, replaceState: vi.fn() });
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => data.set(k, v),
    removeItem: (k: string) => data.delete(k),
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe('renderer selection', () => {
  it('defaults to automatic, respects explicit overrides and preserves unrelated URL state', () => {
    expect(rendererMode('')).toBe('auto');
    expect(setRendererMode('webgl')).toBe(true);
    expect(history.replaceState).toHaveBeenCalledWith(null, '', new URL('https://game.local/offline?lang=zh#start'));
    expect(rendererMode('?renderer=unknown')).toBe('webgl');
    expect(rendererMode('?renderer=webgpu')).toBe('webgpu');
    expect(rendererMode('?renderer=auto')).toBe('auto');
  });

  it('starts forced WebGL without probing or measuring', async () => {
    expect(await selectRenderer(rendererMode('?renderer=webgl'), probe, gpu, gl, compare)).toBe(webgl);
    expect(probe).not.toHaveBeenCalled();
    expect(gpu).not.toHaveBeenCalled();
    expect(compare).not.toHaveBeenCalled();
  });

  it('requires a meaningful win with stable frame times', () => {
    expect(winner(samples(10, 9.5))).toBe('webgl');
    expect(winner(samples(10, 9))).toBe('webgpu');
    const noisy = samples(10, 8);
    noisy.webgpu.splice(0, 2, 22, 24);
    expect(winner(noisy)).toBe('webgl');
    expect(() => winner(samples(NaN, 5))).toThrow();
    expect(() => winner({ webgl: [], webgpu: [1] })).toThrow();
  });

  it.each(['webgl', 'webgpu'] as const)('reuses the %s winner without creating the other engine', async kind => {
    const wins = kind === 'webgpu';
    compare.mockResolvedValueOnce(samples(10, wins ? 5 : 15));
    const engine = wins ? webgpu : webgl;
    expect(await auto()).toBe(engine);
    expect((wins ? webgl : webgpu).dispose).toHaveBeenCalledOnce();
    const saved = data.get(result);
    expect(JSON.parse(saved!).backend).toBe(kind);
    expect(await auto()).toBe(engine);
    expect(data.get(result)).toBe(saved);
    expect(compare).toHaveBeenCalledOnce();
    expect(wins ? gl : gpu).toHaveBeenCalledOnce();
    expect(engine.dispose).not.toHaveBeenCalled();
  });

  it('retests on changed adapter, expiry, unreadable cache and explicit request', async () => {
    vi.useFakeTimers();
    data.set(result, 'damaged');
    await auto();
    probe.mockResolvedValueOnce({ limits, info: { architecture: 'new' } });
    await auto();
    await auto();
    vi.setSystemTime(Date.now() + 31 * 86400000);
    await auto();
    expect(setRendererMode('auto', true)).toBe(true);
    expect(data.has(result)).toBe(false);
    await auto();
    expect(compare).toHaveBeenCalledTimes(5);
  });

  it('works with blocked storage and reports unsaved manual choices', async () => {
    vi.stubGlobal('localStorage', undefined);
    expect(rendererMode('')).toBe('auto');
    expect(setRendererMode('webgpu')).toBe(false);
    expect(await auto()).toBe(webgpu);
  });

  it('allows software or limited adapters for explicit WebGPU only', async () => {
    for (const info of [{ isFallbackAdapter: true }, { architecture: 'swiftshader' }]) {
      const software = async () => ({ limits, info });
      expect(await selectRenderer('auto', software, gpu, gl, compare)).toBe(webgl);
      expect(await selectRenderer('webgpu', software, gpu, gl, compare)).toBe(webgpu);
    }
    const limited = async () => ({ limits: { maxUniformBuffersPerShaderStage: 12 } });
    expect(await selectRenderer('auto', limited, gpu, gl, compare)).toBe(webgl);
    expect(await selectRenderer('webgpu', limited, gpu, gl, compare)).toBe(webgpu);
    expect(gpu).toHaveBeenCalledWith(12);
    expect(compare).not.toHaveBeenCalled();
    expect(data.has(result)).toBe(false);
  });

  it('falls back once on missing adapters or rejected initialization', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const reject = async () => { throw Error('unavailable'); };
    expect(await selectRenderer('webgpu', async () => null, gpu, gl, compare)).toBe(webgl);
    expect(await selectRenderer('webgpu', reject, gpu, gl, compare)).toBe(webgl);
    expect(await selectRenderer('auto', probe, reject, gl, compare)).toBe(webgl);
    expect(gl).toHaveBeenCalledTimes(3);
    expect(gpu).not.toHaveBeenCalled();
  });

  it('drops a stale GPU winner on failure, then retries after a short cooldown', async () => {
    vi.useFakeTimers();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await auto();
    gpu.mockRejectedValueOnce(Error('driver failed'));
    expect(await auto()).toBe(webgl);
    expect(await auto()).toBe(webgl);
    expect(gpu).toHaveBeenCalledTimes(2);
    vi.setSystemTime(Date.now() + 301000);
    expect(await auto()).toBe(webgpu);
    expect(compare).toHaveBeenCalledTimes(2);
  });

  it('recovers if the cached WebGL winner can no longer initialize', async () => {
    compare.mockResolvedValueOnce(samples(10, 15));
    expect(await auto()).toBe(webgl);
    gl.mockImplementationOnce(() => { throw Error('no gl'); });
    expect(await auto()).toBe(webgpu);
    expect(JSON.parse(data.get(result)!).backend).toBe('webgpu');
    expect(await auto()).toBe(webgpu);
    expect(gl).toHaveBeenCalledTimes(2);
    expect(compare).toHaveBeenCalledOnce();
  });

  it('keeps the available backend if WebGL cannot initialize', async () => {
    gl.mockImplementationOnce(() => { throw Error('no gl'); });
    expect(await auto()).toBe(webgpu);
    expect(compare).not.toHaveBeenCalled();
  });

  it('reuses the GL candidate and cleans up failed test resources', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    compare.mockRejectedValueOnce(new Error('readback'));
    const hide = vi.fn();
    expect(await selectRenderer('auto', probe, gpu, gl, compare, () => hide)).toBe(webgl);
    expect(hide).toHaveBeenCalledOnce();
    expect(gl).toHaveBeenCalledOnce();
    expect(webgpu.dispose).toHaveBeenCalledOnce();
    expect(webgl.dispose).not.toHaveBeenCalled();
  });

  it('ignores late measurements, cleans up the losing engine and avoids caching hidden results', async () => {
    const tab = Object.assign(new EventTarget(), { hidden: false });
    vi.stubGlobal('document', tab);
    let finish!: (s: Samples) => void;
    const delayed = () => new Promise<Samples>(resolve => {
      finish = resolve;
      tab.hidden = true;
      tab.dispatchEvent(new Event('visibilitychange'));
    });
    expect(await selectRenderer('auto', probe, gpu, gl, delayed)).toBe(webgl);
    finish(samples(10, 5));
    await Promise.resolve();
    expect(data.has(result)).toBe(false);
    expect(webgpu.dispose).toHaveBeenCalledOnce();
    expect(webgl.dispose).not.toHaveBeenCalled();
  });

  it('disposes a late candidate without replacing the live renderer', async () => {
    vi.useFakeTimers();
    const delayed = () => new Promise<typeof webgpu>(resolve => setTimeout(() => resolve(webgpu), 16000));
    const boot = selectRenderer('webgpu', probe, delayed, gl, compare);
    await vi.advanceTimersByTimeAsync(15000);
    expect(await boot).toBe(webgl);
    await vi.advanceTimersByTimeAsync(1000);
    expect(webgpu.dispose).toHaveBeenCalledOnce();
    expect(webgl.dispose).not.toHaveBeenCalled();
  });
});
