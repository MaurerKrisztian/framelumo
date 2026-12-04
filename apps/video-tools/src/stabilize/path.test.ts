import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, gaussian, nearestFrame, planStabilization, requiredZoom, type Analysis, type Settings } from './path';

const ASPECT = 9 / 16;

/** A deterministic shake: several wobbles at unrelated frequencies. */
const shake = (i: number, k: number) => k * (Math.sin(i * 1.7) + 0.6 * Math.sin(i * 2.9 + 1) + 0.4 * Math.sin(i * 0.83 + 2));

/** Analysis of a 30 fps clip whose camera path is `path(i)` (shift in fractions of the width, turn). */
function analysis(n: number, path: (i: number) => { x: number; y: number; a?: number }, lost: number[] = []): Analysis {
  const an: Analysis = {
    width: 1920,
    height: 1080,
    times: Float64Array.from({ length: n }, (_, i) => i / 30),
    dx: new Float32Array(n),
    dy: new Float32Array(n),
    da: new Float32Array(n),
    ds: new Float32Array(n),
    lost: new Uint8Array(n),
  };
  for (let i = 1; i < n; i++) {
    const p = path(i);
    const q = path(i - 1);
    an.dx[i] = p.x - q.x;
    an.dy[i] = p.y - q.y;
    an.da[i] = (p.a ?? 0) - (q.a ?? 0);
  }
  for (const i of lost) an.lost[i] = 1;
  return an;
}

const settings = (s: Partial<Settings> = {}): Settings => ({ ...DEFAULT_SETTINGS, ...s });

describe('requiredZoom', () => {
  it('needs no zoom when nothing moves', () => {
    expect(requiredZoom(0, 0, 0, 0, ASPECT)).toBeCloseTo(1, 9);
  });

  it('needs to zoom in to hide a shift', () => {
    // Shifting by 5 % of the width leaves a gap; 0.5 / (0.5 − 0.05) hides it.
    expect(requiredZoom(0.05, 0, 0, 0, ASPECT)).toBeCloseTo(0.5 / 0.45, 6);
    expect(requiredZoom(0, -0.03, 0, 0, ASPECT)).toBeCloseTo(ASPECT / 2 / (ASPECT / 2 - 0.03), 6);
  });

  it('needs to zoom in to hide a turn', () => {
    const z = requiredZoom(0, 0, 0.02, 0, ASPECT);
    expect(z).toBeGreaterThan(1.02);
    expect(z).toBeLessThan(1.05);
    expect(requiredZoom(0, 0, -0.02, 0, ASPECT)).toBeCloseTo(z, 9);
  });

  it('needs less when the frame is enlarged already', () => {
    expect(requiredZoom(0, 0, 0, Math.log(1.1), ASPECT)).toBeCloseTo(1 / 1.1, 6);
  });
});

describe('gaussian', () => {
  it('leaves a steady pan alone, even at the ends', () => {
    const v = Float64Array.from({ length: 200 }, (_, i) => 0.002 * i + 0.1);
    const out = new Float64Array(200);
    gaussian(v, 0, 200, 15, out);
    for (let i = 0; i < 200; i++) expect(out[i]).toBeCloseTo(v[i], 9);
  });

  it('removes a fast wobble', () => {
    const v = Float64Array.from({ length: 300 }, (_, i) => Math.sin(i * 2));
    const out = new Float64Array(300);
    gaussian(v, 0, 300, 10, out);
    for (let i = 20; i < 280; i++) expect(Math.abs(out[i])).toBeLessThan(0.01);
    // At the ends a slow drift may remain, but no wobble.
    for (let i = 1; i < 299; i++) expect(Math.abs(out[i + 1] - 2 * out[i] + out[i - 1])).toBeLessThan(0.002);
  });
});

describe('planStabilization', () => {
  it('takes the shake out of a pan and keeps the pan', () => {
    const an = analysis(300, (i) => ({ x: 0.002 * i + shake(i, 0.004), y: shake(i + 50, 0.003) }));
    const plan = planStabilization(an, settings());
    expect(plan.shake.after).toBeLessThan(plan.shake.before * 0.1);
    // The camera still pans: the steady path ends near where the shaky one does.
    expect(plan.steady.x[299]).toBeCloseTo(0.598, 1);
    expect(plan.zoom).toBeGreaterThan(1);
    expect(plan.zoom).toBeLessThanOrEqual(1 + DEFAULT_SETTINGS.maxZoom + 1e-9);
    expect(plan.fill.every((f) => f === 0)).toBe(true);
  });

  it('never needs more zoom than allowed, even for big shakes', () => {
    const an = analysis(300, (i) => ({ x: shake(i, 0.03), y: shake(i + 9, 0.03), a: shake(i + 3, 0.01) }));
    for (const maxZoom of [0.03, 0.1, 0.2]) {
      const plan = planStabilization(an, settings({ maxZoom }));
      expect(plan.zoom).toBeLessThanOrEqual(1 + maxZoom + 1e-9);
      for (let i = 0; i < plan.frames; i++) expect(requiredZoom(plan.cx[i], plan.cy[i], plan.ca[i], plan.cs[i], ASPECT)).toBeLessThanOrEqual(plan.zoom + 1e-6);
      // More room, steadier result.
      expect(plan.shake.after).toBeLessThan(plan.shake.before);
    }
    const tight = planStabilization(an, settings({ maxZoom: 0.03 }));
    const roomy = planStabilization(an, settings({ maxZoom: 0.2 }));
    expect(roomy.shake.after).toBeLessThan(tight.shake.after);
  });

  it('holds still in locked mode', () => {
    const an = analysis(240, (i) => ({ x: shake(i, 0.005), y: shake(i + 4, 0.004) }));
    const plan = planStabilization(an, settings({ camera: 'locked', maxZoom: 0.15 }));
    const xs = Array.from(plan.steady.x);
    expect(Math.max(...xs) - Math.min(...xs)).toBeLessThan(1e-9);
    expect(plan.shake.after).toBeLessThan(1e-9);
  });

  it('stronger smoothing gives a steadier result', () => {
    const an = analysis(300, (i) => ({ x: 0.001 * i + shake(i, 0.002) + 0.02 * Math.sin(i / 20), y: shake(i, 0.002) }));
    const low = planStabilization(an, settings({ strength: 0.1, maxZoom: 0.3 }));
    const high = planStabilization(an, settings({ strength: 0.9, maxZoom: 0.3 }));
    expect(high.shake.after).toBeLessThan(low.shake.after);
  });

  it('keeps the full frame and fills the edges when asked', () => {
    const an = analysis(200, (i) => ({ x: shake(i, 0.01), y: shake(i + 2, 0.01) }));
    const plan = planStabilization(an, settings({ edges: 'fill' }));
    expect(plan.zoom).toBe(1);
    expect(plan.fill.some((f) => f === 1)).toBe(true);
  });

  it('starts over after a cut', () => {
    // Two shots; the second starts far from the first.
    const an = analysis(200, (i) => ({ x: (i < 100 ? 0 : 0.5) + shake(i, 0.003), y: 0 }), [100]);
    const plan = planStabilization(an, settings());
    // No correction drags the second shot toward the first.
    for (let i = 0; i < 200; i++) expect(Math.abs(plan.cx[i])).toBeLessThan(0.05);
  });
});

describe('camera path', () => {
  it('follows a camera that pans while it rolls exactly', () => {
    // True poses: shift t_k and turn θ_k of the picture since frame 0. Each frame's measured move
    // is M_k = A_k ∘ A_{k−1}⁻¹, which also turns the shift built up before it.
    const n = 120;
    const pose = (i: number) => ({ x: 0.004 * i, y: 0.001 * i, a: 0.02 * Math.sin(i * 0.9) });
    const an = analysis(n, () => ({ x: 0, y: 0 }));
    for (let i = 1; i < n; i++) {
      const p = pose(i);
      const q = pose(i - 1);
      const da = p.a - q.a;
      an.da[i] = da;
      an.dx[i] = p.x - (Math.cos(da) * q.x - Math.sin(da) * q.y);
      an.dy[i] = p.y - (Math.sin(da) * q.x + Math.cos(da) * q.y);
    }
    const plan = planStabilization(an, settings({ maxZoom: 0.3 }));
    for (let i = 0; i < n; i++) {
      expect(plan.raw.x[i]).toBeCloseTo(pose(i).x, 5);
      expect(plan.raw.y[i]).toBeCloseTo(pose(i).y, 5);
      expect(plan.raw.a[i]).toBeCloseTo(pose(i).a, 5);
    }
  });
});

describe('nearestFrame', () => {
  it('finds the frame at a time, even slightly off', () => {
    const times = Float64Array.from({ length: 10 }, (_, i) => i / 30);
    expect(nearestFrame(times, 0)).toBe(0);
    expect(nearestFrame(times, 3 / 30)).toBe(3);
    expect(nearestFrame(times, 3 / 30 - 0.001)).toBe(3);
    expect(nearestFrame(times, 3 / 30 + 0.001)).toBe(3);
    expect(nearestFrame(times, 5)).toBe(9);
    expect(nearestFrame(times, -1)).toBe(0);
  });
});
