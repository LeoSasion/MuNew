import { expect, it } from 'vitest';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine';
import { ArcRotateCamera, Mesh, Scene, Vector3 } from '../libs/babylon/exports';
import { handOverWorld } from './world';

it('suspends the default world draw, keeps transforms live and restores the original pass', () => {
  const engine = new NullEngine(),
    scene = new Scene(engine);
  try {
    const camera = new ArcRotateCamera('view', 1, 1, 5, Vector3.Zero(), scene);
    const mesh = new Mesh('torso', scene);
    let draws = 0,
      frames = 0;
    scene.onBeforeRenderObservable.add(() => frames++);
    scene.onBeforeDrawPhaseObservable.add(() => draws++);
    scene.render();
    const first = camera.globalPosition.clone();
    const pass = handOverWorld(scene);
    camera.alpha += 0.42;
    mesh.position.x = 5;
    scene.render();
    pass.check();
    expect(mesh.getWorldMatrix().m[12]).toBeCloseTo(5);
    expect(camera.globalPosition.equals(first)).toBe(false);
    expect(draws).toBe(1);
    expect(frames).toBe(2);
    expect(() => handOverWorld(scene)).toThrow();
    pass.restore();
    scene.render();
    expect(draws).toBe(2);
    expect(frames).toBe(3);
  } finally {
    scene.dispose();
    engine.dispose();
  }
});
