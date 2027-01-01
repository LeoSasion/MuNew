import { describe, expect, it } from 'vitest';
import type { Renderer } from 'raysynapse';
import { grow, type Species } from './flora';
import { createStandVisibility } from './standVisibility';
import { variations, type Plant } from './vegetation';

function pose() {
  return {
    camera: {
      position: { x: 4, y: 12, z: 4 },
      direction: [0, -1, 0],
      fov: Math.PI / 6,
      orthographicHeight: 0,
    },
    canvas: { width: 960, height: 540 },
    lighting: { direction: [0, 1, 0] },
  };
}
function plant(x: number, y = 1): Plant {
  return { species: 'pine', variant: 0, transform: { position: [x, y, 4], scale: [1, 1, 1] } };
}
function probe(...plants: Plant[]) {
  const r = pose();
  const controller = createStandVisibility(r as unknown as Renderer, plants);
  const bind = (index: number) => {
    const writes: boolean[] = [];
    controller.add(index, {
      set visible(value: boolean) {
        writes.push(value);
      },
      get visible() {
        return writes.at(-1) ?? true;
      },
    });
    return writes;
  };
  return { ...r, update: controller.update, bind };
}

describe('conservative woodland visibility', () => {
  it('switches whole cells and all their parts, including on camera cuts', () => {
    const { camera, bind, update } = probe(plant(4), plant(160), plant(166));
    const near = bind(0),
      bark = bind(1),
      crown = bind(1),
      tuft = bind(2);
    update();
    update();
    expect(near).toEqual([]);
    expect(bark).toEqual([false]);
    const late = bind(1);
    camera.position.x = 164;
    update();
    camera.position.x = 4;
    update();
    expect(near).toEqual([false, true]);
    for (const part of [bark, crown, tuft, late]) expect(part).toEqual([false, true, false]);
  });

  it('keeps shadow casters, honours low ground, resize and changing daylight', () => {
    const { camera, lighting, canvas, bind, update } = probe(plant(28), plant(68));
    const caster = bind(0),
      remote = bind(1);
    update();
    expect(caster).toEqual([]);
    expect(remote).toEqual([false]);
    lighting.direction = [1, 0.1, 0];
    update();
    lighting.direction = [0, 1, 0];
    update();
    camera.direction = [-0.6, -0.8, 0];
    canvas.width = 1760;
    update();
    expect(remote).toEqual([false, true, false, true]);
    const slope = probe(plant(4, -100), plant(68));
    const downhill = slope.bind(1);
    slope.update();
    expect(downhill).toEqual([]);
  });

  it('does not thrash under small movements through a cell boundary', () => {
    const { camera, bind, update } = probe(plant(44));
    const changes = bind(0);
    update();
    expect(changes).toEqual([false]);
    for (const x of [11, 12, 11, 12, 11]) {
      camera.position.x = x;
      update();
    }
    expect(changes).toEqual([false, true]);
    camera.position.x = 4;
    update();
    expect(changes).toEqual([false, true, false]);
  });

  it('restores the stand for shallow, unsupported or invalid projections and lights', () => {
    for (const change of [
      (v: ReturnType<typeof pose>) => (v.camera.direction = [0, -0.01, -1]),
      (v: ReturnType<typeof pose>) => (v.camera.direction = [0, 1, 0]),
      (v: ReturnType<typeof pose>) => (v.camera.direction = [0, -Infinity, 0]),
      (v: ReturnType<typeof pose>) => (v.camera.fov = NaN),
      (v: ReturnType<typeof pose>) => (v.camera.orthographicHeight = 15),
      (v: ReturnType<typeof pose>) => (v.camera.position.x = Infinity),
      (v: ReturnType<typeof pose>) => (v.canvas.height = 0),
      (v: ReturnType<typeof pose>) => (v.lighting.direction = [1, 0, 0]),
    ]) {
      const v = probe(plant(-180));
      const changes = v.bind(0);
      v.update();
      change(v);
      v.update();
      v.update();
      expect(changes).toEqual([false, true]);
    }
  });

  it('does not manage unknown transforms or objects hidden for another reason', () => {
    const bad = plant(170);
    bad.transform = { position: [170, 0, NaN] };
    const inverted = plant(200),
      tilted = plant(210);
    inverted.transform = { ...inverted.transform, scale: [1, -1, 1] };
    tilted.transform = { ...tilted.transform, rotation: [0.6, 0, 0, 0.8] };
    const { bind, update } = probe(bad, inverted, tilted);
    const writes = [bind(0), bind(1), bind(2)];
    update();
    expect(writes).toEqual([[], [], []]);
    const hidden = { visible: false };
    const view = pose();
    const controller = createStandVisibility(view as unknown as Renderer, [plant(200)]);
    controller.add(0, hidden);
    controller.update();
    view.camera.position.x = 200;
    controller.update();
    expect(hidden.visible).toBe(false);
  });

  it('bounds all generated upright cultivars, including the widest branches and roots', () => {
    for (const species of Object.keys(variations) as Species[]) {
      for (let i = 0; i < variations[species]; i++) {
        const { wood, leaves } = grow(species, i);
        for (const { positions: p } of [wood, leaves]) {
          let extent = 0;
          for (let k = 0; k < p.length; k += 3)
            extent = Math.max(extent, Math.hypot(p[k], p[k + 2]) / 4, p[k + 1] / 8, -p[k + 1]);
          expect(extent).toBeLessThanOrEqual(1);
        }
      }
    }
  });
});
