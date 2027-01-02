import { observable, runInAction } from 'mobx';
import {
  GameOptions,
  defaultGameOption,
  validOptionValue,
  type GameOptions as Options,
} from '../../../common/gameOptions';
import { LocalStorage } from '../../../libs/localStorage';
import { TIER_PRESETS } from './presets';

const CUSTOM_KEY = 'mu_quality_custom_v1';

// Start from Ultra's image defaults. Preserve the map's exposure
// and colour curve, and avoid a second smoothing pass over resolved edges.
export const FIDELITY = {
  ...TIER_PRESETS[2],
  fineLighting: true,
  materialDetail: 8,
  postProcessing: true,
  shadows: true,
  dynamicLights: true,
  renderScale: 0, // native
  upscale: 1, // dormant at native
  msaa: 2, // 4x, subject to the device limit
  anisotropy: 4, // 16x
  renderingStyle: 0,
  sunShafts: 3,
  renderDistance: 1, // 64/80 tiles
  grassDensity: 7,
  ambientParticles: true,
  clouds: true,
  weatherEffects: true,
  animatedWater: true,
  advancedEffects: true,
  monsterEffects: true,
  itemEffects: 2,
  effectLevel: 4,
} as const satisfies Partial<Options>;

// Keep the player's style controls for a round trip, even when hidden.
// The renderer, installed texture pack and prop batching have independent
// lifecycles. Never start a download, reload the map or touch non-video keys.
const STYLE_KEYS = [
  'shadeSteps', 'styleStrength', 'lineWidth', 'lineStrength', 'linePlacement',
  'grassOutline', 'animeEffects', 'animeShading', 'animeRim', 'animeRimWidth',
  'animeMatcap', 'animePaint', 'animeHalftone', 'animeHalftoneScale',
  'animeOutlineMode', 'animeSpeedLines', 'animeFilm', 'animeImpacts',
] as const satisfies readonly (keyof Options)[];

type QualityKey = keyof typeof FIDELITY | typeof STYLE_KEYS[number];
type Snapshot = Pick<Options, QualityKey>;
const KEYS = [...Object.keys(FIDELITY), ...STYLE_KEYS] as QualityKey[];

function capture(): Snapshot {
  return Object.fromEntries(KEYS.map(key => {
    const value = GameOptions[key];
    return [key, validOptionValue(key, value) ? value : defaultGameOption(key)];
  })) as Snapshot;
}

function persist(snapshot: Snapshot): boolean {
  const json = JSON.stringify(snapshot);
  LocalStorage.save(CUSTOM_KEY, json);
  // LocalStorage.save swallows quota and privacy errors.
  return LocalStorage.load(CUSTOM_KEY) === json;
}

function initialProfile() {
  const stored = LocalStorage.load(CUSTOM_KEY);
  if (stored) {
    try {
      const data = JSON.parse(stored);
      if (data && KEYS.every(key => validOptionValue(key, data[key]))) {
        const custom = Object.fromEntries(KEYS.map(key => [key, data[key]])) as Snapshot;
        return { custom, persistent: true };
      }
    } catch {
      // Corrupt profile. Rebuild from the live, migrated options below.
    }
  }
  const custom = capture();
  return { custom, persistent: persist(custom) };
}

// Imported with App, before the first edit, even if the window stays closed.
export const qualityProfile = observable(initialProfile(), { custom: observable.ref });

export function saveCustomQuality(): boolean {
  const custom = capture();
  const persistent = persist(custom);
  runInAction(() => {
    qualityProfile.custom = custom;
    qualityProfile.persistent = persistent;
  });
  return persistent;
}

export function matchesQuality(profile: Partial<Snapshot>): boolean {
  return (Object.keys(profile) as QualityKey[]).every(key => GameOptions[key] === profile[key]);
}
