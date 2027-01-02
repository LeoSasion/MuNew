import { expect, it, vi } from 'vitest';
import { worldFrame } from './worldFrame';

it('does not install a pass on another map and releases before its first draw on return', () => {
  let ready = false;
  let owner = 'base';
  const draws: string[] = [];
  const scene = { render: () => { draws.push(owner); } };
  const frame = vi.fn((active: boolean, _dt: number) => {
    owner = active ? 'ray' : 'base';
  });
  const install = vi.fn(() => ({ frame }));
  const view = worldFrame(scene, () => ready, install);
  view.render(0.01);
  expect(install).not.toHaveBeenCalled();
  ready = true;
  view.render(0.02);
  view.render(0.03);
  expect(frame).toHaveBeenLastCalledWith(true, 0.03);
  ready = false;
  view.render(0.04);
  view.render(0.05);
  expect(frame.mock.calls).toEqual([[true, 0.02], [true, 0.03], [false, 0]]);
  expect(draws).toEqual(['base', 'base', 'ray', 'base', 'base']);
  ready = true;
  view.render(0.06);
  expect(install).toHaveBeenCalledOnce();
  expect(owner).toBe('ray');
  view.leave();
  view.leave();
  expect(owner).toBe('base');
  expect(frame).toHaveBeenCalledTimes(5);
});

it('does not submit a stale world when a change occurs inside a scene callback', () => {
  let ready = true;
  const frame = vi.fn();
  const scene = { render: vi.fn() };
  const view = worldFrame(scene, () => ready, () => ({ frame }));
  view.render(0.02);
  scene.render.mockImplementationOnce(() => { ready = false; });
  view.render(0.02);
  expect(frame.mock.calls).toEqual([[true, 0.02], [false, 0]]);
  expect(scene.render).toHaveBeenCalledTimes(2);
});

it('keeps the game drawing after an installation failure without retrying every frame', () => {
  const scene = { render: vi.fn() };
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  const install = vi.fn(() => { throw Error('missing canvas'); });
  try {
    const view = worldFrame(scene, () => true, install);
    view.render(0.02);
    view.render(0.02);
    expect(scene.render).toHaveBeenCalledTimes(2);
    expect(install).toHaveBeenCalledOnce();
    expect(warn).toHaveBeenCalledOnce();
  } finally {
    warn.mockRestore();
  }
});
