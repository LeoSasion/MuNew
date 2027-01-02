import type { Draw } from './pipeline';
import { worktops } from './worktops';
import { furniture } from './furniture';
import { tapers } from './tapers';
import { Joinery, type Point } from './joinery';
import { mount } from './finishes';
import { hall } from './hall';
import { tabletop } from './tabletop';
import { counter } from './counter';
import { lamps, pendants, brackets, crown } from './pendant';
import type { RayStage } from './pipeline';

export function workshop() {
  const b = new Joinery(),
    h = new Joinery();
  hall(b);
  tabletop(b);
  tapers(b);
  counter(b);
  furniture(b);
  lamps(b, h);
  return { b, h };
}
export async function decorate({ renderer: r }: RayStage, draws: Draw[] = []) {
  const { b, h } = workshop();
  const { models, hanging } = await mount(r, b, h, 'Lorencia inn');
  const top = await worktops(r, draws, b);
  const warm = (position: Point, p: number, range: number, radius: number) =>
    r.addLight({
      position,
      intensity: [p, p * 0.416, p * 0.133],
      range,
      radius,
    });
  const lights = [
    ...pendants.map((p) => warm(p, 2.64, 3.65, 0.21)),
    ...brackets.map((p, i) => warm(p, i === 0 ? 1.44 : 2.78, 3.98, 0.254)),
    warm(crown, 6.8, 5.1, 0.65),
    // Cool backlight from the left-hand window catches the keeper's hair.
    r.addLight({
      position: [123.62, 3.66, -136.72],
      direction: [0.28, -0.43, 0.87],
      inner: 0.24,
      outer: 0.62,
      intensity: [1.36, 2.51, 3.63],
      radius: 0.27,
      range: 2.66,
    }),
    r.addLight({
      position: [125.14, 3.649, -125.148],
      direction: [-0.22, -1, 0.04],
      inner: 0.7,
      outer: 1.26,
      intensity: [5.6, 2.51, 0.93],
      radius: 0.46,
      range: 4.9,
    }),
    r.addLight({
      position: [125.41, 2.766, -132.041],
      direction: [-0.48, -0.25, -0.83],
      inner: 0.61,
      outer: 1.25,
      intensity: [3.94, 2.69, 1.62],
      radius: 0.68,
      range: 5.8,
    }),
    r.addLight({
      position: [123.017, 3.52, -132.5],
      direction: [0.78, -0.31, -0.55],
      inner: 0.44,
      outer: 1.1,
      intensity: [2.68, 3.87, 5.92],
      radius: 0.54,
      range: 6.1,
    }),
  ];
  let visible = true;
  const tick = () => {
    const low = r.camera.position.toArray()[1] < 4.35;
    if (visible === low) return;
    visible = low;
    for (const o of hanging) o.visible = low;
  };
  tick();
  return {
    tick,
    dispose() {
      top?.unload();
      for (const light of lights) light.remove();
      for (const m of models) m.unload();
    },
  };
}
