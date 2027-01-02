import type { RayMap } from './maps';
import type { Scene } from '../libs/babylon/exports';

export { rayMap } from './maps';

type WorldPass = { frame(map: RayMap | undefined, dt: number): void };

// Release the previous map's custom pass before Babylon advances its camera.
// Its normal draw is then available on the very first frame of an unported map.
// While RaySynapse owns the pass, scene.render only advances gameplay state.
export function worldFrame(
  scene: Pick<Scene, 'render'>,
  readyMap: () => RayMap | undefined,
  install?: () => WorldPass
) {
  let pass: WorldPass | undefined;
  let current: RayMap | undefined;

  function leave() {
    if (current == null) return;
    current = undefined;
    pass?.frame(undefined, 0);
  }

  function render(dt: number) {
    if (!pass && !install) return scene.render();
    if (current != null && current !== readyMap()) leave();
    scene.render();
    // Loading and disposal can also complete during the scene callbacks.
    const map = readyMap();
    if (current !== map) leave();
    if (map == null) return;
    if (install) {
      try {
        pass = install();
      } catch (error) {
        console.warn('RaySynapse setup failed. Keeping the game canvas.', error);
      }
      install = undefined;
    }
    current = map;
    pass?.frame(map, dt);
  }

  return { render, leave };
}
