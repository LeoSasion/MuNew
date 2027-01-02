import { describe, it, expect, vi, afterEach } from 'vitest';
import type { Scene } from '../libs/babylon/exports';
import { followLights } from './stream';
import { openStream } from '../worldRay/stream';
import { renderFrame, type RayStage } from './pipeline';
import type { Shot } from './capture';
import type { InnLights } from './dusk';
vi.mock('raysynapse', () => ({ checkSupport: async () => ({ ok: true, slow: true }) }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
describe('live lighting and capture', () => {
  it('keeps a software WebGPU device from taking over automatically', async () => {
    vi.stubGlobal('location', { search: '?renderer=webgl' });
    await expect(
      openStream({} as Scene, {} as HTMLCanvasElement, new AbortController().signal, 0)
    ).rejects.toThrow(/软件适配器/);
  });
  it('ignores software WebGPU overrides in production', async () => {
    vi.stubEnv('DEV', false);
    vi.stubGlobal('location', { search: '?ray=ember' });
    await expect(
      openStream({} as Scene, {} as HTMLCanvasElement, new AbortController().signal, 2)
    ).rejects.toThrow(/软件适配器/);
  });
  it('follows the chest plate independently of a torch slot being reused', () => {
    const poses = Float32Array.of(1, 2, 3, 4, 5, 6);
    const shot = {
      lamps: [[1, 2, 3]],
      draws: [{ surface: { name: 'upper_03_m', character: true }, positions: poses }],
    } as unknown as Shot;
    let on = true;
    const scene = {
      lights: [
        {
          name: 'torchLight1',
          isEnabled: () => on,
          isDisposed: () => false,
          intensity: 3,
          getAbsolutePosition: () => ({ x: 6, y: 2, z: 7 }),
        },
      ],
    } as unknown as Scene;
    const rig = {
      torches: [{ position: [2, 3, 4], intensity: [2, 1, 1] }],
      bounce: { position: [7, 4, 2] },
    } as unknown as InnLights;
    const step = followLights(scene, shot, rig);
    poses[2] += 2;
    poses[5] += 2;
    step();
    expect(rig.torches[0].position).toEqual([7, 3, -6]);
    expect(rig.bounce.position).toEqual([7, 4, 4]);
    on = false;
    step();
    expect(rig.torches[0].intensity).toEqual([0, 0, 0]);
    on = true;
    step();
    expect(rig.torches[0].intensity).toEqual([2, 1, 1]);
  });
  it('rejects blank readbacks and honours cancellation between attempts', async () => {
    vi.stubGlobal('requestAnimationFrame', (f: () => void) => f());
    let n = 0;
    const canvas = { toDataURL: () => String(++n), hasPixels: async () => n === 2 };
    const renderer = {
      canvas,
      render: vi.fn(),
      resetHistory: vi.fn(),
      device: { queue: { onSubmittedWorkDone: async () => {} } },
    };
    const stage = { renderer, errors: [] } as unknown as RayStage;
    await expect(renderFrame(stage, 1)).resolves.toBe('2');
    await expect(renderFrame(stage, 1)).rejects.toThrow(/有效画面/);
    const controller = new AbortController();
    renderer.render.mockImplementationOnce(() => controller.abort());
    await expect(renderFrame(stage, 1, controller.signal)).rejects.toMatchObject({
      name: 'AbortError',
    });
  });
});

it('settles geometry before presentation without a second simulation step', async () => {
  const { renderMoving } = await import('./pipeline');
  const calls: string[] = [];
  let clear = true;
  let time = 0;
  const present: boolean[] = [];
  const render = (dt = 0) => {
    calls.push('draw ' + dt);
    time += dt;
    present.push(!clear);
    clear = false;
  };
  const update = (dt: number) => {
    calls.push('update ' + dt);
    clear = true;
  };
  for (const dt of [0.02, 0.05, 0.01]) {
    renderMoving({ render, stats: { shadows: { updates: 0 } } }, update, dt);
    expect(present.at(-1)).toBe(true);
    expect(calls.slice(-3)).toEqual(['update ' + dt, 'draw 0', 'draw ' + dt]);
  }
  expect(time).toBeCloseTo(0.08);
});

it('settles a second shadow refresh once without advancing time again', async () => {
  const { renderMoving } = await import('./pipeline');
  const update = vi.fn();
  const render = vi.fn();
  const fast = { shadows: { updates: 0 } };
  const refresh = { shadows: { updates: 3 } };
  const renderer = {
    render,
    get stats() {
      return render.mock.calls.length >= 2 ? refresh : fast;
    },
  };
  renderMoving(renderer, update, 0.05);
  expect(update.mock.calls).toEqual([[0.05]]);
  expect(render.mock.calls).toEqual([[0], [0.05], [0]]);
  render.mockClear();
  renderMoving({ render, stats: { shadows: null } }, update, 0.02);
  expect(render.mock.calls).toEqual([[0], [0.02]]);
});
