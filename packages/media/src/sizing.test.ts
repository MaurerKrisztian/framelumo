import { describe, expect, it } from 'vitest';
import { bitrateForQuality, correctBitrate, estimateBytes, fitInside, planForSize, resolutionLabel, scaleToShortSide } from './sizing';

describe('scaling', () => {
  it('scales by the short side and keeps even sizes', () => {
    expect(scaleToShortSide(1920, 1080, 720)).toEqual({ width: 1280, height: 720 });
    expect(scaleToShortSide(1080, 1920, 720)).toEqual({ width: 720, height: 1280 });
    expect(scaleToShortSide(640, 360, 720)).toEqual({ width: 640, height: 360 });
    expect(scaleToShortSide(1365, 767, 480)).toEqual({ width: 854, height: 480 });
    expect(fitInside(5120, 2880, 3840, 2160)).toEqual({ width: 3840, height: 2160 });
  });

  it('labels resolutions', () => {
    expect(resolutionLabel(1920, 1080)).toBe('1080p');
    expect(resolutionLabel(1080, 1920)).toBe('1080p');
    expect(resolutionLabel(3840, 2160)).toBe('4K');
    expect(resolutionLabel(1000, 700)).toBe('700p');
  });
});

describe('planForSize', () => {
  const src1080p60 = { width: 1920, height: 1080, fps: 60 };

  it('drops frame rate and resolution so a 1-minute 1080p60 clip fits 20 MB', () => {
    const plan = planForSize({ maxBytes: 20e6, duration: 60, source: src1080p60, hasAudio: true, codec: 'avc' });
    expect(plan.goodQuality).toBe(true);
    expect(plan.fps).toBe(30);
    expect(plan.height).toBeLessThanOrEqual(1080);
    expect(plan.height).toBeGreaterThanOrEqual(720);
    const bytes = estimateBytes(plan.videoBitrate, plan.audioBitrate, 60);
    expect(bytes).toBeLessThanOrEqual(20e6);
    expect(bytes).toBeGreaterThan(17e6);
  });

  it('keeps full resolution when there is plenty of room', () => {
    const plan = planForSize({ maxBytes: 500e6, duration: 60, source: src1080p60, hasAudio: true, codec: 'avc' });
    expect(plan).toMatchObject({ width: 1920, height: 1080, fps: 60, audioBitrate: 128_000 });
  });

  it('flags clips that are too long for the limit and suggests a duration', () => {
    const plan = planForSize({ maxBytes: 10e6, duration: 1800, source: src1080p60, hasAudio: true, codec: 'avc' });
    expect(plan.goodQuality).toBe(false);
    expect(plan.height).toBe(240);
    expect(plan.maxGoodDuration).toBeGreaterThan(30);
    expect(plan.maxGoodDuration).toBeLessThan(600);
    expect(estimateBytes(plan.videoBitrate, plan.audioBitrate, 1800)).toBeLessThanOrEqual(10e6);
  });

  it('respects a user resolution cap and portrait video', () => {
    const plan = planForSize({ maxBytes: 100e6, duration: 30, source: { width: 1080, height: 1920, fps: 30 }, hasAudio: false, codec: 'avc', maxShortSide: 720 });
    expect(plan).toMatchObject({ width: 720, height: 1280, fps: 30, audioBitrate: 0 });
  });

  it('gives audio-only files an audio bitrate that fits', () => {
    const plan = planForSize({ maxBytes: 5e6, duration: 300, source: null, hasAudio: true, codec: 'avc' });
    expect(plan.audioBitrate).toBeLessThanOrEqual(5e6 * 8 / 300);
    expect(plan.audioBitrate).toBeGreaterThan(100_000);
  });
});

describe('bitrates', () => {
  it('orders quality presets and codecs sensibly', () => {
    const high = bitrateForQuality(1920, 1080, 30, 'high', 'avc');
    const small = bitrateForQuality(1920, 1080, 30, 'small', 'avc');
    const av1 = bitrateForQuality(1920, 1080, 30, 'high', 'av1');
    expect(high).toBeGreaterThan(small);
    expect(av1).toBeLessThan(high);
    expect(high).toBeGreaterThan(4e6);
    expect(high).toBeLessThan(9e6);
  });

  it('corrects for encoder overshoot', () => {
    // Asked for 2 Mbps for 60 s, got a file 15 % too big.
    const next = correctBitrate({ requestedVideoBps: 2e6, actualBytes: 23e6, maxBytes: 20e6, audioBps: 96_000, duration: 60 });
    expect(next).toBeLessThan(2e6);
    expect(next).toBeGreaterThan(1.3e6);
  });
});
