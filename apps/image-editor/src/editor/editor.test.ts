import { describe, expect, it } from 'vitest';
import { apply, chain, constrainRect, imageToSource, invert, largestRect, rectInside, rotate, sourceToImage, translate } from './geometry';
import { curveLut, curveTable, FILTERS } from './filters';
import { autoAdjust, measure } from './auto';
import { cleanCurve, CURVES_DEFAULT, docAssets, IDENTITY_CURVE, MIX_DEFAULT, newDoc, normalizeDoc, type Doc } from './doc';
import { dabFalloff } from './masks';
import { makeMask, toSource } from './mask-actions';

const close = (a: number[], b: number[], eps = 1e-6) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i], 5 - Math.log10(eps / 1e-6)));

describe('geometry', () => {
  it('turns the source a quarter turn clockwise per step', () => {
    const W = 400;
    const H = 300;
    // The source's top-left corner ends up top-right after one clockwise turn.
    close(apply(sourceToImage(W, H, { turns: 1, flipX: false, flipY: false, angle: 0 }), 0, 0), [H, 0]);
    close(apply(sourceToImage(W, H, { turns: 2, flipX: false, flipY: false, angle: 0 }), 0, 0), [W, H]);
    close(apply(sourceToImage(W, H, { turns: 3, flipX: false, flipY: false, angle: 0 }), 0, 0), [0, W]);
    close(apply(sourceToImage(W, H, { turns: 0, flipX: true, flipY: false, angle: 0 }), 0, 0), [W, 0]);
  });

  it('inverts exactly', () => {
    const g = { turns: 3 as const, flipX: true, flipY: false, angle: 7.5 };
    const m = chain(imageToSource(640, 480, g), sourceToImage(640, 480, g));
    close(apply(m, 123, 45), [123, 45]);
    close(apply(chain(invert(rotate(0.4)), rotate(0.4), translate(3, 4)), 1, 1), [4, 5]);
  });

  it('keeps the crop on the straightened picture', () => {
    expect(rectInside({ x: 0, y: 0, w: 400, h: 300 }, 400, 300, 0)).toBe(true);
    expect(rectInside({ x: 0, y: 0, w: 400, h: 300 }, 400, 300, 5)).toBe(false);
    const r = largestRect(400, 300, 10, 4 / 3);
    expect(rectInside(r, 400, 300, 10)).toBe(true);
    expect(r.w / r.h).toBeCloseTo(4 / 3, 3);
    expect(r.w).toBeLessThan(400);
    expect(r.w).toBeGreaterThan(300);
    // Dragging past the edge stops at it.
    const c = constrainRect({ x: 50, y: 50, w: 100, h: 100 }, { x: -80, y: 50, w: 230, h: 100 }, 400, 300, 0);
    expect(c.x).toBeCloseTo(0, 1);
  });
});

describe('filters', () => {
  it('interpolates curves monotonically through their points', () => {
    const t = curveTable([[0, 0], [64, 56], [192, 206], [255, 255]]);
    expect(t[0]).toBe(0);
    expect(t[255]).toBe(1);
    expect(t[64]).toBeCloseTo(56 / 255, 3);
    for (let i = 1; i < 256; i++) expect(t[i]).toBeGreaterThanOrEqual(t[i - 1]);
  });

  it('builds a lookup table for every filter', () => {
    for (const f of FILTERS) expect(curveLut(f)).toHaveLength(1024);
    const none = curveLut(FILTERS[0]);
    expect([none[0], none[4 * 128], none[4 * 255]]).toEqual([0, 128, 255]);
  });
});

describe('auto enhance', () => {
  it('brightens a dark, flat picture and leaves a good one mostly alone', () => {
    const px = (n: number, f: (i: number) => [number, number, number]) => {
      const d = new Uint8ClampedArray(n * 4);
      for (let i = 0; i < n; i++) {
        const [r, g, b] = f(i);
        d.set([r, g, b, 255], i * 4);
      }
      return d;
    };
    const dark = autoAdjust(measure(px(4096, (i) => [30 + (i % 50), 28 + (i % 50), 26 + (i % 50)])));
    expect(dark.exposure).toBeGreaterThan(20);
    expect(dark.contrast).toBeGreaterThan(0);
    const good = autoAdjust(measure(px(4096, (i) => { const v = Math.round((i / 4096) * 255); return [v, v, v]; })));
    expect(Math.abs(good.exposure)).toBeLessThan(10);
    expect(good.temperature).toBe(0);
  });
});

describe('masks', () => {
  it('fades a brush dab from its hard core to nothing at its edge', () => {
    expect(dabFalloff(0, 0)).toBe(1);
    expect(dabFalloff(1, 0.5)).toBe(0);
    expect(dabFalloff(0.4, 0.5)).toBe(1);
    // Smooth and decreasing between the core and the edge.
    let prev = 1;
    for (let r = 0.5; r <= 1; r += 0.05) {
      const v = dabFalloff(r, 0.5);
      expect(v).toBeLessThanOrEqual(prev);
      prev = v;
    }
    expect(dabFalloff(0.75, 0.5)).toBeCloseTo(0.5, 5);
  });

  it('places new masks on the visible part of the picture, in source pixels', () => {
    let doc = newDoc('a1', 400, 300);
    doc = { ...doc, geometry: { ...doc.geometry, turns: 1, crop: { x: 0, y: 0, w: 300, h: 400 } } };
    const radial = makeMask(doc, 'radial');
    if (radial.kind !== 'radial') throw new Error('not radial');
    // The centre of the turned picture is the centre of the source.
    expect(radial.x).toBeCloseTo(200, 5);
    expect(radial.y).toBeCloseTo(150, 5);
    // Its axes follow the picture as seen: a quarter turn.
    expect(Math.abs(radial.rotation)).toBeCloseTo(90, 5);
    const linear = makeMask(doc, 'linear');
    if (linear.kind !== 'linear') throw new Error('not linear');
    // Full effect at the top of the turned picture: the source's left edge.
    expect([linear.x0, linear.y0]).toEqual(toSource(doc, 150, 400 * 0.04));
    expect(linear.x0).toBeCloseTo(16, 5);
    // A background mask is the subject inverted.
    const bg = makeMask(doc, 'background', { asset: 'a2' });
    expect(bg.kind).toBe('subject');
    expect(bg.invert).toBe(true);
    expect(() => makeMask(doc, 'subject')).toThrow();
  });
});

describe('documents', () => {
  it('fills in what older saved documents lack, and lists the pictures they use', () => {
    const old = { ...newDoc('a1', 10, 10) } as Partial<Doc>;
    delete old.masks;
    delete old.curves;
    delete old.mix;
    delete old.cutout;
    const doc = normalizeDoc(old as Doc);
    expect(doc.masks).toEqual([]);
    expect(doc.curves).toBe(CURVES_DEFAULT);
    expect(doc.mix).toBe(MIX_DEFAULT);
    expect(doc.cutout).toBeNull();
    const withMasks: Doc = { ...doc, cutout: 'a3', masks: [makeMask(doc, 'subject', { asset: 'a2' }), makeMask(doc, 'brush')] };
    expect([...docAssets(withMasks)].sort()).toEqual(['a1', 'a2', 'a3']);
  });

  it('cleans tone curve points', () => {
    expect(cleanCurve([])).toBe(IDENTITY_CURVE);
    // Sorted, clamped, rounded, one per input level, with both ends.
    expect(
      cleanCurve([
        [200, 300],
        [64.4, 40],
        [64, 50],
        [-5, 10],
      ]),
    ).toEqual([
      [0, 10],
      [64, 50],
      [200, 255],
      [255, 255],
    ]);
    const many = Array.from({ length: 30 }, (_, i) => [i * 8, i * 8] as [number, number]);
    const pts = cleanCurve(many);
    expect(pts.length).toBe(14);
    expect(pts[0][0]).toBe(0);
    expect(pts[pts.length - 1][0]).toBe(255);
  });
});
