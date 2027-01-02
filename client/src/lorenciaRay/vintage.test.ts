import { expect, it, vi } from 'vitest';
import type { MeshInput } from 'raysynapse';
import type { Draw, RayStage } from './pipeline';
import { proportions } from './proportion';
import { seals, vessel, vintage } from './vintage';

vi.mock('raysynapse', () => ({}));

function source() {
  const positions = new Float32Array(648);
  for (let i = 0; i < 216; i++) {
    const x = i < 108 ? 135 : 125;
    positions.set(
      [
        x + (i & 1 ? 0.065 : -0.065),
        2.707 + (i & 2 ? 0.608 : 0),
        -134.3 + (i & 4 ? 0.064 : -0.064),
      ],
      i * 3
    );
  }
  return {
    name: 'bottle',
    surface: { alpha: 1 },
    positions,
    indices: Uint32Array.from({ length: 216 }, (_, i) => i),
  } as Draw;
}

it('fits only the corrected, independently indexed S6 bottle, never gear or a street bottle', () => {
  const raw = source(),
    draw = { ...raw, positions: proportions(raw)! };
  expect(vessel(raw, 324)).toBeUndefined();
  expect(vessel(draw, 0)).toBeUndefined();
  expect(vessel(draw, 324)?.h).toBeCloseTo(0.3344);
  expect(vessel(draw, 324)?.y).toBeCloseTo(2.704);
  expect(vessel({ ...draw, surface: { ...draw.surface!, character: true } }, 324)).toBeUndefined();
  draw.indices[108] = 15;
  expect(vessel(draw, 324)).toBeUndefined();
});

it('leaves an unfamiliar batch using shared geometry completely intact', async () => {
  const raw = source();
  raw.indices[0] = 108;
  const stage = { models: [{ reshape: vi.fn() }] } as unknown as RayStage;
  await vintage(stage, [{ ...raw, positions: proportions(raw)! }]);
  expect(stage.models[0]!.reshape).not.toHaveBeenCalled();
});

it('preserves the outdoor range and hides or restores only the matching decanter during a live refresh', async () => {
  const raw = source(),
    draw = { ...raw, positions: proportions(raw)! },
    before = draw.positions.slice();
  const mesh: MeshInput[] = [],
    updated: Float32Array[] = [];
  const stage = {
    models: [
      {
        reshape: (p: Float32Array) => {
          updated[0] = p.slice();
        },
      },
    ],
    renderer: {
      createMesh: (g: MeshInput) => {
        const id = mesh.push(g);
        return {
          reshape: (p: Float32Array) => {
            updated[id] = p.slice();
          },
          setTexture: async () => {},
        };
      },
      spawn: vi.fn(),
    },
  } as unknown as RayStage;
  vi.stubGlobal('ImageData', class {});
  try {
    const refresh = await vintage(stage, [draw]);
    expect(draw.positions).toEqual(before);
    expect(updated[0].slice(0, 324)).toEqual(raw.positions.slice(0, 324));
    expect(new Set(updated[0].slice(324)).size).toBe(3);
    expect(mesh).toHaveLength(2);
    // The glass on both sides of the liquid line writes depth.
    expect(mesh[1].material?.blend).not.toBe(true);
    expect(mesh[1].material?.roughness).toBeGreaterThan(0.19);
    for (const { positions, indices, normals, uvs } of mesh) {
      expect(normals!.length).toBe(positions.length);
      expect(uvs!.length * 3).toBe(positions.length * 2);
      expect(Array.from(indices!).every((j) => j * 3 < positions.length)).toBe(true);
      expect(Array.from(normals!).every(Number.isFinite)).toBe(true);
      let minArea = Infinity;
      for (let j = 0; j < indices!.length; j += 3) {
        const a = 2 * indices![j],
          b = 2 * indices![j + 1],
          c = 2 * indices![j + 2],
          uv = uvs!;
        const det =
          (uv[b] - uv[a]) * (uv[c + 1] - uv[a + 1]) - (uv[b + 1] - uv[a + 1]) * (uv[c] - uv[a]);
        minArea = Math.min(minArea, Math.abs(det));
      }
      expect(minArea).toBeGreaterThan(1e-7);
    }
    const hidden = raw.positions.slice();
    for (let j = 327; j < 648; j += 3) hidden.copyWithin(j, 324, 327);
    refresh(0, { ...raw, positions: hidden });
    expect(new Set(updated[1]).size).toBe(3);
    expect(new Set(updated[2]).size).toBe(3);
    refresh(0, raw);
    expect(updated[1]).toEqual(Float32Array.from(mesh[0].positions));
    expect(updated[2]).toEqual(Float32Array.from(mesh[1].positions));
  } finally {
    vi.unstubAllGlobals();
  }
});

it('keeps glass, stopper, foil and matte paper distinct in the shared ORM map', () => {
  const { color, orm, n } = seals();
  expect(color.length).toBe(n * n * 4);
  const row = (j: number) => 4 * (n * j + 4);
  expect(orm[row(8) + 1]).toBeLessThan(orm[row(24) + 1]);
  expect(orm[row(40) + 2]).toBeGreaterThan(155);
  const label = orm.slice(row(52));
  expect(label.some((v, i) => i % 4 === 2 && v === 199)).toBe(true);
  expect(label.some((v, i) => i % 4 === 1 && v === 197)).toBe(true);
});
