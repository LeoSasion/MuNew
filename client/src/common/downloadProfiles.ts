// Recommendations are local hints, never a source of URLs. The picker always
// intersects them with this build's own manifest and leaves row numbers intact.
import type { AssetGroup } from './downloadPlan.ts';

export const profiles = ['custom', 'quick', 'standard', 'full'] as const;
export type DownloadProfile = typeof profiles[number];
export function asProfile(value: unknown): DownloadProfile {
  return profiles.find(name => name === value) ?? 'custom';
}

export type RecentAssets = { worlds: number[]; worn: string[]; seen: string[] };
const HISTORY = 'mu_s6_download_hints_1';
const MODE = 'mu_s6_download_profile';
const model = /^(?:Player|Item|NPC|Effect|Skill)\/(?:[\w-]+\/)?[\w .-]+\.glb$/;
const gear = /^Player\/(?:CW_|HDK_)?(?:Helm|Armor|Pant|Glove|Boot)(?:Male|ElfC?|Monk)\d{2,3}\.glb$/;
const starter = /^Item\/(?:Sword|Axe|Mace|Spear|Bow|Staff|Shield|Arrows|Potion)0[1-3]\.glb$/;

function read(key: string) {
  try { return localStorage.getItem(key); } catch { return null; }
}

function write(key: string, value: string) {
  try { localStorage.setItem(key, value); } catch { /* storage is optional */ }
}

export function savedProfile() { return asProfile(read(MODE)); }
export function saveProfile(mode: DownloadProfile) { write(MODE, mode); }

function validWorld(n: unknown): n is number {
  return typeof n === 'number' && Number.isInteger(n) && n > 0 && n <= 9999;
}

function validPath(path: unknown): path is string {
  return typeof path === 'string' && path.length <= 160 && !path.includes('..') && model.test(path);
}

function restore(): RecentAssets {
  try {
    const text = read(HISTORY);
    if (text && text.length <= 32768) {
      const { worlds, worn, seen } = JSON.parse(text);
      if (Array.isArray(worlds) && Array.isArray(worn) && Array.isArray(seen)) return {
        worlds: worlds.filter(validWorld).slice(0, 3),
        worn: worn.filter(validPath).slice(0, 20),
        seen: seen.filter(validPath).slice(0, 96),
      };
    }
  } catch { /* malformed preferences cannot break boot */ }
  return { worlds: [], worn: [], seen: [] };
}

let history: RecentAssets | undefined;
let flush: ReturnType<typeof setTimeout> | undefined;
let listening = false;

function persist() {
  if (flush !== undefined) {
    clearTimeout(flush);
    flush = undefined;
    write(HISTORY, JSON.stringify(history));
  }
}

// Coalesce bursts of model clones. No per-frame storage reads or writes.
function touch<T>(list: T[], value: T, limit: number) {
  if (value === list[0]) return;
  const at = list.indexOf(value);
  if (at >= 0) list.splice(at, 1);
  list.unshift(value);
  if (list.length > limit) list.pop();
  if (!listening && typeof window !== 'undefined') {
    window.addEventListener('pagehide', persist);
    listening = true;
  }
  flush ??= setTimeout(persist, 1500);
}

export function rememberWorld(world: number) {
  if (validWorld(world)) touch((history ??= restore()).worlds, world, 3);
}

export function rememberModel(url: string, worn = false) {
  if (!url.startsWith('./game-assets/')) return;
  const path = url.slice('./game-assets/'.length);
  if (!validPath(path)) return;
  const current = history ??= restore();
  if (worn) touch(current.worn, path, 20);
  else touch(current.seen, path, 96);
}

export function forgetRecent() {
  if (flush !== undefined) clearTimeout(flush);
  flush = undefined;
  history = { worlds: [], worn: [], seen: [] };
  try { localStorage.removeItem(HISTORY); } catch { /* private mode */ }
}

export function recommendation(mode: DownloadProfile, groups: AssetGroup[], recent = history ?? restore()) {
  const light = mode === 'quick' || mode === 'standard';
  const standard = mode === 'standard';
  const pinned = new Set([...recent.worn, ...(standard ? recent.seen : [])]);
  const available = new Set(groups.filter(g => g.kind === 'map').map(g => g.world));
  const worlds = new Set<number>();
  if (light) {
    for (const n of [...recent.worlds, 1, 2, 3, ...available]) {
      if (n && available.has(n)) worlds.add(n);
      if (worlds.size === (standard ? 3 : 1)) break;
    }
  }

  function includeCore(url: string) {
    if (!url.startsWith('./game-assets/')) return true;
    const path = url.slice('./game-assets/'.length);
    if (pinned.has(path)) return true;
    if (path.startsWith('Instrument/')) return false;
    if (!path.endsWith('.glb')) return true;
    // Keep the rig, all class bodies (including promotions), character
    // creation, UI, backdrops and unknown/custom directories.
    if (gear.test(path)) return false;
    if (path.startsWith('Item/')) return standard && starter.test(path);
    if (/^(NPC|Skill|Effect)\//.test(path)) return false;
    return true;
  }

  return {
    includeCore: light ? includeCore : undefined,
    // The build id alone cannot certify a history-dependent download.
    signature: light ? JSON.stringify([mode, [...worlds].sort(), [...pinned].sort()]) : undefined,
    suggested: new Set(groups.filter(g => mode === 'full' || (g.world && worlds.has(g.world))).map(g => g.id)),
  };
}
