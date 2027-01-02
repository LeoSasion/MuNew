import { expect, it } from 'vitest';
import type { Shot } from '../lorenciaRay/capture';
import { paintSnow } from './snow';
import { winterLamps } from './lamps';
import { findWindows } from './windows';

function sample(a: number, b = -1, weight = 0, x = 218.21, z = 23.75, value = 202) {
  const rgba = Uint8Array.of(value, value, value, 255);
  const orm = new Uint8Array(4);
  const height = paintSnow(rgba, orm, 0, x, z, a, b, weight, true);
  return { height, rgba, orm };
}

it('reserves specular highlights for ice and does not turn the plank or rug into snow', () => {
  for (const ice of [5, 6]) {
    expect(sample(ice).orm[1]).toBeLessThan(sample(0).orm[1]);
    expect(sample(ice).rgba[2]).toBeGreaterThan(sample(ice).rgba[0]);
  }
  expect(sample(1).orm[1]).toBeGreaterThan(sample(0).orm[1]);
  for (const indoor of [3, 10, 11, 12, 13]) {
    expect([...sample(indoor).rgba]).toEqual([202, 202, 202, 255]);
  }
});

it('works in world metres, including a diagonal transition between snow and ice', () => {
  const first = sample(0),
    last = sample(5);
  expect(sample(0, 5, 0)).toEqual(first);
  expect(sample(0, 5, 1)).toEqual(last);
  expect(sample(0, 5, 0.37)).toEqual(sample(5, 0, 0.63));
  expect(sample(0, 5, 0.5).orm[1]).toBeGreaterThan(last.orm[1]);
  expect(sample(0, 5, 0.5).orm[1]).toBeLessThan(first.orm[1]);
  expect(sample(0, -1, 0, 218.17).height).not.toBe(first.height);
  for (const layer of [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13]) {
    const { height, orm } = sample(layer);
    expect(Number.isFinite(height)).toBe(true);
    expect([...orm.slice(2)]).toEqual([0, 255]);
  }
});

it('uses World3 lamp placements, converts centimetres and reflects depth only once', () => {
  const p = { pos: { x: 23200, y: 2750, z: 169 }, rot: { x: 0, y: 0, z: 0 }, scale: 0.74 };
  const records = [66, 54, 56, 19, 78].map((id) => ({ ...p, id }));
  const lights = winterLamps([...records, { ...p, id: 66, scale: 1 }]);
  expect(lights.map((l) => l.kind)).toEqual(['hearth', 'candle', 'candle', 'camp']);
  expect(lights[0].position).toEqual([232, 1.99, -27.5]);
});

it('recovers a window only from a complete set of three ribbons, never from a character', () => {
  const p = new Float32Array(54);
  for (let i = 0; i < 3; ++i) {
    p.set([7, 3.8, i, 7, 3, i, 8.25, 2.5, i], i * 18);
  }
  const d = {
    name: 'light_02',
    positions: p,
    surface: { width: 64, height: 2, emissive: true, character: false },
  } as Shot['draws'][number];
  const windows = findWindows(d);
  expect(windows).toHaveLength(1);
  expect(windows[0].centre[1]).toBeCloseTo(3.4);
  expect(windows[0].dx).toBeCloseTo(1);
  expect(findWindows({ ...d, positions: p.subarray(0, 36) })).toEqual([]);
  expect(findWindows({ ...d, surface: { ...d.surface!, character: true } })).toEqual([]);
});
