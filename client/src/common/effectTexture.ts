import { Texture, type Scene } from '../libs/babylon/exports';
import { downloadDataFile, hasDataFile } from '../libs/mu/dataFolder';
import { loadMuSprite } from '../libs/mu/sprites';

const OZJ_HEADER_SIZE = 24;

// Different blend modes need distinct managers but can share an in-flight JPEG.
const downloads = new Map<string, Promise<Blob>>();
export function effectJpeg(file: string): Promise<Blob> {
  let pending = downloads.get(file);
  if (!pending) {
    pending = downloadDataFile(file)
      .then(bytes => new Blob([bytes.subarray(OZJ_HEADER_SIZE)], { type: 'image/jpeg' }))
      .finally(() => downloads.delete(file));
    downloads.set(file, pending);
  }
  return pending;
}

// Babylon textures belong to a scene. A shared file never implies a shared GPU handle.
const textures = new WeakMap<Scene, Map<string, Promise<Texture>>>();

export function loadEffectTexture(scene: Scene, file: string): Promise<Texture> {
  let cache = textures.get(scene);
  if (!cache) {
    cache = new Map();
    textures.set(scene, cache);
  }
  const existing = cache.get(file);
  if (existing) return existing;

  const evict = () => {
    if (cache.get(file) === pending) cache.delete(file);
  };
  const pending = load(scene, file).then(texture => {
    texture.onDisposeObservable.addOnce(evict);
    return texture;
  });
  cache.set(file, pending);
  void pending.catch(evict);
  return pending;
}

async function load(scene: Scene, file: string): Promise<Texture> {
  // OZT and the transparent fallback belong to the sprite cache, including their URLs.
  const own = !/\.ozt$/i.test(file) && hasDataFile(file);
  const source = own ? await effectJpeg(file) : (await loadMuSprite(file)).url;
  if (scene.isDisposed) throw new Error('Disposed scene loading ' + file);

  const url = typeof source === 'string' ? source : URL.createObjectURL(source);
  let texture: Texture | undefined;
  try {
    return await new Promise<Texture>((resolve, reject) => {
      texture = new Texture(
        url, scene, undefined, undefined, undefined,
        () => resolve(texture!),
        (message, error) => reject(error ?? new Error(message ?? file))
      );
      texture.wrapU = texture.wrapV = Texture.CLAMP_ADDRESSMODE;
      if (own) texture.onDisposeObservable.addOnce(() => URL.revokeObjectURL(url));
    });
  } catch (error) {
    if (texture) texture.dispose();
    else if (own) URL.revokeObjectURL(url);
    throw error;
  }
}
