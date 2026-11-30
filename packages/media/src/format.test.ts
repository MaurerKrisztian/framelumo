import { describe, expect, it } from 'vitest';
import { extensionOf, formatBitrate, formatBytes, formatDuration, formatFps, formatTimePrecise, parseTime, safeFilename, stripExtension } from './format';

describe('formatBytes', () => {
  it('uses decimal units with sensible precision', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(1500)).toBe('1.5 kB');
    expect(formatBytes(20_000_000)).toBe('20 MB');
    expect(formatBytes(9_840_000)).toBe('9.8 MB');
    expect(formatBytes(1_250_000_000)).toBe('1.3 GB');
    expect(formatBytes(-1)).toBe('–');
  });
});

describe('durations', () => {
  it('formats durations', () => {
    expect(formatDuration(0)).toBe('0:00');
    expect(formatDuration(75)).toBe('1:15');
    expect(formatDuration(3725)).toBe('1:02:05');
    expect(formatTimePrecise(75.25)).toBe('1:15.25');
    expect(formatTimePrecise(3600)).toBe('1:00:00.00');
  });

  it('parses user-typed times', () => {
    expect(parseTime('1:15')).toBe(75);
    expect(parseTime('1:15.5')).toBe(75.5);
    expect(parseTime('01:02:05,250')).toBeCloseTo(3725.25);
    expect(parseTime('42')).toBe(42);
    expect(parseTime('abc')).toBeNull();
    expect(parseTime('1:2:3:4')).toBeNull();
    expect(parseTime('')).toBeNull();
  });
});

describe('misc formatting', () => {
  it('formats bitrates and frame rates', () => {
    expect(formatBitrate(2_500_000)).toBe('2.5 Mbps');
    expect(formatBitrate(128_000)).toBe('128 kbps');
    expect(formatBitrate(12_000_000)).toBe('12 Mbps');
    expect(formatFps(30)).toBe('30');
    expect(formatFps(29.97)).toBe('29.97');
  });

  it('cleans file names', () => {
    expect(safeFilename('a/b:c*?.mp4')).toBe('a-b-c-.mp4');
    expect(safeFilename('  ')).toBe('file');
    expect(stripExtension('clip.final.mov')).toBe('clip.final');
    expect(stripExtension('.hidden')).toBe('.hidden');
    expect(extensionOf('Clip.MOV')).toBe('mov');
    expect(extensionOf('noext')).toBe('');
  });
});
