import { RawTexture, Texture, type AbstractMesh, type Scene } from '../libs/babylon/exports';
import { gameVersion } from '../version';
import { devQuery } from './devSeams';
import { improvedItemEffectsOn } from './itemEffectMode';
import { textureSourceName } from './pbrMaps';
import { createLavaMask } from './darkSoulLava';

// S6 item 22 in groups 7–11. A helm also carries a face and hair, and
// the pants have a hidden panel. Match the source label even with an HD pack.
const panels = new Map<string, string[]>([
  ['Player/HelmMale23.glb', ['head_15m']],
  ['Player/ArmorMale23.glb', ['upper_15m']],
  ['Player/PantMale23.glb', ['lower_15m', 'lower2_15m']],
  ['Player/GloveMale23.glb', ['gloves_15m']],
  ['Player/BootMale23.glb', ['boots_15m']],
]);

// Both the surface and the halo follow the live item setting. Bright
// copies and the star pass (which owns Shiny02) keep their own material.
export function darkSoulMask(mesh: AbstractMesh): Texture | null {
  const meta = mesh.metadata;
  if (!meta?.darkSoulLava || meta.brightMesh || meta.bodyShine?.star) return null;
  return improvedItemEffectsOn() ? meta.darkSoulLava : null;
}

// Babylon owns the textures for the life of this scene. Only worn clones
// get a reference. The container, shared diffuse and item icons stay intact.
const masks = new WeakMap<Scene, Map<string, RawTexture>>();

export function wearDarkSoulLava(root: AbstractMesh, path: string): boolean {
  const names = panels.get(path);
  if (!names || gameVersion.id !== 'season6' || devQuery('lava') === '0') return false;

  const scene = root.getScene();
  let cache = masks.get(scene);
  if (!cache) {
    cache = new Map();
    masks.set(scene, cache);
  }
  let applied = false;
  for (const mesh of root.getChildMeshes(false)) {
    const meta = mesh.metadata;
    if (!meta?.diffuseTexture || meta.skinTexture || meta.hiddenByScript || meta.brightMesh) continue;
    const name = textureSourceName(meta.diffuseTexture);
    if (!names.includes(name)) continue;
    let mask = cache.get(name);
    if (!mask) {
      const pixels = createLavaMask(name);
      if (!pixels) continue;
      mask = RawTexture.CreateRGBATexture(
        pixels.data, pixels.width, pixels.height, scene, true, false, Texture.TRILINEAR_SAMPLINGMODE
      );
      mask.name = 'darkSoulLava/' + name;
      mask.gammaSpace = false;
      cache.set(name, mask);
    }
    meta.darkSoulLava = mask;
    applied = true;
  }
  return applied;
}
