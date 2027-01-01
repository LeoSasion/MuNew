import {
  BasisToolsOptions,
  Material,
  type AbstractMesh,
  type BaseTexture,
  type Texture,
} from '../libs/babylon/exports';
import { decodeKtx2, loadTranscoder } from '../common/ktx2Pixels';
import { BlendState } from '../common/objects/enum';
import { flipRows } from '../common/pbrDerive';
import { textureSourceName } from '../common/pbrMaps';

type Image = { width: number; height: number; pixels: Uint8Array };

/** Straight RGBA8 in sampler order. Share the bytes, never modify them in place. */
export type Surface = Image & {
  key: string;
  name: string;
  character: boolean;
  doubleSided: boolean;
  emissive: boolean;
  cutout: boolean;
  cutoff: number;
  blended: boolean;
  alpha: number;
};

type TexturedMaterial = Material & {
  albedoTexture?: BaseTexture | null;
  diffuseTexture?: BaseTexture | null;
  alphaCutOff?: number;
};

// Key by the actual GPU resource. Props share it across many meshes, while
// swapping an HD pack replaces it even when the Texture object stays alive.
const images = new WeakMap<object, Promise<Image | null>>();
const glowCards = new WeakMap<Uint8Array, Uint8Array>();

async function readImage(texture: BaseTexture): Promise<Image | null> {
  const { width, height } = texture.getSize();
  const url = (texture as Texture).url;
  if (/\.ktx2(?:$|[?#])/i.test(url ?? '')) {
    // Compressed textures cannot be attached to a WebGL read framebuffer.
    const response = await fetch(url!);
    if (!response.ok) throw new Error(`KTX2 HTTP ${response.status}`);
    const decoder = await loadTranscoder({
      js: new URL(BasisToolsOptions.JSModuleURL, document.baseURI).href,
      wasm: new URL(BasisToolsOptions.WasmModuleURL, document.baseURI).href,
    });
    const image = decodeKtx2(await response.arrayBuffer(), decoder);
    if ((texture as Texture).invertY) flipRows(image.data, image.width, image.height);
    return { width: image.width, height: image.height, pixels: new Uint8Array(image.data.buffer) };
  }

  // Readback already reflects invertY, including for canvas-drawn shop signs.
  // Row zero is the row sampled at v=0 in both APIs.
  const data = await texture.readPixels();
  if (!data || data.byteLength === 0) return null;
  const pixels =
    data instanceof Float32Array
      ? Uint8Array.from(data, (c) => Math.round(255 * Math.min(1, Math.max(0, c))))
      : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  if (pixels.length !== width * height * 4) throw new Error('Expected RGBA pixels');
  return { width, height, pixels };
}

// The built-in RaySynapse surface has straight alpha rather than ONE/ONE.
// Never let a black additive card hide geometry, or change its opaque twin.
function glowPixels(source: Uint8Array): Uint8Array {
  let result = glowCards.get(source);
  if (!result) {
    result = source.slice();
    for (let i = 0; i < result.length; i += 4) {
      const peak = Math.max(result[i], result[i + 1], result[i + 2]);
      result[i + 3] = Math.round((result[i + 3] * peak) / 255);
    }
    glowCards.set(source, result);
  }
  return result;
}

/** Snapshot a lit prop or actor. Projected shadow clones are not physical objects. */
export async function readSurface(mesh: AbstractMesh, material: Material): Promise<Surface | null> {
  if (mesh.metadata?.hiddenByScript || /^objectShadow\d/.test(material.name)) return null;
  const mat = material as TexturedMaterial;
  // MU freezes one shared material with a placeholder white texture. The
  // model loader binds the actual per-mesh image only at draw time.
  const texture: BaseTexture | undefined =
    mesh.metadata?.diffuseTexture ?? mat.albedoTexture ?? mat.diffuseTexture;
  const internal = texture?.getInternalTexture();
  if (!texture || !internal?.isReady || texture.isCube || texture.is3D) return null;
  const name = textureSourceName(texture);
  let reading = images.get(internal);
  if (!reading) {
    reading = readImage(texture).catch((error) => {
      console.warn('RaySynapse could not read', name, error);
      return null;
    });
    images.set(internal, reading);
  }
  const image = await reading;
  if (!image) return null;

  const emissive =
    !!mesh.metadata?.brightMesh ||
    mat.alphaMode === BlendState.ALPHA_ADD ||
    mat.alphaMode === BlendState.ALPHA_ONEOE;
  const mode = mat.transparencyMode;
  const cutout =
    !emissive &&
    (mode === Material.MATERIAL_ALPHATEST ||
      mode === Material.MATERIAL_ALPHATESTANDBLEND ||
      (mode == null && mat.needAlphaTesting()));
  const cutoff = cutout ? (mat.alphaCutOff ?? 0.25) : 0;
  const alpha = Math.max(
    0,
    Math.min(1, mat.alpha * (mesh.metadata?.diffuseColor?.a ?? mesh.visibility))
  );
  // Combined alpha-test/blend props write depth in MU. Keep the cutout path
  // for foliage and fences so their silhouettes participate in real shadows.
  const blended =
    emissive ||
    alpha < 1 ||
    mode === Material.MATERIAL_ALPHABLEND ||
    (mode == null && !cutout && mat.needAlphaBlending());
  const character = !!mesh.metadata?.characterAsset;
  const doubleSided = !mat.backFaceCulling || cutout || emissive;
  return {
    ...image,
    key: [internal.uniqueId, cutoff, alpha, blended, emissive, doubleSided, character].join(':'),
    pixels: emissive ? glowPixels(image.pixels) : image.pixels,
    name,
    character,
    doubleSided,
    emissive,
    cutout,
    cutoff,
    blended,
    alpha,
  };
}
