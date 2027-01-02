import type { Scene } from '../libs/babylon/exports';

type WorldPass = { frame(ready: boolean, dt: number): void };

// Release the previous map's custom pass before Babylon advances its camera.
// Its normal draw is then available on the very first frame of an unported map.
// While RaySynapse owns the pass, scene.render only advances gameplay state.
export function worldFrame(
  scene: Pick<Scene, 'render'>,
  ready: () => boolean,
  install?: () => WorldPass
) {
  let pass: WorldPass | undefined;
  let current = false;

  function leave() {
    if (!current) return;
    current = false;
    pass?.frame(false, 0);
  }

  function render(dt: number) {
    if (!pass && !install) return scene.render();
    if (current && !ready()) leave();
    scene.render();
    // Loading and disposal can also complete during the scene callbacks.
    if (!ready()) return leave();
    if (install) {
      try {
        pass = install();
      } catch (error) {
        console.warn('RaySynapse setup failed. Keeping the game canvas.', error);
      }
      install = undefined;
    }
    current = !!pass;
    pass?.frame(true, dt);
  }

  return { render, leave };
}
