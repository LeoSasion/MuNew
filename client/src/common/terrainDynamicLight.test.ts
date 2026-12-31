import { describe, expect, it, vi } from 'vitest';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine';
import { Scene } from '@babylonjs/core/scene';
import { TERRAIN_SIZE } from './terrain/consts';
import {
  disposeTerrainDynamicLight,
  getTerrainLightTexture,
  uploadTerrainLightDelta,
  writeTerrainOpenness,
  initTerrainDynamicLight,
  registerTerrainLight,
  requestBakedTerrainLight,
  requestBodyTerrainLight,
  requestTerrainLight,
  terrainLightTouchedVersion,
  terrainLightTouchesSample,
  updateTerrainDynamicLight,
  type TerrainLightEmitter,
} from './terrainDynamicLight';

function rng(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function bakedField(random: () => number): Float32Array {
  const field = new Float32Array(TERRAIN_SIZE * TERRAIN_SIZE * 3);
  for (let i = 0; i < field.length; i++) field[i] = 0.05 + random();
  return field;
}

function emitter(
  x: number,
  z: number,
  range: number,
  color = { r: 0.8, g: 0.5, b: 0.2 }
): TerrainLightEmitter & { position: { x: number; y: number; z: number } } {
  return { position: { x, y: 0, z }, range, color: () => color };
}

/** The bilinear sample as it was written before the per-channel closure was hoisted. */
function referenceSample(field: Float32Array, x: number, y: number): number[] {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const i1 = (yi * TERRAIN_SIZE + xi) * 3;
  const i2 = (yi * TERRAIN_SIZE + xi + 1) * 3;
  const i3 = ((yi + 1) * TERRAIN_SIZE + xi + 1) * 3;
  const i4 = ((yi + 1) * TERRAIN_SIZE + xi) * 3;
  const xd = x - xi;
  const yd = y - yi;

  const channel = (c: number) => {
    const left = field[i1 + c] + (field[i4 + c] - field[i1 + c]) * yd;
    const right = field[i2 + c] + (field[i3 + c] - field[i2 + c]) * yd;

    return left + (right - left) * xd;
  };

  return [channel(0), channel(1), channel(2)];
}

describe('terrainLightTouchesSample', () => {
  it('is false wherever the lit fields still equal the bake', () => {
    const random = rng(7);
    const baked = bakedField(random);
    initTerrainDynamicLight(baked);

    const disposers = [
      registerTerrainLight(emitter(40.3, 52.8, 3)),
      registerTerrainLight(emitter(47.9, 50.1, 2)),
      registerTerrainLight(emitter(120.5, 200.5, 5)),
    ];
    updateTerrainDynamicLight(1000);

    const lit = { x: 0, y: 0, z: 0 };
    const body = { x: 0, y: 0, z: 0 };
    const bake = { x: 0, y: 0, z: 0 };
    let touchedDiffers = 0;

    for (let n = 0; n < 20000; n++) {
      const x = 30 + random() * 30;
      const z = 40 + random() * 25;

      requestTerrainLight(x, z, lit);
      requestBodyTerrainLight(x, z, body);
      requestBakedTerrainLight(x, z, bake);

      if (terrainLightTouchesSample(x, z)) {
        if (lit.x !== bake.x || lit.y !== bake.y || lit.z !== bake.z) {
          touchedDiffers++;
        }
        continue;
      }

      expect([lit.x, lit.y, lit.z]).toEqual([bake.x, bake.y, bake.z]);
      expect([body.x, body.y, body.z]).toEqual([bake.x, bake.y, bake.z]);
    }

    expect(touchedDiffers).toBeGreaterThan(0);
    expect(terrainLightTouchesSample(40, 52)).toBe(true);
    expect(terrainLightTouchesSample(10, 10)).toBe(false);

    for (const dispose of disposers) dispose();
    updateTerrainDynamicLight(1016);
  });

  it('numbers every change of the set, idling included', () => {
    initTerrainDynamicLight(bakedField(rng(3)));
    updateTerrainDynamicLight(0);

    const idle = terrainLightTouchedVersion();
    const torch = emitter(60.2, 60.2, 2);
    const dispose = registerTerrainLight(torch);

    updateTerrainDynamicLight(16);
    const lit = terrainLightTouchedVersion();
    expect(lit).not.toBe(idle);
    expect(terrainLightTouchesSample(60, 60)).toBe(true);

    // Within its tile the set holds.
    torch.position.x = 60.7;
    updateTerrainDynamicLight(32);
    expect(terrainLightTouchedVersion()).toBe(lit);

    // Across a tile it is rebuilt.
    torch.position.x = 64.1;
    updateTerrainDynamicLight(48);
    const moved = terrainLightTouchedVersion();
    expect(moved).not.toBe(lit);
    expect(terrainLightTouchesSample(64, 60)).toBe(true);
    expect(terrainLightTouchesSample(57, 60)).toBe(false);

    // Switched off: nothing is touched.
    updateTerrainDynamicLight(64, false);
    expect(terrainLightTouchedVersion()).not.toBe(moved);
    expect(terrainLightTouchesSample(64, 60)).toBe(false);

    dispose();
    updateTerrainDynamicLight(80);
  });
});

describe('the bilinear sample', () => {
  it('matches the per-channel closure it replaced, bit for bit', () => {
    const random = rng(11);
    const baked = bakedField(random);
    initTerrainDynamicLight(baked);

    const out = { x: 0, y: 0, z: 0 };

    for (let n = 0; n < 5000; n++) {
      const x = random() * (TERRAIN_SIZE - 1);
      const z = random() * (TERRAIN_SIZE - 1);

      expect(requestBakedTerrainLight(x, z, out)).toBe(true);
      expect([out.x, out.y, out.z]).toEqual(referenceSample(baked, x, z));
    }
  });
});

it('skips unchanged uploads and preserves alpha when moving or clearing the last light', () => {
  const engine = new NullEngine();
  const scene = new Scene(engine);
  try {
    initTerrainDynamicLight(new Float32Array(TERRAIN_SIZE * TERRAIN_SIZE * 3));
    const texture = getTerrainLightTexture(scene);
    const upload = vi.spyOn(texture, 'update');
    const torch = emitter(12, 20, 2);
    const off = registerTerrainLight(torch);
    const frame = () => {
      updateTerrainDynamicLight(16);
      uploadTerrainLightDelta();
    };
    frame();
    frame();
    expect(upload).toHaveBeenCalledTimes(1);
    writeTerrainOpenness(new Uint8Array(TERRAIN_SIZE * TERRAIN_SIZE).fill(99));
    frame();
    expect(upload).toHaveBeenCalledTimes(2);
    writeTerrainOpenness(new Uint8Array(TERRAIN_SIZE * TERRAIN_SIZE).fill(99));
    frame();
    expect(upload).toHaveBeenCalledTimes(2);
    torch.position.x = 45;
    frame();
    const index = (20 * TERRAIN_SIZE + 12) * 4;
    const pixels = upload.mock.calls[2][0] as Uint8Array;
    expect([...pixels.slice(index, index + 4)]).toEqual([0, 0, 0, 99]);
    expect(pixels[index + 33 * 4]).toBeGreaterThan(0);
    off();
    frame();
    frame();
    expect(upload).toHaveBeenCalledTimes(4);
    expect(pixels[index + 33 * 4]).toBe(0);
    expect(pixels[index + 33 * 4 + 3]).toBe(99);
  } finally {
    disposeTerrainDynamicLight();
    engine.dispose();
  }
});

it('keeps the idle bake intact until first light and drops fields on a map change', () => {
  const value = { x: 0, y: 0, z: 0 };
  const bake = new Float32Array(TERRAIN_SIZE ** 2 * 3);
  const copy = vi.spyOn(bake, 'slice');
  try {
    initTerrainDynamicLight(bake);
    registerTerrainLight(emitter(7, 8, 2));
    updateTerrainDynamicLight(1, false);
    expect(requestTerrainLight(7, 8, value)).toBe(true);
    expect(value.x).toBe(0);
    expect(requestBodyTerrainLight(7, 8, value)).toBe(true);
    expect(value.x).toBe(0);
    expect(copy).not.toHaveBeenCalled();
    updateTerrainDynamicLight(2);
    requestTerrainLight(7, 8, value);
    expect(value.x).toBe(Math.fround(.8));
    requestBakedTerrainLight(7, 8, value);
    expect(value.x).toBe(0);
    requestBodyTerrainLight(7, 8, value);
    expect(value.x).toBeGreaterThan(0);
    updateTerrainDynamicLight(3, false);
    requestTerrainLight(7, 8, value);
    expect(value.x).toBe(0);
    updateTerrainDynamicLight(4);
    expect(copy).toHaveBeenCalledTimes(1);
    initTerrainDynamicLight(new Float32Array(TERRAIN_SIZE ** 2 * 3).fill(.25));
    updateTerrainDynamicLight(5);
    expect(requestTerrainLight(7, 8, value)).toBe(true);
    expect(value).toEqual({ x: .25, y: .25, z: .25 });
    requestBodyTerrainLight(7, 8, value);
    expect(value).toEqual({ x: .25, y: .25, z: .25 });
  } finally {
    copy.mockRestore();
    disposeTerrainDynamicLight();
  }
  expect(requestTerrainLight(7, 8, value)).toBe(false);
});

it('reuses nonlinear falloff while still recomputing color, share and sub-tile motion', () => {
  const lamp = {
    ...emitter(20, 30, 3),
    falloff: 1.4,
    color: (t: number) => ({ r: t, g: 0, b: 0 }),
  };
  const out = { x: 0, y: 0, z: 0 };
  initTerrainDynamicLight(new Float32Array(TERRAIN_SIZE ** 2 * 3));
  const off = registerTerrainLight(lamp);
  const power = vi.spyOn(Math, 'pow');
  try {
    updateTerrainDynamicLight(1);
    expect(power).toHaveBeenCalled();
    power.mockClear();
    updateTerrainDynamicLight(4, true, new Map([[lamp, .5]]));
    expect(power).not.toHaveBeenCalled();
    requestTerrainLight(20, 30, out);
    expect(out.x).toBe(2);
    lamp.position.x = 20.25;
    updateTerrainDynamicLight(1);
    expect(power).toHaveBeenCalled();
    requestTerrainLight(20, 30, out);
    expect(out.x).toBe(Math.fround((2.75 / 3) ** 1.4));
  } finally {
    power.mockRestore();
    off();
    disposeTerrainDynamicLight();
  }
});

it('keeps the zero floor outside a lamp even with a negative bake', () => {
  initTerrainDynamicLight(new Float32Array(TERRAIN_SIZE ** 2 * 3).fill(-.25));
  const out = { x: 1, y: 1, z: 1 };
  try {
    registerTerrainLight(emitter(80, 80, 4));
    updateTerrainDynamicLight(0);
    expect(requestBodyTerrainLight(5.75, 6, out)).toBe(true);
    expect(out).toEqual({ x: 0, y: 0, z: 0 });
    updateTerrainDynamicLight(1, false);
    requestBodyTerrainLight(5.75, 6, out);
    expect(out).toEqual({ x: -.25, y: -.25, z: -.25 });
  } finally {
    disposeTerrainDynamicLight();
  }
});
