import { expect, it, vi } from 'vitest';
import { harvest } from './harvest';
import { proportions } from './proportion';
import type { Draw, RayStage } from './pipeline';

function source(name = 'apple', count = 144, x = 127.276, z = -128.077, bottom = 2.598, h = 0.168) {
  const positions = new Float32Array(count * 6);
  for (let i = 0; i < 2 * count; i++)
    positions.set(
      [
        (i < count ? 62 : x) + (i & 1 ? 0.08 : -0.08),
        bottom + (i & 2 ? h : 0),
        z + (i & 4 ? 0.08 : -0.08),
      ],
      i * 3
    );
  return {
    name,
    positions,
    surface: { alpha: 1 },
    indices: Uint32Array.from({ length: 2 * count }, (_, i) => i),
  } as Draw;
}
const adjusted = (d: Draw) => ({ ...d, positions: proportions(d)! });

it('hides only the tray fruit, leaves the outdoor apples alone and follows the live source', () => {
  const raw = source(),
    draw = adjusted(raw),
    before = draw.positions.slice();
  const object = { visible: true },
    reshape = vi.fn();
  const stage = {
    models: [{ reshape }],
    renderer: { createMesh: vi.fn(), spawn: () => object },
  } as unknown as RayStage;
  const update = harvest(stage, [draw]);
  const result: Float32Array = reshape.mock.calls[0][0];
  expect(draw.positions).toEqual(before);
  expect(result.slice(0, 432)).toEqual(before.slice(0, 432));
  expect(result[435]).toBe(result[432]);
  const collapsed = { ...raw, positions: raw.positions.slice() };
  collapsed.positions.fill(0, 432);
  update(0, collapsed);
  expect(object.visible).toBe(false);
  update(0, raw);
  expect(object.visible).toBe(true);
  expect(reshape.mock.calls[2][0]).toEqual(result);
});

it('rejects cross-linked geometry, missing fruit and unknown positions', () => {
  const stage = { models: [{ reshape: vi.fn() }] } as unknown as RayStage;
  const draw = adjusted(source());
  draw.indices[0] = 144;
  harvest(stage, [draw]);
  harvest(stage, [adjusted(source('pot3', 12, 127.266, -128.237, 2.782, 0.088))]);
  harvest(stage, [adjusted(source('apple', 144, 125))]);
  expect(stage.models[0]!.reshape).not.toHaveBeenCalled();
});

it('builds a compact glazed bowl with per-berry colour and bounded highlights', () => {
  const createMesh = vi.fn();
  const stage = {
    models: [{ reshape: vi.fn() }],
    renderer: { createMesh, spawn: () => ({}) },
  } as unknown as RayStage;
  harvest(stage, [adjusted(source('plate2', 330, 127.309, -128.464, 2.607, 0.278))]);
  expect(createMesh).toHaveBeenCalledOnce();
  const { positions, colours, normals } = createMesh.mock.calls[0][0];
  expect(colours.length).toBe((positions.length * 4) / 3);
  expect(colours.every((v: number) => v >= 0 && v <= 1)).toBe(true);
  expect(normals.every(Number.isFinite)).toBe(true);
  const heights = positions.filter((_: number, j: number) => j % 3 === 1);
  expect(Math.min(...heights)).toBeCloseTo(2.494);
  expect(Math.max(...heights)).toBeLessThan(2.735);
});
