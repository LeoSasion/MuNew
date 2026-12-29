import { expect, it, vi } from 'vitest';
import { Vector3, type Scene } from '../libs/babylon/exports';
import { cardsLayer } from './cards';

const { create, release } = vi.hoisted(() => ({ create: vi.fn(), release: vi.fn() }));
vi.mock('../store', () => ({ Store: {} }));
vi.mock('./core', () => ({
  TICK: .04, acquireCard: create, releaseCard: release,
  additiveMaterial: (scene: Scene) => ({scene, diffuseTexture: {}}),
  lightCardGain: () => 1, lerp: (a: number,b: number,k: number) => a+(b-a)*k,
  clamp01: (n: number) => Math.min(1, Math.max(0,n)),
}));

it('keeps per-scene ramps isolated, skips static transforms and updates moving cards', () => {
  const scenes = [{},{}] as Scene[];
  const options = { texture: 't', colour: [1,0,1] as const, size: 1, ticks: 4, aspect: 2 };
  create.mockImplementation((scene, material) => ({
    getScene: () => scene, material, scaling: Vector3.Zero(), position: Vector3.Zero(), rotation: Vector3.Zero(),
  }));
  try {
    const at = new Vector3(1,2,3);
    for (const scene of scenes) cardsLayer.spawn(scene, at, {...options, colourEnd: [0,1,0]});
    cardsLayer.spawn(scenes[0], at, {...options, velocity: [1,1,0], grow: .25, drag: .5});
    const [a,b,c] = create.mock.results.map(r => r.value);
    const position = vi.spyOn(a.position, 'set');
    const scaling = vi.spyOn(a.scaling, 'set');
    cardsLayer.update?.(0,.04);
    cardsLayer.update?.(0,.04);
    expect(a.material.scene).toBe(scenes[0]);
    expect(b.material.scene).toBe(scenes[1]);
    expect(position).not.toHaveBeenCalled();
    expect(scaling).not.toHaveBeenCalled();
    expect(c.scaling.asArray()).toEqual([1.5,3,1.5]);
    expect(c.position.asArray()).toEqual([2.5,3.5,3]);
    cardsLayer.reset?.();
    expect(release).toHaveBeenCalledWith(scenes[1],b);
    expect(release).toHaveBeenCalledTimes(3);
  } finally {
    cardsLayer.reset?.();
  }
});
