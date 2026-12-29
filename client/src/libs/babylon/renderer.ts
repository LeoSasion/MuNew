import { LocalStorage } from '../localStorage';

export type Renderer = 'auto' | 'webgl' | 'webgpu';
type Backend = Exclude<Renderer, 'auto'>;
type Adapter = {
  limits?: { maxUniformBuffersPerShaderStage: number };
  info?: { vendor?: string; architecture?: string; device?: string; isFallbackAdapter?: boolean };
  isFallbackAdapter?: boolean;
};

const preference = 'mu_renderer';
const resultKey = 'mu_renderer_benchmark';
const valid = (s: unknown): s is Renderer => s === 'auto' || s === 'webgl' || s === 'webgpu';

export function rendererMode(search: string): Renderer {
  const override = new URLSearchParams(search).get('renderer');
  if (valid(override)) return override;
  const saved = LocalStorage.load(preference);
  return valid(saved) ? saved : 'auto';
}

export function setRendererMode(mode: Renderer, retest = false): boolean {
  if (!valid(mode)) return false;
  try {
    if (retest) localStorage.removeItem(resultKey);
    localStorage.setItem(preference, mode);
    const url = new URL(location.href);
    if (url.searchParams.has('renderer')) {
      url.searchParams.delete('renderer');
      history.replaceState(history.state, '', url);
    }
    return true;
  } catch {
    return false;
  }
}

export type Samples = Record<Backend, number[]>;

// Batches measure completed work, not display refresh. Prefer the more
// compatible path on ties and penalize the slowest tenth of batches.
export function winner(samples: Samples): Backend {
  function cost(times: number[]) {
    if (times.length < 10 || times.some(t => !Number.isFinite(t) || t <= 0))
      throw Error('Invalid renderer timings');
    const a = [...times].sort((x, y) => x - y);
    const middle = (a[Math.floor((a.length - 1) / 2)] + a[Math.floor(a.length / 2)]) / 2;
    return middle * 0.7 + a[Math.ceil(a.length * 0.9) - 1] * 0.3;
  }
  if (samples.webgl.length !== samples.webgpu.length) throw Error('Unequal renderer samples');
  return cost(samples.webgpu) < cost(samples.webgl) * 0.95 ? 'webgpu' : 'webgl';
}

function cached(key: string): Backend | undefined {
  try {
    const value = JSON.parse(LocalStorage.load(resultKey) || 'null');
    if (value?.key === key && Number.isFinite(value.until) && value.until > Date.now() &&
        (value.backend === 'webgl' || value.backend === 'webgpu')) return value.backend;
  } catch { /* Re-run on unreadable data. */ }
}

const day = 86400000;
function remember(key: string, backend: Backend, samples?: Samples, ttl = 30 * day) {
  LocalStorage.save(resultKey, JSON.stringify({ key, backend, until: Date.now() + ttl, samples }));
}

export async function selectRenderer<T extends { dispose(): void }>(
  mode: Renderer,
  probe: () => Promise<Adapter | null | undefined>,
  gpu: (uniformBuffers: number) => Promise<T>,
  gl: () => T,
  compare: (gl: T, gpu: T, signal: AbortSignal) => Promise<Samples>,
  showProgress?: () => () => void
): Promise<T> {
  if (mode === 'webgl') return gl();

  const auto = mode === 'auto';
  const controller = new AbortController();
  const { signal } = controller;
  let candidate: T | undefined, fallback: T | undefined, selected: T | undefined;
  let hide: (() => void) | undefined;
  let key = '';
  let interrupted = false;
  const attempt = async () => {
    const adapter = await probe();
    if (signal.aborted || !adapter) return;
    const slots = adapter.limits?.maxUniformBuffersPerShaderStage ?? 12;
    let previous: Backend | undefined;
    if (auto) {
      const info = adapter.info;
      // Check capabilities on every boot, even if the adapter changed since a test.
      if (slots < 15 || info?.isFallbackAdapter || adapter.isFallbackAdapter ||
          /swiftshader|llvmpipe/i.test(info?.architecture ?? '')) return;
      const signature = [1, navigator.userAgent, info?.vendor, info?.architecture, info?.device, slots].join('|');
      previous = cached(signature);
      if (previous === 'webgl') {
        try { return gl(); } catch { /* The cached winner is gone. Try the available GPU. */ }
      }
      if (!previous) {
        if (typeof document !== 'undefined' && document.hidden) return;
        hide = showProgress?.();
      }
      key = signature;
    }
    const engine = await gpu(Math.min(slots, 15));
    if (signal.aborted) { engine.dispose(); return; }
    candidate = engine;
    if (!auto || previous === 'webgpu') return engine;

    if (!previous) {
      try { fallback = gl(); } catch { /* No usable WebGL context. */ }
    }
    if (!fallback) {
      // A browser can allow WebGPU while disabling WebGL.
      remember(key, 'webgpu', undefined, day);
      return engine;
    }
    const samples = await compare(fallback, engine, signal);
    if (signal.aborted) return;
    const best = winner(samples);
    remember(key, best, samples);
    return best === 'webgpu' ? engine : fallback;
  };

  let timer: ReturnType<typeof setTimeout>;
  const stop = () => controller.abort();
  const deadline = new Promise<undefined>(resolve => {
    signal.addEventListener('abort', () => resolve(undefined), { once: true });
    timer = setTimeout(stop, 15000);
  });
  // Never persist a background tab's throttled timings.
  const onVisibility = () => {
    if (document.hidden) { interrupted = true; stop(); }
  };
  if (auto && typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisibility);
  try {
    selected = await Promise.race([attempt(), deadline]);
  } catch (error) {
    console.warn('Renderer initialization failed, using WebGL', error);
  } finally {
    clearTimeout(timer!);
    if (auto && typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisibility);
    stop();
    hide?.();
    if (candidate && selected !== candidate) candidate.dispose();
    if (fallback && selected === candidate) fallback.dispose();
  }
  // Don't repeatedly pay for a broken compiler or device on quick reloads.
  if (key && !selected && !interrupted)
    remember(key, 'webgl', undefined, 5 * 60000);
  return selected ?? fallback ?? gl();
}
