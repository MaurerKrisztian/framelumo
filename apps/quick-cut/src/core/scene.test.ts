import { describe, expect, it } from 'vitest';
import { createClip, createProject } from './defaults';
import { buildAudioSegments, buildScene, clipVisibleRange } from './scene';
import { insertClip } from './timeline';
import type { AssetMeta, Project } from './types';

function asset(id: string, duration: number): AssetMeta {
  return {
    id,
    name: id,
    kind: 'video',
    mimeType: 'video/mp4',
    size: 1,
    duration,
    hasVideo: true,
    hasAudio: true,
    width: 1920,
    height: 1080,
    fps: 30,
    videoCodec: 'avc',
    audioCodec: 'aac',
    sampleRate: 48000,
    channels: 2,
    canDecodeVideo: true,
    canDecodeAudio: true,
    startOffset: 0,
    addedAt: 0,
  };
}

function twoClips(): { p: Project; a: string; b: string } {
  const p = createProject();
  p.assets.x = asset('x', 20);
  const main = p.tracks[0].id;
  const a = insertClip(p, createClip('video', main, { assetId: 'x', start: 0, duration: 5, in: 2 }));
  const b = insertClip(p, createClip('video', main, { assetId: 'x', start: 5, duration: 5, in: 10 }));
  b.transitionIn = { type: 'crossfade', duration: 1 };
  return { p, a: a.id, b: b.id };
}

describe('buildScene', () => {
  it('shows a single clip outside of transitions', () => {
    const { p, a } = twoClips();
    const layers = buildScene(p, 1);
    expect(layers).toHaveLength(1);
    expect(layers[0].clip.id).toBe(a);
    expect(layers[0].sourceTime).toBeCloseTo(3);
  });

  it('blends both clips around a crossfade, using media beyond the cut (handles)', () => {
    const { p, a, b } = twoClips();
    const layers = buildScene(p, 5);
    expect(layers.map((l) => l.clip.id)).toEqual([a, b]);
    // Outgoing clip keeps playing past its out-point; incoming starts before its in-point.
    expect(layers[0].sourceTime).toBeCloseTo(7);
    expect(layers[1].sourceTime).toBeCloseTo(10);
    expect(layers[1].opacity).toBeCloseTo(0.5);
    expect(buildScene(p, 4.4)).toHaveLength(1);
    expect(buildScene(p, 5.6)).toHaveLength(1);
  });

  it('reports visible ranges including the transition overlap', () => {
    const { p, a, b } = twoClips();
    expect(clipVisibleRange(p, p.clips[a])).toEqual([0, 5.5]);
    expect(clipVisibleRange(p, p.clips[b])).toEqual([4.5, 10]);
  });

  it('applies fade-in animations', () => {
    const p = createProject();
    const t = insertClip(p, createClip('text', p.tracks[0].id, { start: 0, duration: 4, text: 'Hi', animIn: { type: 'fade', duration: 1 } }));
    const half = buildScene(p, 0.5).find((l) => l.clip.id === t.id)!;
    expect(half.opacity).toBeGreaterThan(0.2);
    expect(half.opacity).toBeLessThan(0.8);
    expect(buildScene(p, 2).find((l) => l.clip.id === t.id)!.opacity).toBe(1);
  });

  it('skips hidden tracks', () => {
    const { p } = twoClips();
    p.tracks[0].hidden = true;
    expect(buildScene(p, 1)).toHaveLength(0);
  });
});

describe('buildAudioSegments', () => {
  it('crossfades audio with an equal-power curve across transitions', () => {
    const { p, a, b } = twoClips();
    const segs = buildAudioSegments(p);
    const sa = segs.find((s) => s.clipId === a)!;
    const sb = segs.find((s) => s.clipId === b)!;
    expect(sa.end).toBeCloseTo(5.5);
    expect(sb.start).toBeCloseTo(4.5);
    expect(sa.gainAt(4)).toBeCloseTo(1);
    // Equal power: both at ~0.707 in the middle, sum of squares ~1.
    expect(sa.gainAt(5) ** 2 + sb.gainAt(5) ** 2).toBeCloseTo(1, 2);
  });

  it('respects fades, mute and volume', () => {
    const { p, a, b } = twoClips();
    p.clips[b].transitionIn = null;
    p.clips[a].fadeIn = 1;
    p.clips[a].volume = 0.5;
    p.clips[b].muted = true;
    const segs = buildAudioSegments(p);
    expect(segs).toHaveLength(1);
    expect(segs[0].gainAt(0.5)).toBeCloseTo(0.25);
    expect(segs[0].gainAt(3)).toBeCloseTo(0.5);
  });

  it('drops muted tracks', () => {
    const { p } = twoClips();
    p.tracks[0].muted = true;
    expect(buildAudioSegments(p)).toHaveLength(0);
  });
});
