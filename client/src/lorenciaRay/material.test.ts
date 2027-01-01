import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine';
import { Material, Mesh, RawTexture, Scene, StandardMaterial } from '../libs/babylon/exports';
import { BlendState } from '../common/objects/enum';
import { readSurface } from './material';

let engine: NullEngine, scene: Scene, mesh: Mesh, mat: StandardMaterial;

beforeEach(() => {
  engine = new NullEngine();
  scene = new Scene(engine);
  mesh = new Mesh('prop', scene);
  mat = new StandardMaterial('shared', scene);
  mat.transparencyMode = Material.MATERIAL_OPAQUE;
  mesh.material = mat;
});

afterEach(() => {
  vi.restoreAllMocks();
  engine.dispose();
});

function image(name: string, rgba = [0, 0, 0, 255, 64, 128, 32, 128]) {
  // NullEngine has no framebuffer. Keep real Babylon handles and supply the
  // two rows a readback would return, v=0 first, regardless of invertY.
  const bytes = new Uint8Array(rgba);
  const texture = RawTexture.CreateRGBATexture(bytes, 1, 2, scene, false, true);
  texture.name = name;
  texture.getInternalTexture()!.isReady = true;
  vi.spyOn(texture, 'readPixels').mockResolvedValue(bytes);
  return texture;
}

it('reads the mesh image once across concurrent placements and refreshes on a pack swap', async () => {
  const tex = image('Object1/Tree_a');
  const placeholder = image('placeholder');
  mat.diffuseTexture = placeholder;
  mesh.metadata = { diffuseTexture: tex };
  const second = new Mesh('tree', scene);
  second.metadata = { diffuseTexture: tex };
  const [a, b] = await Promise.all([readSurface(mesh, mat), readSurface(second, mat)]);
  expect(tex.readPixels).toHaveBeenCalledTimes(1);
  expect(placeholder.readPixels).not.toHaveBeenCalled();
  expect(a?.name).toBe('Tree_a');
  expect(b?.pixels).toBe(a!.pixels);
  expect(Array.from(a!.pixels)).toEqual([0, 0, 0, 255, 64, 128, 32, 128]);

  const replacement = image('Object1/Tree_a').getInternalTexture();
  vi.spyOn(tex, 'getInternalTexture').mockReturnValue(replacement);
  vi.mocked(tex.readPixels).mockResolvedValue(new Uint8Array(8).fill(99));
  const updated = await readSurface(mesh, mat);
  expect(updated?.key).not.toBe(a!.key);
  expect(updated?.pixels[0]).toBe(99);
  expect(tex.readPixels).toHaveBeenCalledTimes(2);
});

it('skips projected shadows, script-hidden meshes and unready models before GPU readback', async () => {
  const tex = image('Object1/stone');
  mat.diffuseTexture = tex;
  mat.name = 'objectShadow0_solid';
  expect(await readSurface(mesh, mat)).toBeNull();
  mat.name = 'stone';
  mesh.metadata = { hiddenByScript: true };
  expect(await readSurface(mesh, mat)).toBeNull();
  mesh.metadata = {};
  tex.getInternalTexture()!.isReady = false;
  expect(await readSurface(mesh, mat)).toBeNull();
  expect(tex.readPixels).not.toHaveBeenCalled();
  tex.getInternalTexture()!.isReady = true;
  expect(await readSurface(mesh, mat)).toMatchObject({ name: 'stone' });
});

it('separates depth-writing foliage, fading props and ordinary blended surfaces', async () => {
  mat.diffuseTexture = image('Tree_a');
  mat.transparencyMode = Material.MATERIAL_ALPHATESTANDBLEND;
  mat.alphaCutOff = 0.25;
  const leaves = await readSurface(mesh, mat);
  expect(leaves).toMatchObject({ cutout: true, cutoff: 0.25, doubleSided: true, blended: false });
  mesh.visibility = 0.5;
  const fading = await readSurface(mesh, mat);
  expect(fading).toMatchObject({ cutout: true, blended: true, alpha: 0.5 });
  mat.transparencyMode = Material.MATERIAL_ALPHABLEND;
  const glass = await readSurface(mesh, mat);
  expect(glass).toMatchObject({ cutout: false, cutoff: 0, blended: true, emissive: false });
  expect(new Set([leaves!.key, fading!.key, glass!.key]).size).toBe(3);
});

it.each([BlendState.ALPHA_ADD, BlendState.ALPHA_ONEOE])(
  'converts black glow cards without mutating a shared opaque image (mode %i)',
  async (mode) => {
    mat.diffuseTexture = image('streetlight_brightness2');
    const solid = await readSurface(mesh, mat);
    mat.alphaMode = mode;
    const card = await readSurface(mesh, mat);
    expect(card).toMatchObject({ emissive: true, blended: true, cutout: false, doubleSided: true });
    expect(card!.key).not.toBe(solid!.key);
    expect(Array.from(card!.pixels)).toEqual([0, 0, 0, 0, 64, 128, 32, 64]);
    expect(Array.from(solid!.pixels)).toEqual([0, 0, 0, 255, 64, 128, 32, 128]);
    expect(mat.diffuseTexture.readPixels).toHaveBeenCalledOnce();
  }
);
