import {
  type AbstractEngine, ArcRotateCamera, CreateTorus, HemisphericLight,
  RawTexture, Scene, StandardMaterial, Vector3,
} from './exports';
import type { Samples } from './renderer';

// A small deterministic workload with lit, textured geometry and many
// separate draw submissions. No server, game assets or player state.
function prepare(scene: Scene) {
  scene.getEngine().setSize(512, 320, true);
  new ArcRotateCamera('probe', -0.8, 0.55, 10, Vector3.Zero(), scene);
  new HemisphericLight('light', Vector3.Up(), scene);
  const material = new StandardMaterial('surface', scene);
  material.diffuseTexture = RawTexture.CreateRGBATexture(
    new Uint8Array([210, 170, 80, 255, 80, 120, 160, 255, 80, 120, 160, 255, 210, 170, 80, 255]),
    2, 2, scene, false
  );
  const mesh = CreateTorus('ring', { diameter: 0.86, thickness: 0.26, tessellation: 16 }, scene);
  mesh.material = material;
  for (let i = 0; i < 96; i++) {
    const item = i ? mesh.clone('copy') : mesh;
    item.position.set(i % 12 - 5.5, 0, Math.floor(i / 12) - 3.5);
  }
}

async function batch(scene: Scene, step: number, signal: AbortSignal) {
  const engine = scene.getEngine();
  const start = performance.now();
  for (let i = 0; i < 2; i++) {
    signal.throwIfAborted();
    (scene.activeCamera as ArcRotateCamera).alpha = -0.8 + (step * 2 + i) * 0.015;
    engine.beginFrame();
    try { scene.render(); } finally { engine.endFrame(); }
  }
  // Fence both queues with the same one-pixel readback. Otherwise this
  // would time command submission only and miss a slow GPU.
  const pixel = await engine.readPixels(256, 160, 1, 1);
  if (!pixel.byteLength || scene.getActiveMeshes().length < 50) throw Error('Incomplete test frame');
  return (performance.now() - start) / 2;
}

export async function compareRenderers(gl: AbstractEngine, gpu: AbstractEngine, signal: AbortSignal) {
  const samples: Samples = { webgl: [], webgpu: [] };
  const webgl = new Scene(gl);
  let webgpu: Scene | undefined;
  const dispose = () => { webgl.dispose(); webgpu?.dispose(); };
  signal.addEventListener('abort', dispose, { once: true });
  try {
    const scenes = { webgl, webgpu: new Scene(gpu) };
    webgpu = scenes.webgpu;
    prepare(scenes.webgl);
    prepare(scenes.webgpu);
    while (!scenes.webgl.isReady() || !scenes.webgpu.isReady()) {
      await new Promise(resolve => setTimeout(resolve, 12));
      signal.throwIfAborted();
    }
    const order = ['webgl', 'webgpu'] as const;
    // Two warm-up batches per engine, then ten pairs with alternating order.
    for (let i = -2; i < 10; i++) {
      for (const backend of i % 2 ? [order[1], order[0]] : order) {
        const ms = await batch(scenes[backend], i, signal);
        if (i >= 0) samples[backend].push(ms);
      }
    }
    return samples;
  } finally {
    signal.removeEventListener('abort', dispose);
    if (!signal.aborted) dispose();
  }
}
