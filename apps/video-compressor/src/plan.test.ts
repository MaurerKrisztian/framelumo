import { describe, expect, it } from 'vitest';
import type { MediaInfo } from '@framelumo/media';
import { outputName, planJob } from './plan';
import { DEFAULT_SETTINGS, type Settings } from './settings';

function clip(over: Partial<MediaInfo> = {}, video: Partial<NonNullable<MediaInfo['video']>> = {}): MediaInfo {
  return {
    name: 'Gameplay clip.mov',
    size: 180e6,
    container: 'QuickTime',
    mimeType: 'video/quicktime',
    duration: 60,
    startTime: 0,
    bitrate: 24e6,
    video: { codec: 'avc', width: 1920, height: 1080, rotation: 0, fps: 60, bitrate: 23.8e6, canDecode: true, hdr: false, ...video },
    audio: { codec: 'aac', sampleRate: 48000, channels: 2, bitrate: 192_000, canDecode: true },
    ...over,
  };
}

const settings = (over: Partial<Settings>): Settings => ({ ...DEFAULT_SETTINGS, ...over });

describe('size goal', () => {
  it('fits a 1-minute 1080p60 clip under Discord’s 20 MB', () => {
    const plan = planJob(clip(), settings({ goal: 'size', sizePreset: 'discord' }), null);
    expect(plan.error).toBeNull();
    expect(plan.format).toBe('mp4');
    expect(plan.filename).toBe('Gameplay clip-discord.mp4');
    expect(plan.maxBytes).toBe(20e6);
    expect(plan.estimate).toBeLessThanOrEqual(20e6);
    expect(plan.video && plan.video.bitrate).toBeGreaterThan(1e6);
    expect(plan.video && plan.video.frameRate).toBe(30);
    expect(plan.audio && plan.audio.bitrate).toBeLessThanOrEqual(128_000);
    expect(plan.notes).toEqual([]);
  });

  it('copies files that already fit, without re-encoding', () => {
    const plan = planJob(clip({ size: 12e6, name: 'small.mp4', container: 'MP4' }), settings({ goal: 'size' }), null);
    expect(plan.video).toMatchObject({ copy: true });
    expect(plan.estimate).toBe(12e6);
  });

  it('suggests trimming when the clip is too long for the limit', () => {
    const plan = planJob(clip({ duration: 1800 }), settings({ goal: 'size', sizePreset: '10mb' }), null);
    expect(plan.notes[0]).toMatchObject({ tone: 'warn', trim: true });
    const trimmed = planJob(clip({ duration: 1800 }), settings({ goal: 'size', sizePreset: '10mb' }), { start: 10, end: 40 });
    expect(trimmed.duration).toBe(30);
    expect(trimmed.notes).toEqual([]);
  });

  it('uses a custom limit', () => {
    const plan = planJob(clip(), settings({ goal: 'size', sizePreset: 'custom', customMB: 8 }), null);
    expect(plan.maxBytes).toBe(8e6);
    expect(plan.filename).toBe('Gameplay clip-8MB.mp4');
  });

  it('refuses video the browser cannot decode', () => {
    const plan = planJob(clip({}, { codec: 'hevc', canDecode: false }), settings({ goal: 'size' }), null);
    expect(plan.error).toMatch(/can't decode/);
  });
});

describe('shrink goal', () => {
  it('never asks for more bitrate than the source has', () => {
    const lowBitrate = clip({ size: 15e6, bitrate: 2e6 }, { bitrate: 1.8e6 });
    const plan = planJob(lowBitrate, settings({ goal: 'shrink', quality: 'high' }), null);
    expect(plan.video && plan.video.bitrate).toBeLessThan(1.8e6);
    expect(plan.notes.some((n) => /already well compressed/.test(n.text))).toBe(true);
  });

  it('applies a resolution cap', () => {
    const plan = planJob(clip(), settings({ goal: 'shrink', resolution: 720 }), null);
    expect(plan.video).toMatchObject({ width: 1280, height: 720 });
    expect(plan.summary).toContain('720p');
  });
});

describe('convert goal', () => {
  it('copies compatible streams (MOV → MP4 is instant)', () => {
    const plan = planJob(clip(), settings({ goal: 'convert', format: 'mp4' }), null);
    expect(plan.video).toEqual({ codecs: ['avc', 'hevc', 'av1', 'vp9'], copy: true });
    expect(plan.audio).toMatchObject({ copy: true });
    expect(plan.summary).toMatch(/without re-encoding/);
  });

  it('re-encodes codecs the container cannot hold', () => {
    const plan = planJob(clip({}, { codec: 'vp9' }), settings({ goal: 'convert', format: 'mp4' }), null);
    expect(plan.video).toMatchObject({ codecs: ['avc', 'hevc', 'av1', 'vp9'] });
    expect(plan.video && plan.video.copy).toBeFalsy();
  });
});

describe('gif and audio goals', () => {
  it('plans a GIF and warns about long clips', () => {
    const plan = planJob(clip(), settings({ goal: 'gif', gifWidth: 480, gifFps: 15 }), null);
    expect(plan.format).toBe('gif');
    expect(plan.gif).toEqual({ width: 480, fps: 15, loop: true });
    expect(plan.notes[0]?.trim).toBe(true);
  });

  it('extracts audio, copying when re-encoding would only add size', () => {
    const mp3 = clip({ name: 'song.mp3', video: null, audio: { codec: 'mp3', sampleRate: 44100, channels: 2, bitrate: 128_000, canDecode: true } });
    const plan = planJob(mp3, settings({ goal: 'audio', audioFormat: 'mp3', audioKbps: 192 }), null);
    expect(plan.audio).toMatchObject({ copy: true });
    const fromVideo = planJob(clip(), settings({ goal: 'audio', audioFormat: 'mp3', audioKbps: 192 }), null);
    expect(fromVideo.filename).toBe('Gameplay clip.mp3');
    expect(fromVideo.audio).toMatchObject({ codecs: ['mp3'], bitrate: 192_000 });
  });

  it('turns audio-only input into an audio file for video goals', () => {
    const wav = clip({ name: 'voice.wav', video: null, audio: { codec: 'pcm-s16', sampleRate: 48000, channels: 1, bitrate: 768_000, canDecode: true } });
    const plan = planJob(wav, settings({ goal: 'size', sizePreset: 'discord' }), null);
    expect(plan.format).toBe('m4a');
    expect(plan.estimate).toBeLessThanOrEqual(20e6);
  });
});

describe('outputName', () => {
  it('adds a suffix only when needed', () => {
    expect(outputName('a.mov', settings({ goal: 'convert' }), 'mp4')).toBe('a.mp4');
    expect(outputName('a.mp4', settings({ goal: 'convert' }), 'mp4')).toBe('a-converted.mp4');
    expect(outputName('a.mp4', settings({ goal: 'shrink' }), 'mp4')).toBe('a-compressed.mp4');
    expect(outputName('a.mp4', settings({ goal: 'size', sizePreset: 'nitro-basic' }), 'mp4')).toBe('a-nitro-basic.mp4');
  });
});
