import { describe, expect, it } from 'vitest';
import { EnvBuilder, EnvCursor, RateBuilder, constant, envAt, rateAt, scaledSegs, sourceAt, timeAt } from './timeline';

describe('rate segments', () => {
  const segs = new RateBuilder(10, 5, 1.05).to(20, 1).to(30, 1).to(40, 0.98).build();

  it('integrates the rate exactly', () => {
    expect(sourceAt(segs, 10)).toBeCloseTo(5, 12);
    expect(sourceAt(segs, 20)).toBeCloseTo(5 + 10 * 1.025, 12);
    expect(sourceAt(segs, 30)).toBeCloseTo(5 + 10 * 1.025 + 10, 12);
    expect(sourceAt(segs, 40)).toBeCloseTo(5 + 10 * 1.025 + 10 + 10 * 0.99, 12);
    // After the last point the rate runs on; before the first, it runs backwards.
    expect(sourceAt(segs, 50)).toBeCloseTo(sourceAt(segs, 40) + 9.8, 12);
    expect(sourceAt(segs, 0)).toBeCloseTo(5 - 10.5, 12);
    expect(rateAt(segs, 15)).toBeCloseTo(1.025, 12);
    expect(rateAt(segs, 35)).toBeCloseTo(0.99, 12);
  });

  it('inverts', () => {
    for (let t = 0; t < 60; t += 0.37) expect(timeAt(segs, sourceAt(segs, t))).toBeCloseTo(t, 9);
  });

  it('scales a stretch of segments', () => {
    const pieces = scaledSegs(segs, 15, 35, 2);
    expect(pieces[0]).toMatchObject({ t0: 15, t1: 20 });
    expect(pieces[0].r0).toBeCloseTo(2.05, 12);
    expect(pieces[pieces.length - 1].t1).toBe(35);
    expect(pieces[pieces.length - 1].r1).toBeCloseTo(1.98, 12);
  });

  it('keeps the position for a plain constant rate', () => {
    const one = new RateBuilder(3, 7, 1).build();
    expect(one).toHaveLength(1);
    expect(sourceAt(one, 1003)).toBe(1007);
  });
});

describe('curves', () => {
  it('interpolates, steps and holds', () => {
    const env = new EnvBuilder().add(1, 0).add(2, 1).add(2, 0.5).add(4, 0.5).build();
    expect(envAt(env, 0)).toBe(0);
    expect(envAt(env, 1.5)).toBeCloseTo(0.5, 9);
    expect(envAt(env, 2 + 1e-5)).toBeCloseTo(0.5, 6);
    expect(envAt(env, 9)).toBe(0.5);
    expect(() => new EnvBuilder().add(2, 0).add(1, 0)).toThrow();
  });

  it('reads the same with a cursor', () => {
    const env = new EnvBuilder().curve(0, 10, (x) => x * x, 16).build();
    const c = new EnvCursor(env);
    for (let t = -1; t < 12; t += 0.05) expect(c.at(t)).toBeCloseTo(envAt(env, t), 12);
    // Going back works too.
    expect(c.at(1)).toBeCloseTo(envAt(env, 1), 12);
  });

  it('knows where it is flat', () => {
    const env = new EnvBuilder().add(1, 1).add(2, 0).add(3, 0).build();
    const c = new EnvCursor(env);
    expect(c.flat(0, 0.9)).toBe(true);
    expect(c.flat(0.5, 1.5)).toBe(false);
    expect(c.flat(2.1, 2.9)).toBe(true);
    expect(c.flat(5, 9)).toBe(true);
    expect(new EnvCursor(constant(0.3)).flat(0, 100)).toBe(true);
  });
});
