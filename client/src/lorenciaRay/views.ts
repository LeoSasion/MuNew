import { ArcRotateCamera, type Scene } from '../libs/babylon/exports';
import { frameInn } from './capture';

// RaySynapse world coordinates and vertical field of view in degrees.
export const viewpoints = {
  bar: { label: '酒馆吧台', eye: [125.8, 3.05, -130.6], aim: [124.2, 2.94, -135.2], fov: 53 },
  side: {
    label: '沿吧台看酒架',
    eye: [128.45, 3.1, -132.33],
    aim: [124.6, 2.95, -134.85],
    fov: 54,
  },
  seat: { label: '酒馆客席', eye: [123.75, 3.32, -131.55], aim: [125.55, 2.8, -126.8], fov: 57 },
  door: { label: '门内看街', eye: [125.65, 3.1, -132], aim: [130.4, 2.95, -132], fov: 57 },
  market: { label: '东街栅栏', eye: [138, 4, -136], aim: [149, 2.8, -141], fov: 51 },
  cross: {
    label: '酒馆外斜俯视',
    eye: [141.55, 10.75, -124.83],
    aim: [134.7, 2.34, -131.54],
    fov: 42,
  },
  canal: { label: '南桥灯影', eye: [142.6, 10.65, -160.3], aim: [133.8, 2.5, -154.6], fov: 41 },
  gate: { label: '南门拱廊', eye: [134.56, 3.88, -162], aim: [133.6, 6.15, -150], fov: 57 },
  rampart: { label: '城墙远景', eye: [158.65, 18.3, -157.18], aim: [133.6, 5.4, -133], fov: 46 },
  belfry: { label: '水井小巷', eye: [153.2, 11.5, -124.8], aim: [146.0, 2.18, -117.48], fov: 42 },
  wood: { label: '西林营火', eye: [67.5, 7.64, -117.2], aim: [62.5, 2.12, -123.5], fov: 49 },
  trail: { label: '东岸浅滩', eye: [172.4, 8.36, -108.7], aim: [165, 2.06, -115.2], fov: 46 },
  north: { label: '北桥远眺', eye: [128.75, 7.1, -94.42], aim: [135.43, 2.4, -101.42], fov: 48 },
  eastern: { label: '东门长街', eye: [171.65, 3.24, -128.7], aim: [149.71, 4.39, -127.8], fov: 53 },
  graves: { label: '墓园', eye: [146.1, 11.9, -218.8], aim: [139.32, 2.8, -211.45], fov: 46 },
} as const;
export type FixedView = 'street' | keyof typeof viewpoints;

export function frameView(scene: Scene, view: FixedView) {
  const camera = scene.activeCamera as ArcRotateCamera;
  camera.fovMode = ArcRotateCamera.FOVMODE_VERTICAL_FIXED;
  if (view === 'street') {
    frameInn(scene);
    return;
  }
  const { eye, aim, fov } = viewpoints[view];
  // Reflect Z before calculating the orbit. ArcRotateCamera sets alpha from
  // the target-to-eye vector, which points opposite the viewing direction.
  const dx = eye[0] - aim[0],
    dy = eye[1] - aim[1],
    dz = aim[2] - eye[2];
  camera.target.set(aim[0], aim[1], -aim[2]);
  camera.alpha = Math.atan2(dz, dx);
  camera.beta = Math.atan2(Math.hypot(dx, dz), dy);
  camera.radius = Math.hypot(dx, dy, dz);
  camera.fov = (fov * Math.PI) / 180;
  camera.minZ = 0.055;
}

export function rememberCamera(scene: Scene) {
  const camera = scene.activeCamera as ArcRotateCamera;
  const { alpha, beta, radius, fov, fovMode, minZ } = camera;
  const target = camera.target.clone();
  return () => {
    camera.target.copyFrom(target);
    Object.assign(camera, { alpha, beta, radius, fov, fovMode, minZ });
    if (!scene.isDisposed && scene.activeCamera === camera) scene.updateTransformMatrix(true);
  };
}
