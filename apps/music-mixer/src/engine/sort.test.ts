import { describe, expect, it } from 'vitest';
import { pathCost, sortTracks, type SortItem } from './sort';

function rng(seed: number) {
  let s = seed;
  return () => {
    s = (s * 16807) % 2147483647;
    return s / 2147483647;
  };
}

describe('sortTracks', () => {
  const rand = rng(5);
  const items: SortItem[] = Array.from({ length: 60 }, (_, i) => ({
    id: `t${i}`,
    bpm: i % 9 === 0 ? null : 115 + Math.floor(rand() * 20),
    key: i % 7 === 0 ? null : Math.floor(rand() * 24),
    title: `Song ${60 - i}`,
  }));
  const byId = new Map(items.map((x) => [x.id, x]));

  it('makes a smoother order and keeps the opener', () => {
    const order = sortTracks(items, 'smooth');
    expect(order[0]).toBe('t0');
    expect(new Set(order).size).toBe(items.length);
    const cost = pathCost(order.map((id) => byId.get(id)!));
    expect(cost).toBeLessThan(pathCost(items) * 0.6);
  });

  it('sorts by tempo, key and title', () => {
    const up = sortTracks(items, 'bpm-up').map((id) => byId.get(id)!.bpm);
    const known = up.filter((b): b is number => b !== null);
    expect(known).toEqual([...known].sort((a, b) => a - b));
    expect(up.slice(-1)[0]).toBeNull();
    const title = sortTracks(items, 'title').map((id) => byId.get(id)!.title);
    expect(title[0]).toBe('Song 1');
    expect(title[1]).toBe('Song 2');
    const shuffled = sortTracks(items, 'shuffle', rng(9));
    expect(new Set(shuffled).size).toBe(items.length);
    expect(sortTracks(items, 'key')).toHaveLength(items.length);
  });

  it('is quick for a big crate', () => {
    const big = Array.from({ length: 300 }, (_, i) => ({ id: `${i}`, bpm: 100 + (i * 37) % 50, key: (i * 5) % 24, title: `${i}` }));
    const t = performance.now();
    sortTracks(big, 'smooth');
    expect(performance.now() - t).toBeLessThan(3000);
  });
});
