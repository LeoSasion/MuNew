import { devQuery } from '../common/devSeams';

// Keep the fixed-camera lab and the original black-flame shader inspection
// separate from the shipping renderer. Explicit dev overrides win in the lab.
export function lorenciaMode(offline: boolean, webGPU: boolean) {
  if (!offline) return 'fallback';
  if (import.meta.env.DEV) {
    const ray = devQuery('ray');
    if (ray === 'lorencia') return 'compare';
    if (ray === 'legacy') return 'fallback';
    if (!ray && /^(?:[0-9]|1[0-5])$/.test(devQuery('darkSoul') ?? '')) return 'fallback';
  }
  return webGPU ? 'live' : 'fallback';
}
