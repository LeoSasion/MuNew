import { afterEach, expect, it, vi } from 'vitest';
import { lorenciaMode } from './entry';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it('chooses RaySynapse for offline play with WebGPU and keeps the compatibility path', () => {
  vi.stubGlobal('location', { search: '' });
  expect(lorenciaMode(true, true)).toBe('live');
  expect(lorenciaMode(true, false)).toBe('fallback');
  expect(lorenciaMode(false, true)).toBe('fallback');
});

it('limits renderer overrides and black-flame inspection to development', () => {
  for (const [search, mode] of [
    ['?ray=legacy', 'fallback'],
    ['?ray=lorencia', 'compare'],
    ['?darkSoul=0', 'fallback'],
    ['?darkSoul=15', 'fallback'],
    ['?darkSoul=16', 'live'],
    ['?darkSoul=11&ray=lorencia', 'compare'],
  ]) {
    vi.stubGlobal('location', { search });
    vi.stubEnv('DEV', true);
    expect(lorenciaMode(true, true)).toBe(mode);
    expect(lorenciaMode(false, true)).toBe('fallback');
    vi.stubEnv('DEV', false);
    expect(lorenciaMode(true, true)).toBe('live');
  }
});
