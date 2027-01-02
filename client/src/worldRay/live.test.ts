import { expect, it, vi } from 'vitest';
import { createLiveLoop } from './live';
import { rayMap, type RayMap } from './maps';

it('supports only the two offline maps and treats zero as a valid ID', () => {
  expect([0, 2, 3, 7, 1].map((i) => rayMap(true, i))).toEqual([
    0,
    2,
    undefined,
    undefined,
    undefined,
  ]);
  expect([0, 2].map((i) => rayMap(false, i))).toEqual([undefined, undefined]);
});

it('serializes a direct map change with a late capture, then uses the new map on return', async () => {
  const dispose = vi.fn(async () => {});
  const late = vi.fn(() => true);
  const seen: RayMap[] = [];
  let finish!: () => void;
  const done = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const show = vi.fn();
  const loop = createLiveLoop(async (_signal, map) => {
    seen.push(map);
    if (seen.length === 1) {
      await done;
      return { tick: late, dispose };
    }
    return { tick: () => true, dispose };
  }, show);
  const run = (id: RayMap) => {
    for (let i = 0; i < 5; i++) loop.frame(id, 0.02);
  };
  const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
  run(0);
  run(2);
  expect(seen).toEqual([0]);
  finish();
  await flush();
  expect(late).not.toHaveBeenCalled();
  expect(dispose).toHaveBeenCalledOnce();
  run(2);
  await flush();
  run(2);
  expect(show).toHaveBeenLastCalledWith('active');
  loop.frame(undefined, 0);
  await flush();
  run(0);
  await flush();
  expect(seen).toEqual([0, 2, 0]);
  expect(dispose).toHaveBeenCalledTimes(2);
});
