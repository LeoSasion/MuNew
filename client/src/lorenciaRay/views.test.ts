import { afterEach, beforeEach, expect, it } from 'vitest';
import { NullEngine } from '@babylonjs/core/Engines/nullEngine';
import { ArcRotateCamera, Scene, Vector3 } from '../libs/babylon/exports';
import { cameraPose, STAND } from './capture';
import { frameView, viewpoints, rememberCamera } from './views';

let scene: Scene, camera: ArcRotateCamera;
beforeEach(() => {
  scene = new Scene(new NullEngine());
  camera = new ArcRotateCamera('view', -0.82, 0.64, 12, new Vector3(135, 1.65, 131), scene);
  camera.minZ = 0.1;
  camera.fovMode = ArcRotateCamera.FOVMODE_HORIZONTAL_FIXED;
  camera.inertialAlphaOffset = 0.125;
  camera.lowerRadiusLimit = 8;
  scene.render(false);
});
afterEach(() => scene.getEngine().dispose());

for (const key of Object.keys(viewpoints) as (keyof typeof viewpoints)[]) {
  it('matches the RaySynapse ' + key + ' view and restores the exact orbit', () => {
    const restore = rememberCamera(scene);
    const initial = cameraPose(scene);
    const target = camera.target.clone();
    frameView(scene, key);
    for (let i = 0; i < 4; i++) scene.render(false);

    const { eye, aim, fov } = viewpoints[key];
    const expected = Vector3.FromArray(aim).subtract(Vector3.FromArray(eye)).normalize();
    const pose = cameraPose(scene);
    expect(pose.near).toBe(0.055);
    expect((pose.fov * 180) / Math.PI).toBeCloseTo(fov, 4);
    const up = Vector3.Up().subtract(expected.scale(expected.y)).normalize();
    for (let axis = 0; axis < 3; axis++) {
      expect(pose.position[axis]).toBeCloseTo(eye[axis], 4);
      expect(pose.direction[axis]).toBeCloseTo(expected.asArray()[axis], 4);
      expect(pose.up[axis]).toBeCloseTo(up.asArray()[axis], 4);
    }
    restore();
    expect(camera.target.equals(target)).toBe(true);
    expect(camera.inertialAlphaOffset).toBe(0.125);
    expect(camera.minZ).toBe(0.1);
    expect(camera.fovMode).toBe(ArcRotateCamera.FOVMODE_HORIZONTAL_FIXED);
    expect(cameraPose(scene)).toEqual(initial);
  });
}

it('keeps the original street framing as the default preset', () => {
  frameView(scene, 'street');
  scene.render(false);
  expect(camera.alpha).toBe(STAND.yaw);
  expect(camera.radius).toBe(STAND.radius);
  expect(camera.minZ).toBe(0.1);
  expect((cameraPose(scene).fov * 180) / Math.PI).toBeCloseTo(STAND.fov, 4);
});
