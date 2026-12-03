import { describe, expect, it } from 'vitest';
import { mapAtOnce } from './parallel';

const tick = () => new Promise((r) => setTimeout(r, 1));

describe('mapAtOnce', () => {
  it('keeps the order of the items and runs at most n at once', async () => {
    let running = 0;
    let most = 0;
    const out = await mapAtOnce([5, 1, 4, 2, 3], 2, async (x) => {
      running++;
      most = Math.max(most, running);
      for (let i = 0; i < x; i++) await tick();
      running--;
      return x * 10;
    });
    expect(out).toEqual([50, 10, 40, 20, 30]);
    expect(most).toBe(2);
  });

  it('starts nothing new after a failure', async () => {
    const started: number[] = [];
    await expect(
      mapAtOnce([1, 2, 3, 4, 5, 6], 2, async (x) => {
        started.push(x);
        await tick();
        if (x === 2) throw new Error('bad page');
        return x;
      }),
    ).rejects.toThrow('bad page');
    await tick();
    await tick();
    expect(started.length).toBeLessThan(6);
  });

  it('stops when canceled', async () => {
    const stop = new AbortController();
    const started: number[] = [];
    const run = mapAtOnce(
      [1, 2, 3, 4],
      1,
      async (x) => {
        started.push(x);
        if (x === 2) stop.abort();
        await tick();
        return x;
      },
      stop.signal,
    );
    await expect(run).rejects.toThrow('Canceled');
    expect(started).toEqual([1, 2]);
  });

  it('handles no items', async () => {
    expect(await mapAtOnce([], 3, async (x) => x)).toEqual([]);
  });
});
