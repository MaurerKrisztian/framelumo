import { describe, expect, it } from 'vitest';
import { bubbleRect, defaultName, outputSize, recordingBitrate, sanitizeSettings, DEFAULT_SETTINGS } from './settings';

describe('outputSize', () => {
  it('scales big screens into the quality box with even sizes', () => {
    expect(outputSize(2560, 1440, '1080p')).toEqual({ width: 1920, height: 1080 });
    expect(outputSize(5120, 2880, 'max')).toEqual({ width: 3840, height: 2160 });
    expect(outputSize(1365, 767, '1080p')).toEqual({ width: 1366, height: 768 });
  });

  it('never scales up and handles portrait screens', () => {
    expect(outputSize(1280, 800, '1440p')).toEqual({ width: 1280, height: 800 });
    expect(outputSize(1080, 2340, '1080p')).toEqual({ width: 886, height: 1920 });
  });
});

describe('bubbleRect', () => {
  it('places the camera bubble in a corner with a margin', () => {
    const br = bubbleRect(1920, 1080, 'medium', 'br');
    expect(br.size).toBe(Math.round(1080 * 0.27));
    expect(br.x + br.size).toBeLessThan(1920);
    expect(br.y + br.size).toBeLessThan(1080);
    const tl = bubbleRect(1920, 1080, 'small', 'tl');
    expect(tl.x).toBe(tl.y);
    expect(tl.x).toBeGreaterThan(0);
  });
});

describe('misc', () => {
  it('gives screen recordings sensible bitrates', () => {
    const b1080 = recordingBitrate(1920, 1080, 30, 'screen');
    expect(b1080).toBeGreaterThan(4e6);
    expect(b1080).toBeLessThan(9e6);
    expect(recordingBitrate(1920, 1080, 60, 'screen')).toBeGreaterThan(b1080);
    expect(recordingBitrate(320, 240, 30, 'camera')).toBe(1_500_000);
  });

  it('names recordings by date and repairs settings', () => {
    expect(defaultName(new Date(2026, 10, 30, 9, 5, 7))).toBe('Screen recording 2026-11-30 at 09.05.07');
    expect(sanitizeSettings({ ...DEFAULT_SETTINGS, fps: 25 as 30, quality: '8k' as '720p' })).toMatchObject({ fps: 30, quality: '1080p' });
    expect(sanitizeSettings({ ...DEFAULT_SETTINGS, area: 'x' as 'full', areaRect: { x: 0.9, y: 0, w: 0.5, h: 1 }, areaAspect: '2:1' as 'free' })).toMatchObject({
      area: 'full',
      areaRect: null,
      areaAspect: 'free',
    });
  });
});
