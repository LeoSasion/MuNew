import { Texture, type AbstractMesh, type Scene } from '../libs/babylon/exports';
import { resolveDataUrl } from '../libs/mu/dataFolder';
import { gameVersion } from '../version';
import { devQuery } from './devSeams';
import { improvedItemEffectsOn } from './itemEffectMode';
import { filterAnisotropy } from './materialQuality';
import { authoredPbrEntry, textureSourceName } from './pbrMaps';

type Panel = { model: string; color: string; flow: string; label: string };

// S6 item 22 in groups 7–11. Source labels survive HD pack changes.
// Static URLs let Vite fingerprint and package these separately from the GLBs.
const panels = new Map<string, Panel>([
  ['head_15m', {
    model: 'Player/HelmMale23.glb',
    color: new URL('./munew-dark-soul/helm.webp', import.meta.url).href,
    flow: new URL('./munew-dark-soul/helm-flow.webp', import.meta.url).href,
    label: 'munew-dark-soul-helm.webp',
  }],
  ['upper_15m', {
    model: 'Player/ArmorMale23.glb',
    color: new URL('./munew-dark-soul/armor.webp', import.meta.url).href,
    flow: new URL('./munew-dark-soul/armor-flow.webp', import.meta.url).href,
    label: 'munew-dark-soul-armor.webp',
  }],
  ['lower_15m', {
    model: 'Player/PantMale23.glb',
    color: new URL('./munew-dark-soul/pants.webp', import.meta.url).href,
    flow: new URL('./munew-dark-soul/pants-flow.webp', import.meta.url).href,
    label: 'munew-dark-soul-pants.webp',
  }],
  ['lower2_15m', {
    model: 'Player/PantMale23.glb',
    color: new URL('./munew-dark-soul/mantle.webp', import.meta.url).href,
    flow: new URL('./munew-dark-soul/mantle-flow.webp', import.meta.url).href,
    label: 'munew-dark-soul-mantle.webp',
  }],
  ['gloves_15m', {
    model: 'Player/GloveMale23.glb',
    color: new URL('./munew-dark-soul/gloves.webp', import.meta.url).href,
    flow: new URL('./munew-dark-soul/gloves-flow.webp', import.meta.url).href,
    label: 'munew-dark-soul-gloves.webp',
  }],
  ['boots_15m', {
    model: 'Player/BootMale23.glb',
    color: new URL('./munew-dark-soul/boots.webp', import.meta.url).href,
    flow: new URL('./munew-dark-soul/boots-flow.webp', import.meta.url).href,
    label: 'munew-dark-soul-boots.webp',
  }],
]);

type Surface = {
  scene: Scene;
  files?: Awaited<ReturnType<typeof authoredPbrEntry>>;
  albedo: Texture;
  emit?: Texture;
  flowUrl: string;
  flow?: Texture;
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

function dataMap(scene: Scene, file: string): Texture {
  const texture = load(scene, resolveDataUrl('PBR/' + file));
  texture.name = 'pbr_' + file;
  return texture;
}

// Vite hashes the URL. Give only our separate albedo the stable source name
// used by Data/PBR/manifest.json. Never relabel the loader's shared texture.
function createSurface(scene: Scene, panel: Panel): Surface {
  const albedo = load(scene, panel.color, true);
  const surface: Surface = { scene, albedo, flowUrl: panel.flow };
  const selectMaps = () => {
    albedo.name = panel.label;
    const internal = albedo.getInternalTexture() as { label?: string } | null;
    if (internal) internal.label = panel.label;
    void authoredPbrEntry(albedo).then(entry => { surface.files = entry; })
      .catch(error => console.warn('Could not resolve ' + panel.label, error));
  };
  if (ready(albedo)) selectMaps();
  else albedo.onLoadObservable.addOnce(selectMaps);
  return surface;
}

function ready(texture: Texture): boolean {
  return !failed.has(texture) && texture.isReady();
}

export function darkSoulSurface(mesh: AbstractMesh): Surface | null {
  const meta = mesh.metadata;
  const surface = meta?.darkSoulLava as Surface | undefined;
  return surface && !meta.brightMesh && ready(surface.albedo) ? surface : null;
}

// Classic and PBR use the same inset RGB core. Only PBR traces the walls.
// The star pass owns the same Shiny02 sampler, so it takes precedence.
export function darkSoulMask(mesh: AbstractMesh): Texture | null {
  const surface = darkSoulSurface(mesh);
  if (!surface?.files?.emissive || mesh.metadata.bodyShine?.star || !improvedItemEffectsOn()) return null;
  const emit = surface.emit ??= dataMap(surface.scene, surface.files.emissive);
  return ready(emit) ? emit : null;
}

// PBR reuses the otherwise black emissive slot. A missing field keeps the
// original pulse. Never bind vector data during an aura or ordinary shading.
export function darkSoulFlow(mesh: AbstractMesh): Texture | null {
  const surface = darkSoulSurface(mesh);
  if (!surface || !surface.emit || mesh.metadata.bodyShine?.aura || !darkSoulMask(mesh)) return null;
  const flow = surface.flow ??= load(surface.scene, surface.flowUrl);
  return ready(flow) ? flow : null;
}

// Only the PBR material calls this. No derivatives, texture readback or
// per-draw allocations. A flat placeholder covers the first frames.
export function darkSoulDetail(surface: Surface, strength: number) {
  const { scene, files } = surface;
  if (strength <= 0 || !files?.normal || !files.metallicRoughness) return null;
  const detail = surface.detail ??= {
    normal: devQuery('lavaNormal') === '0' ? null : dataMap(scene, files.normal),
    metallicRoughness: dataMap(scene, files.metallicRoughness),
    emissive: null,
  };
  if (detail.normal && failed.has(detail.normal)) detail.normal = null;
  return ready(detail.metallicRoughness) && (!detail.normal || ready(detail.normal)) ? detail : null;
}

// Only the worn S6 helmet clone owns this plume. Tuck it under the matching
// backplate, and undo only our own change when the wearer replaces the armour.
const plumes = new WeakMap<AbstractMesh, AbstractMesh>();
const breastplates = new WeakSet<AbstractMesh>();
const tucked = new WeakSet<AbstractMesh>();

export function syncDarkSoulPlume(helm?: AbstractMesh, armor?: AbstractMesh): void {
  const hair = helm && plumes.get(helm);
  if (!hair || hair.isDisposed() || hair.metadata?.hiddenByScript) return;
  if (armor && breastplates.has(armor)) {
    if (!hair.isEnabled(false)) return;
    hair.setEnabled(false);
    tucked.add(hair);
  } else if (tucked.delete(hair)) {
    hair.setEnabled(true);
  }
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
  let hair: AbstractMesh | undefined;
  for (const mesh of root.getChildMeshes(false)) {
    const meta = mesh.metadata;
    if (!meta?.diffuseTexture || meta.hiddenByScript || meta.brightMesh) continue;
    const name = textureSourceName(meta.diffuseTexture);
    if (path === 'Player/HelmMale23.glb' && name === 'head_13m') hair = mesh;
    if (meta.skinTexture) continue;
    const panel = panels.get(name);
    if (!panel || panel.model !== path) continue;
    let surface = cache.get(name);
    if (!surface) {
      surface = createSurface(scene, panel);
      cache.set(name, surface);
    }
    // Keep diffuseTexture intact for skin logic, shadows and load fallback.
    meta.darkSoulLava = surface;
    applied = true;
  }
  if (applied && hair) plumes.set(root, hair);
  if (applied && path === 'Player/ArmorMale23.glb') breastplates.add(root);
  return applied;
}
