import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { reaction } from 'mobx';
import { CATEGORIES, optionKeyOf } from './catalogue';

const customKey = 'mu_quality_custom_v1';
const storage = new Map<string, string>();
const setItem = vi.fn((key: string, value: string) => { storage.set(key, value); });

async function boot() {
  vi.resetModules();
  const options = await import('../../../common/gameOptions');
  const tiers = await import('./presets');
  const profiles = await import('./qualityProfiles');
  return { ...options, ...tiers, ...profiles };
}

beforeEach(() => {
  storage.clear();
  setItem.mockClear();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem,
  });
});
afterEach(() => vi.unstubAllGlobals());

it('covers all video controls except the map batching switch, including hidden styles', async () => {
  const { qualityProfile, FIDELITY, validOptionValue } = await boot();
  const video = CATEGORIES.find(category => category.id === 'video')!;
  const keys = video.pages.flatMap(page =>
    page.sections.flatMap(section => section.rows.map(optionKeyOf))
  ).filter(key => key !== null && key !== 'propBatching');
  expect(Object.keys(qualityProfile.custom).sort()).toEqual(keys.sort());
  for (const key of Object.keys(FIDELITY) as (keyof typeof FIDELITY)[]) {
    expect(validOptionValue(key, FIDELITY[key]), key).toBe(true);
  }
});

it('captures the migrated settings once and restores them after a restart', async () => {
  storage.set('mu_options', JSON.stringify({
    lightingQuality: 0, toneMapping: false, grassDensity: 12, renderScale: 3,
    shadows: false, postProcessing: false, renderingStyle: 3, animePaint: 8,
    msaa: 0, anisotropy: 0, animatedWater: false, effectLevel: 1, volume: 2,
    fineLighting: 'false',
    autoAttack: true, cameraFov: 30, propBatching: false,
  }));
  const before = await boot();
  const initial = { ...before.GameOptions };
  const snapshot = before.qualityProfile.custom;
  expect(initial.fineLighting).toBe(false);
  expect(snapshot).toMatchObject({ toneMapper: 0, grassDensity: 9, fineLighting: false });
  for (const key of ['volume', 'autoAttack', 'cameraFov', 'propBatching', 'uiScale']) {
    expect(snapshot).not.toHaveProperty(key);
  }
  before.applyTierPreset(before.FIDELITY);
  expect(before.matchesQuality(snapshot)).toBe(false);
  expect(before.GameOptions).toMatchObject({ ...before.FIDELITY, volume: 2, propBatching: false });
  before.setGameOption('volume', 7);
  before.setGameOption('animePaint', 1);
  const after = await boot();
  expect(after.qualityProfile.custom).toEqual(snapshot);
  after.applyTierPreset(after.qualityProfile.custom);
  expect({ ...after.GameOptions }).toEqual({ ...initial, volume: 7 });
  expect(after.matchesQuality(snapshot)).toBe(true);
});

it('publishes and persists only the final state once, including for legacy presets', async () => {
  const p = await boot();
  expect(p.activeTierPreset()).toBe(1);
  expect(p.GameOptions.fineLighting).toBe(false);
  expect(p.matchesQuality(p.qualityProfile.custom)).toBe(true);
  const changes = vi.fn();
  const off = p.onGameOptionsChanged(changes);
  const seen: number[][] = [];
  const stop = reaction(
    () => [p.GameOptions.lightingQuality, p.GameOptions.materialDetail, p.GameOptions.grassDensity],
    values => seen.push(values)
  );
  try {
    setItem.mockClear();
    p.applyTierPreset(p.FIDELITY);
    p.applyTierPreset(p.FIDELITY);
    expect(changes).toHaveBeenCalledTimes(1);
    expect(setItem).toHaveBeenCalledTimes(1);
    expect(setItem.mock.calls[0][0]).toBe('mu_options');
    expect(seen).toEqual([[2, 8, 7]]);
    expect(p.matchesQuality(p.FIDELITY)).toBe(true);
    expect(p.activeTierPreset()).toBe(-1);
    p.applyTierPreset(p.TIER_PRESETS[2]);
    expect(p.GameOptions.fineLighting).toBe(false);
    expect(p.activeTierPreset()).toBe(2);
    expect(changes).toHaveBeenCalledTimes(2);
    expect(p.GameOptions.grassDensity).toBe(7);
  } finally {
    stop();
    off();
  }
});

it('never overwrites the saved profile on edits, and ignores non-video keys on load', async () => {
  const p = await boot();
  p.setGameOption('materialDetail', 2);
  expect(p.qualityProfile.custom.materialDetail).toBe(6);
  expect(p.saveCustomQuality()).toBe(true);
  p.setGameOption('materialDetail', 4);
  storage.set(customKey, JSON.stringify({ ...p.qualityProfile.custom, volume: 0, unknown: 123 }));
  const next = await boot();
  next.applyTierPreset(next.qualityProfile.custom);
  expect(next.GameOptions.materialDetail).toBe(2);
  expect(next.GameOptions.volume).toBe(5);
  expect(next.GameOptions).not.toHaveProperty('unknown');
});

it('recovers from truncated JSON and invalid types, ranges and steps', async () => {
  const { qualityProfile } = await boot();
  storage.set('mu_options', JSON.stringify({ grassDensity: 2 }));
  for (const value of ['{', 'null', '{}', ...[
    { fineLighting: 'yes' }, { materialDetail: 10 }, { renderScale: 1.5 },
  ].map(bad => JSON.stringify({ ...qualityProfile.custom, ...bad }))]) {
    storage.set(customKey, value);
    const recovered = await boot();
    expect(recovered.qualityProfile.custom).toEqual({ ...qualityProfile.custom, grassDensity: 2 });
  }
});

it('keeps a working session snapshot when the browser refuses storage', async () => {
  vi.stubGlobal('localStorage', {
    getItem: () => { throw Error('denied'); },
    setItem: () => { throw Error('quota'); },
  });
  const p = await boot();
  expect(p.qualityProfile.persistent).toBe(false);
  p.setGameOption('grassDensity', 3);
  expect(p.saveCustomQuality()).toBe(false);
  p.applyTierPreset(p.FIDELITY);
  p.applyTierPreset(p.qualityProfile.custom);
  expect(p.GameOptions.grassDensity).toBe(3);
});

it('keeps Classic unlit and shares stable tier identities across ticks', async () => {
  const p = await boot();
  const { lightingTier, LIGHTING_TIERS, pipelineSamples } = await import('../../../common/lightingQuality');
  for (const index of [0, 1, 2]) {
    p.applyTierPreset(p.TIER_PRESETS[index]);
    expect(lightingTier()).toBe(LIGHTING_TIERS[index]);
    p.setGameOption('fineLighting', true);
    const fine = lightingTier();
    expect(lightingTier()).toBe(fine);
    if (!index) expect(fine).toBeNull();
    else expect(fine).toEqual({
      ...LIGHTING_TIERS[index], fineFiltering: true, ssaoSamples: index === 1 ? 16 : 32,
    });
  }
  p.applyTierPreset(p.FIDELITY);
  expect(lightingTier()).toMatchObject({ shadowMapSize: 4096, ssaoRatio: 1, ssaoSamples: 32 });
  expect(pipelineSamples()).toBe(4);
});
