import { tilesWasm } from './tilesWasm.ts';

function createKernel() {
  const bytes = Uint8Array.from(atob(tilesWasm), c => c.charCodeAt(0));
  const module = new WebAssembly.Module(bytes);
  const api = new WebAssembly.Instance(module).exports as {
    memory: WebAssembly.Memory;
    INPUT: WebAssembly.Global;
    OUTPUT: WebAssembly.Global;
    upscale(linear: boolean): void;
  };
  const input = new Uint8Array(api.memory.buffer, api.INPUT.value, 128 ** 2 * 4);
  const output = new Uint8Array(api.memory.buffer, api.OUTPUT.value, 256 ** 2 * 4);
  return (rgba: Uint8ClampedArray, linear: boolean) => {
    input.set(rgba);
    api.upscale(linear);
    return output;
  };
}

let kernel: ReturnType<typeof createKernel> | null | undefined;

/** Borrowed worker-local output, copied into the layer before the next call. */
export function upscale128(rgba: Uint8ClampedArray, linear: boolean) {
  if (kernel === null || rgba.length !== 128 ** 2 * 4) return;
  try {
    kernel ??= createKernel();
    return kernel(rgba, linear);
  } catch {
    // CSP, missing Wasm, or a trap. Stay on the TS blitter for this worker.
    kernel = null;
    return;
  }
}
