import { Texture, type AbstractMesh, type Scene } from '../libs/babylon/exports';
import { gameVersion } from '../version';
import { devQuery } from './devSeams';
import { improvedItemEffectsOn } from './itemEffectMode';
import { filterAnisotropy } from './materialQuality';
import { textureSourceName } from './pbrMaps';

type Panel = { model: string; color: string; emit?: string; normal?: string; mr?: string };

// S6 item 22 in groups 7–11. Source labels survive HD pack changes.
// Static URLs let Vite fingerprint and package these separately from the GLBs.
const panels = new Map<string, Panel>([
  ['head_15m', {
    model: 'Player/HelmMale23.glb',
    color: new URL('./munew-dark-soul/helm.webp', import.meta.url).href,
    emit: new URL('./munew-dark-soul/helm-emit.webp', import.meta.url).href,
    normal: new URL('./munew-dark-soul/helm-normal.webp', import.meta.url).href,
    mr: new URL('./munew-dark-soul/helm-mr.webp', import.meta.url).href,
  }],
  ['upper_15m', {
    model: 'Player/ArmorMale23.glb',
    color: new URL('./munew-dark-soul/armor.webp', import.meta.url).href,
    emit: new URL('./munew-dark-soul/armor-emit.webp', import.meta.url).href,
    normal: new URL('./munew-dark-soul/armor-normal.webp', import.meta.url).href,
    mr: new URL('./munew-dark-soul/armor-mr.webp', import.meta.url).href,
  }],
  ['lower_15m', {
    model: 'Player/PantMale23.glb',
    color: new URL('./munew-dark-soul/pants.webp', import.meta.url).href,
    emit: new URL('./munew-dark-soul/pants-emit.webp', import.meta.url).href,
    normal: new URL('./munew-dark-soul/pants-normal.webp', import.meta.url).href,
    mr: new URL('./munew-dark-soul/pants-mr.webp', import.meta.url).href,
  }],
  ['lower2_15m', {
    model: 'Player/PantMale23.glb',
    color: new URL('./munew-dark-soul/mantle.webp', import.meta.url).href,
    // Low-resolution accents on the dragon embroidery. Cloth has no relief maps.
    emit: new URL('./munew-dark-soul/mantle-emit.webp', import.meta.url).href,
  }],
  ['gloves_15m', {
    model: 'Player/GloveMale23.glb',
    color: new URL('./munew-dark-soul/gloves.webp', import.meta.url).href,
    emit: new URL('./munew-dark-soul/gloves-emit.webp', import.meta.url).href,
    normal: new URL('./munew-dark-soul/gloves-normal.webp', import.meta.url).href,
    mr: new URL('./munew-dark-soul/gloves-mr.webp', import.meta.url).href,
  }],
  ['boots_15m', {
    model: 'Player/BootMale23.glb',
    color: new URL('./munew-dark-soul/boots.webp', import.meta.url).href,
    emit: new URL('./munew-dark-soul/boots-emit.webp', import.meta.url).href,
    normal: new URL('./munew-dark-soul/boots-normal.webp', import.meta.url).href,
    mr: new URL('./munew-dark-soul/boots-mr.webp', import.meta.url).href,
  }],
]);

type Surface = {
  scene: Scene;
  panel: Panel;
  albedo: Texture;
  emit?: Texture;
  detail?: { normal: Texture | null; metallicRoughness: Texture; emissive: null };
};

// Babylon owns the textures and disposes them with the scene. Store a single
// set per chart, even when many characters wear the same armour.
const scenes = new WeakMap<Scene, Map<string, Surface>>();
const failed = new WeakSet<Texture>();

function load(scene: Scene, url: string, color = false): Texture {
  // A missing optional image must not block entering the world or cause a
  // new request every draw. Keep using the source or a flat map instead.
  const texture = new Texture(url, scene, false, false, Texture.TRILINEAR_SAMPLINGMODE,
    undefined, () => { failed.add(texture); });
  texture.isBlocking = false;
  texture.gammaSpace = color;
  texture.anisotropicFilteringLevel = filterAnisotropy();
  return texture;
}

function ready(texture: Texture): boolean {
  return !failed.has(texture) && texture.isReady();
}

export function darkSoulSurface(mesh: AbstractMesh): Surface | null {
  const meta = mesh.metadata;
  const surface = meta?.darkSoulLava as Surface | undefined;
  return surface && !meta.brightMesh && ready(surface.albedo) ? surface : null;
}

// The classic and PBR paths share the same authored RGB emission and halo.
// The star pass owns the same Shiny02 sampler, so it takes precedence.
export function darkSoulMask(mesh: AbstractMesh): Texture | null {
  const surface = darkSoulSurface(mesh);
  if (!surface?.panel.emit || mesh.metadata.bodyShine?.star || !improvedItemEffectsOn()) return null;
  const emit = surface.emit ??= load(surface.scene, surface.panel.emit);
  return ready(emit) ? emit : null;
}

// Only the PBR material calls this. No derivatives, texture readback or
// per-draw allocations. A flat placeholder covers the first frames.
export function darkSoulDetail(surface: Surface, strength: number) {
  const { scene, panel } = surface;
  if (strength <= 0 || !panel.normal || !panel.mr) return null;
  const detail = surface.detail ??= {
    normal: devQuery('lavaNormal') === '0' ? null : load(scene, panel.normal),
    metallicRoughness: load(scene, panel.mr),
    emissive: null,
  };
  if (detail.normal && failed.has(detail.normal)) detail.normal = null;
  return ready(detail.metallicRoughness) && (!detail.normal || ready(detail.normal)) ? detail : null;
}

export function wearDarkSoulLava(root: AbstractMesh, path: string): boolean {
  if (!path.endsWith('Male23.glb') || gameVersion.id !== 'season6' || devQuery('lava') === '0') {
    return false;
  }
  const scene = root.getScene();
  let cache = scenes.get(scene);
  if (!cache) {
    cache = new Map();
    scenes.set(scene, cache);
  }
  let applied = false;
  for (const mesh of root.getChildMeshes(false)) {
    const meta = mesh.metadata;
    if (!meta?.diffuseTexture || meta.skinTexture || meta.hiddenByScript || meta.brightMesh) continue;
    const name = textureSourceName(meta.diffuseTexture);
    const panel = panels.get(name);
    if (!panel || panel.model !== path) continue;
    let surface = cache.get(name);
    if (!surface) {
      surface = { scene, panel, albedo: load(scene, panel.color, true) };
      cache.set(name, surface);
    }
    // Keep diffuseTexture intact for skin logic, shadows and load fallback.
    meta.darkSoulLava = surface;
    applied = true;
  }
  return applied;
}
