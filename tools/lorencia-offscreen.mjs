// Optional Linux capture path if the browser's WebGPU device is unavailable.
// Run only in the dedicated Playwright check process. No scene data goes to disk.
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname, sep } from 'node:path';
import assert from 'node:assert/strict';
const fromWork = createRequire(new URL('../work/package.json', import.meta.url));
const fromClient = createRequire(new URL('../runtime/client/package.json', import.meta.url));

// Use the browser adapter in the actual game to capture one frame. Preserve the
// original view-projection for a numerical check against renderer.project().
export async function readFrame(page, view) {
  const { baseline, matrix, description, size } = await page.evaluate(async (view) => {
    const { capture, frameInn } = await import('/src/lorenciaRay/capture.ts');
    const s = window.__scene,
      engine = s.getEngine();
    engine.stopRenderLoop();
    if (view) {
      if (__world.mapIndex !== view.map) throw Error('Wrong map for fixed view');
      const c = s.activeCamera;
      Object.assign(c, {
        alpha: view.yaw,
        beta: (90 - view.pitch) * Math.PI / 180,
        radius: view.radius,
        fov: view.fov * Math.PI / 180,
      });
      c.target.set(...view.target);
    } else frameInn(s);
    let baseline;
    for (let i = 0; i < 4; i++) {
      engine.beginFrame();
      try {
        s.render();
        if (i === 3) baseline = engine.getRenderingCanvas().toDataURL('image/png');
      } finally {
        engine.endFrame();
      }
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
    const bytes = [];
    const description = JSON.stringify(await capture(s, undefined, view?.map), (_, v) => {
      if (!ArrayBuffer.isView(v)) return v;
      const offset = bytes.length;
      bytes.push(new Uint8Array(v.buffer, v.byteOffset, v.byteLength));
      return { buf: offset, n: v.byteLength, t: v.constructor.name };
    });
    window.__lorenciaBytes = new Blob(bytes);
    return {
      baseline,
      matrix: Array.from(s.getTransformMatrix().m),
      description,
      size: window.__lorenciaBytes.size,
    };
  }, view);
  const bytes = Buffer.alloc(size);
  for (let offset = 0; offset < size; offset += 4194304) {
    const data = await page.evaluate(
      (i) =>
        new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(reader.result.split(',')[1]);
          reader.onerror = () => reject(reader.error);
          reader.readAsDataURL(window.__lorenciaBytes.slice(i, i + 4194304));
        }),
      offset
    );
    Buffer.from(data, 'base64').copy(bytes, offset);
  }
  let pos = 0,
    index = 0;
  const arrays = { Uint8Array, Float32Array, Uint32Array };
  const shot = JSON.parse(description, (_, v) => {
    if (v?.buf == null) return v;
    assert.equal(v.buf, index++);
    assert(Object.hasOwn(arrays, v.t));
    const data = Uint8Array.from(bytes.subarray(pos, pos + v.n));
    pos += v.n;
    return new arrays[v.t](data.buffer);
  });
  assert.equal(pos, size);
  return { baseline: Buffer.from(baseline.split(',')[1], 'base64'), matrix, shot };
}
export function alignment(shot, m, r) {
  let count = 0,
    maxError = 0;
  for (const { positions: a } of shot.draws) {
    for (let i = 0; i < a.length; i += 3 * Math.max(Math.floor(a.length / 45), 1)) {
      const x = a[i],
        y = a[i + 1],
        z = -a[i + 2],
        w = x * m[3] + y * m[7] + z * m[11] + m[15];
      if (w <= 0.01) continue;
      const px = shot.width * (1 + (x * m[0] + y * m[4] + z * m[8] + m[12]) / w) * 0.5;
      const py = shot.height * (1 - (x * m[1] + y * m[5] + z * m[9] + m[13]) / w) * 0.5;
      if (px < 0 || py < 0 || px >= shot.width || py >= shot.height) continue;
      const to = r.project([x, y, -z]);
      if (!to) continue;
      count++;
      maxError = Math.max(maxError, Math.hypot(px - to.x, py - to.y));
    }
  }
  assert(count > 0 && maxError < 0.05, 'Check the camera projection');
  return { count, maxError };
}

async function loadPipeline(winter) {
  // Use the same TS modules and the exact package installed in runtime/client.
  const rs = fromClient.resolve('raysynapse');
  const { outputFiles } = await fromWork('esbuild').build({
    stdin: {
      contents: winter
        ? "export * from './pipeline';export * from '../deviasRay/winter';"
        : "export * from './pipeline';export * from './dusk';export * from './ember';",
      resolveDir: fileURLToPath(new URL('../runtime/client/src/lorenciaRay/', import.meta.url)),
      loader: 'ts',
    },
    write: false,
    platform: 'node',
    format: 'esm',
    bundle: true,
    plugins: [
      {
        name: 'local-rs',
        setup(b) {
          b.onResolve({ filter: /^raysynapse$/ }, () => ({
            path: pathToFileURL(rs).href,
            external: true,
          }));
        },
      },
    ],
  });
  const dist = dirname(rs) + sep;
  globalThis.fetch = async (url) => {
    const path = fileURLToPath(url);
    assert(path.startsWith(dist));
    return new Response(await readFile(path), {
      headers: { 'content-type': path.endsWith('.wasm') ? 'application/wasm' : 'application/json' },
    });
  };
  return import(
    'data:text/javascript;base64,' + Buffer.from(outputFiles[0].contents).toString('base64')
  );
}
class CaptureCanvas {
  get clientWidth() {
    return this.width;
  }
  get clientHeight() {
    return this.height;
  }
  constructor(w, h) {
    this.width = w;
    this.height = h;
    this.ctx = new Frame(this);
  }
  getContext(k) {
    if (k !== 'webgpu') throw Error('not webgpu');
    return this.ctx;
  }
  getBoundingClientRect() {
    return { x: 0, y: 0, width: this.width, height: this.height, left: 0, top: 0 };
  }
  addEventListener() {}
  removeEventListener() {}
  async hasPixels() {
    await this.pending;
    return this.ctx.hasPixels;
  }
  toDataURL() {
    this.pending = this.ctx.capture();
    return '';
  }
}
class Frame {
  constructor(canvas) {
    this.canvas = canvas;
  }
  configure(o) {
    this.opts = o;
  }
  unconfigure() {
    this.tex?.destroy();
    this.tex = undefined;
  }
  getCurrentTexture() {
    const { device, format, usage, viewFormats } = this.opts;
    const { width, height } = this.canvas;
    if (this.tex?.width !== width || this.tex?.height !== height) {
      this.tex?.destroy();
      this.tex = device.createTexture({
        size: [width, height],
        format,
        viewFormats,
        usage: (usage ?? 16) | GPUTextureUsage.COPY_SRC,
      });
    }
    return this.tex;
  }
  async capture() {
    const { device, format } = this.opts,
      { width, height } = this.canvas;
    const row = Math.ceil((width * 4) / 256) * 256;
    const buf = device.createBuffer({
      size: row * height,
      usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST,
    });
    const cmd = device.createCommandEncoder();
    cmd.copyTextureToBuffer({ texture: this.tex }, { buffer: buf, bytesPerRow: row }, [
      width,
      height,
    ]);
    device.queue.submit([cmd.finish()]);
    await buf.mapAsync(GPUMapMode.READ);
    const pix = new Uint8Array(buf.getMappedRange()),
      out = Buffer.alloc(width * height * 4);
    for (let y = 0; y < height; y++)
      out.set(pix.subarray(y * row, y * row + width * 4), y * width * 4);
    if (format.startsWith('bgra'))
      for (let i = 0; i < out.length; i += 4) {
        let r = out[i];
        out[i] = out[i + 2];
        out[i + 2] = r;
      }
    buf.unmap();
    buf.destroy();
    this.hasPixels = false;
    for (let i = 0; i < out.length; i += 4 * 101) {
      if ((out[i] | out[i + 1] | out[i + 2]) > 2) {
        this.hasPixels = true;
        break;
      }
    }
    return fromWork('sharp')(out, { raw: { width, height, channels: 4 } })
      .png()
      .toBuffer();
  }
}

export async function renderOffscreen({ baseline, shot, matrix }, map = 0) {
  const { create, globals } = await import(pathToFileURL(fromWork.resolve('webgpu')));
  Object.assign(globalThis, globals);
  Object.defineProperty(navigator, 'gpu', {
    value: create(['backend=vulkan']),
    configurable: true,
  });
  globalThis.window = globalThis;
  globalThis.document = {
    visibilityState: 'visible',
    hidden: false,
    addEventListener() {},
    removeEventListener() {},
  };
  globalThis.location = new URL('http://localhost/');
  globalThis.requestAnimationFrame = (f) => setTimeout(() => f(performance.now()), 12);
  globalThis.cancelAnimationFrame = clearTimeout;
  globalThis.addEventListener = globalThis.removeEventListener = () => {};
  globalThis.HTMLCanvasElement = CaptureCanvas;
  globalThis.ImageData = class ImageData {
    constructor(data, width, height) {
      Object.assign(this, { data, width, height });
    }
  };
  const canvas = new CaptureCanvas(shot.width, shot.height);
  const pipe = await loadPipeline(map === 2);
  const stage = await pipe.start(shot, canvas, undefined, map === 2);
  try {
    if (map === 2) {
      await pipe.winter(stage, shot);
      await pipe.renderFrame(stage, pipe.WINTER_FRAMES, undefined, pipe.WINTER_DT);
      const final = await canvas.pending;
      const projection = alignment(shot, matrix, stage.renderer);
      const features = pipe.captureFeatures(stage.renderer);
      assert(features.programs?.missing === 0, 'Incomplete Devias rendering');
      return { files: [baseline, final], projection, features, weather: stage.renderer.stats.weather };
    }
    pipe.daylight(stage.renderer);
    await pipe.populate(stage, shot);
    await pipe.renderFrame(stage, 3);
    const basic = await canvas.pending;
    const rig = await pipe.dusk(stage, shot);
    await pipe.renderFrame(stage, 6);
    const custom = await canvas.pending;
    await pipe.ember(stage, shot, rig);
    await pipe.renderFrame(stage, pipe.EMBER_FRAMES, undefined, pipe.EMBER_DT);
    const final = await canvas.pending;
    const features = pipe.captureFeatures(stage.renderer);
    const { fires, programs } = features;
    assert(
      fires?.volumes === 9 && fires.drawn > 0 && programs?.missing === 0,
      'Incomplete Ember rendering'
    );
    const projection = alignment(shot, matrix, stage.renderer);
    return { files: [baseline, basic, custom, final], projection, features };
  } finally {
    await stage.renderer.dispose();
    delete navigator.gpu;
  }
}
