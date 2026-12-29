/// <reference types="vite/client" />
import type { WebGPUHardwareTexture } from '@babylonjs/core/Engines/WebGPU/webgpuHardwareTexture';
import type { InternalTexture } from '@babylonjs/core/Materials/Textures/internalTexture';
import { WebGPUEngine } from '@babylonjs/core/Engines/webgpuEngine';
import { AbstractEngine } from '@babylonjs/core/Engines/abstractEngine';
import { _CommonDispose } from '@babylonjs/core/Engines/engine.common';
import { ShaderStore } from '@babylonjs/core/Engines/shaderStore';
import { geometryPixelShaderWGSL } from '@babylonjs/core/ShadersWGSL/geometry.fragment';
import { Tools } from '@babylonjs/core/Misc/tools';
import '@babylonjs/core/Engines/WebGPU/Extensions/index';
import '@babylonjs/core/Particles/computeShaderParticleSystem';
import glslangJs from '@babylonjs/core/assets/glslang/glslang.js?url';
import glslangWasm from '@babylonjs/core/assets/glslang/glslang.wasm?url';
import twgslJs from '@babylonjs/core/assets/twgsl/twgsl.js?url';
import twgslWasm from '@babylonjs/core/assets/twgsl/twgsl.wasm?url';

// Babylon 7.51.1's bump G-buffer repeats column zero and casts a vec4
// directly to vec3. Use the actual second column and select xyz explicitly.
ShaderStore.ShadersStoreWGSL[geometryPixelShaderWGSL.name] = geometryPixelShaderWGSL.shader.replace(
  'vec3f(mat4x4f(input.vWorldView0,input.vWorldView0,input.vWorldView2,input.vWorldView3)* vec4f(normalW,0.0))',
  '(mat4x4f(input.vWorldView0,input.vWorldView1,input.vWorldView2,input.vWorldView3) * vec4f(normalW,0.0)).xyz'
);

// Load the pinned translators explicitly. Babylon 7's lazy GLSL compilation
// otherwise contacts the CDN and cannot propagate a script failure to boot.
async function compiler(name: 'glslang' | 'twgsl', script: string, wasm: string) {
  await Tools.LoadScriptAsync(script);
  const factory = (self as unknown as Record<typeof name, (url: string) => Promise<unknown>>)[name];
  return factory(wasm);
}

// Babylon 7.51.1 generates only layer zero of a 2D array. Trilinear
// terrain sampling would blend in black for every other layer. Complete
// the chain on the same encoder on upload, quality changes and restore.
class ClientWebGPUEngine extends WebGPUEngine {
  // Babylon 7.51.1 restores uniforms and storage buffers on WebGPU, but
  // only Engine (WebGL) rebuilds the scenes' vertex and index buffers.
  override _rebuildBuffers(): void {
    for (const scene of [...this.scenes, ...this._virtualScenes]) {
      scene.resetCachedMaterial();
      scene._rebuildGeometries();
    }
    super._rebuildBuffers();
  }

  override _generateMipmaps(texture: InternalTexture, encoder?: GPUCommandEncoder) {
    super._generateMipmaps(texture, encoder);
    if (!texture.is2DArray) return;
    const hw = texture._hardwareTexture as WebGPUHardwareTexture | null;
    const resource = hw?.underlyingResource;
    if (!hw || !resource) return;
    for (let layer = 1; layer < resource.depthOrArrayLayers; layer++) {
      this._textureHelper.generateMipmaps(hw, hw.format, resource.mipLevelCount, layer, false, encoder);
    }
  }
}

export async function startWebGPU(canvas: HTMLCanvasElement, antialias: boolean, limit: number) {
  const [glslang, twgsl] = await Promise.all([
    compiler('glslang', glslangJs, glslangWasm),
    compiler('twgsl', twgslJs, twgslWasm),
  ]);
  const engine = new ClientWebGPUEngine(canvas, {
    antialias, audioEngine: true, stencil: true, powerPreference: 'high-performance',
    premultipliedAlpha: false, adaptToDeviceRatio: true,
    deviceDescriptor: { requiredLimits: { maxUniformBuffersPerShaderStage: limit } },
    limitDeviceRatio: antialias ? undefined : 1,
  });
  try {
    await engine.initAsync({ glslang }, { twgsl });
    // Item shaders share placeholder albedo textures and perform their
    // own decode. Match WebGL's forceSRGBBufferSupportState: false.
    const matchWebGL = () => { engine.getCaps().supportSRGBBuffers = false; };
    matchWebGL();
    engine.onContextRestoredObservable.add(matchWebGL);
    return engine;
  } catch (error) {
    // WebGPUEngine.dispose assumes initAsync created all its GPU resources.
    // A failed requestDevice has only installed the common engine listeners.
    _CommonDispose(engine, canvas);
    AbstractEngine.prototype.dispose.call(engine);
    engine._device?.destroy();
    throw error;
  }
}
