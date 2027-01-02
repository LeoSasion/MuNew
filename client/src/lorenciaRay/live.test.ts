import { describe, expect, it, vi } from 'vitest';
import { createLiveLoop } from './live';

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
const makeStream = () => ({
  tick: vi.fn((_dt: number) => true),
  dispose: vi.fn(async () => {}),
});
function fixture(open: (signal: AbortSignal) => Promise<ReturnType<typeof makeStream>>) {
  const show = vi.fn();
  const setup = vi.fn(open);
  const loop = createLiveLoop(setup, show);
  function frames(n = 4) {
    for (let i = 0; i < n; i++) loop.frame(0, 0.02);
  }
  return { loop, show, frames, setup };
}

describe('live Lorencia presentation', () => {
  it('only reveals the current scene after a successful frame and releases it on warp', async () => {
    const stream = makeStream();
    const { loop, show, frames, setup } = fixture(async () => stream);
    frames(3);
    expect(setup).not.toHaveBeenCalled();
    frames(10);
    await flush();
    expect(setup).toHaveBeenCalledOnce();
    expect(show).toHaveBeenLastCalledWith('loading');
    frames(2);
    expect(stream.tick).toHaveBeenCalledTimes(2);
    expect(stream.tick).toHaveBeenCalledWith(0.02);
    expect(show).toHaveBeenLastCalledWith('active');
    loop.frame(undefined, 0.02);
    expect(show).toHaveBeenLastCalledWith('waiting');
    expect(stream.dispose).toHaveBeenCalledOnce();
    await flush();
    frames();
    expect(setup).toHaveBeenCalledTimes(2);
  });

  it('aborts on map change and safely disposes an obsolete asynchronous result', async () => {
    let finish!: (s: ReturnType<typeof makeStream>) => void;
    const { loop, show, frames, setup } = fixture(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        })
    );
    const stream = makeStream();
    frames();
    loop.frame(undefined, 0.02);
    expect(setup.mock.calls[0][0].aborted).toBe(true);
    frames(20);
    expect(setup).toHaveBeenCalledOnce();
    finish(stream);
    await flush();
    expect(stream.dispose).toHaveBeenCalledOnce();
    expect(stream.tick).not.toHaveBeenCalled();
    expect(show).not.toHaveBeenCalledWith('active');
  });

  it('honours cancellation for the rest of this session', async () => {
    const stream = makeStream();
    const { loop, show, frames, setup } = fixture(async () => stream);
    frames();
    loop.cancel();
    await flush();
    frames(24);
    expect(setup).toHaveBeenCalledOnce();
    expect(show).toHaveBeenLastCalledWith('cancelled');
    expect(stream.dispose).toHaveBeenCalledOnce();
  });

  it('rebuilds on topology changes and keeps GPU exceptions out of the gameplay loop', async () => {
    const first = makeStream(),
      next = makeStream();
    const { show, frames, setup } = fixture(async () => next);
    setup.mockResolvedValueOnce(first);
    first.tick.mockReturnValue(false);
    frames();
    await flush();
    frames(1);
    expect(show).toHaveBeenLastCalledWith('waiting');
    await flush();
    frames();
    await flush();
    frames(1);
    expect(show).toHaveBeenLastCalledWith('active');
    next.tick.mockImplementation(() => {
      throw Error('lost device');
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      frames(1);
      await flush();
      frames(60);
      expect(next.dispose).toHaveBeenCalledOnce();
      expect(show).toHaveBeenLastCalledWith('failed');
      expect(setup).toHaveBeenCalledTimes(2);
    } finally {
      warn.mockRestore();
    }
  });
});
