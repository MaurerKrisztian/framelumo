import { describe, expect, it } from 'vitest';
import { createClip, createProject } from './defaults';
import { evalKeyframes, retimeKeyframes, upsertKeyframe } from './keyframes';
import {
  clipEnd,
  detachAudio,
  duplicateClips,
  insertClip,
  keepRange,
  moveClips,
  packMagnetic,
  projectDuration,
  removeClips,
  rippleDeleteRange,
  rippleTrimToTime,
  setClipSpeed,
  splitAtTime,
  splitClip,
  trackClips,
  trimClip,
} from './timeline';
import type { AssetMeta, Project } from './types';

function asset(id: string, duration: number, hasAudio = true): AssetMeta {
  return {
    id,
    name: id,
    kind: 'video',
    mimeType: 'video/mp4',
    size: 1,
    duration,
    hasVideo: true,
    hasAudio,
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

function setup(): { p: Project; main: string; overlay: string; audio: string } {
  const p = createProject();
  p.assets.a = asset('a', 10);
  p.assets.b = asset('b', 20);
  const main = p.tracks[0].id;
  const audio = p.tracks[1].id;
  // add an overlay track above main
  p.tracks.unshift({ ...p.tracks[0], id: 'overlay', name: 'Overlay', magnetic: false });
  return { p, main, overlay: 'overlay', audio };
}

function video(p: Project, trackId: string, assetId: string, start: number, duration: number, inPoint = 0) {
  return insertClip(p, createClip('video', trackId, { assetId, start, duration, in: inPoint }));
}

describe('magnetic main track', () => {
  it('packs clips back to back from zero', () => {
    const { p, main } = setup();
    video(p, main, 'a', 5, 10);
    video(p, main, 'b', 100, 20);
    const clips = trackClips(p, main);
    expect(clips.map((c) => [c.start, c.duration])).toEqual([
      [0, 10],
      [10, 20],
    ]);
  });

  it('inserts between clips based on midpoints', () => {
    const { p, main } = setup();
    const a = video(p, main, 'a', 0, 10);
    const b = video(p, main, 'b', 10, 20);
    const c = video(p, main, 'a', 4, 2); // before a's midpoint (5) -> goes first
    expect(trackClips(p, main).map((x) => x.id)).toEqual([c.id, a.id, b.id]);
    const d = video(p, main, 'a', 21, 2); // after a's midpoint(7) and before b's midpoint(22)
    expect(trackClips(p, main).map((x) => x.id)).toEqual([c.id, a.id, d.id, b.id]);
  });

  it('closes gaps when deleting', () => {
    const { p, main } = setup();
    const a = video(p, main, 'a', 0, 10);
    const b = video(p, main, 'b', 10, 20);
    removeClips(p, [a.id]);
    expect(p.clips[b.id].start).toBe(0);
  });

  it('reorders by dragging', () => {
    const { p, main } = setup();
    const a = video(p, main, 'a', 0, 10);
    const b = video(p, main, 'b', 10, 5);
    // drag a to the end
    moveClips(p, [a.id], 12);
    expect(trackClips(p, main).map((x) => x.id)).toEqual([b.id, a.id]);
    expect(p.clips[b.id].start).toBe(0);
    expect(p.clips[a.id].start).toBe(5);
  });
});

describe('split', () => {
  it('splits a clip into two continuous halves', () => {
    const { p, main } = setup();
    const a = video(p, main, 'a', 0, 10, 0);
    const rightId = splitClip(p, a.id, 4)!;
    expect(p.clips[a.id].duration).toBeCloseTo(4);
    const r = p.clips[rightId];
    expect(r.start).toBeCloseTo(4);
    expect(r.duration).toBeCloseTo(6);
    expect(r.in).toBeCloseTo(4);
  });

  it('respects speed when computing the in-point', () => {
    const { p, overlay } = setup();
    const a = video(p, overlay, 'b', 0, 10, 0);
    setClipSpeed(p, a.id, 2);
    expect(p.clips[a.id].duration).toBeCloseTo(5);
    const rightId = splitClip(p, a.id, 2)!;
    expect(p.clips[rightId].in).toBeCloseTo(4);
  });

  it('splits every clip under the playhead and skips locked tracks', () => {
    const { p, main, overlay } = setup();
    video(p, main, 'a', 0, 10);
    video(p, overlay, 'b', 0, 10);
    p.tracks.find((t) => t.id === overlay)!.locked = true;
    const created = splitAtTime(p, 5);
    expect(created).toHaveLength(1);
    expect(Object.keys(p.clips)).toHaveLength(3);
  });

  it('keeps keyframes attached to the content', () => {
    const { p, overlay } = setup();
    const a = video(p, overlay, 'a', 0, 10);
    a.keyframes.opacity = upsertKeyframe(upsertKeyframe(undefined, 0, 0, 'linear'), 10, 1, 'linear');
    const rightId = splitClip(p, a.id, 5)!;
    const right = p.clips[rightId];
    expect(evalKeyframes(right.keyframes.opacity, 0, 1)).toBeCloseTo(0.5);
    expect(evalKeyframes(right.keyframes.opacity, 5, 1)).toBeCloseTo(1);
    expect(evalKeyframes(p.clips[a.id].keyframes.opacity, 5, 1)).toBeCloseTo(0.5);
  });
});

describe('trim', () => {
  it('cannot extend past the source media', () => {
    const { p, overlay } = setup();
    const a = video(p, overlay, 'a', 2, 5, 2);
    trimClip(p, a.id, 'end', 100);
    expect(clipEnd(p.clips[a.id])).toBeCloseTo(10); // in=2 -> 8s of media left from t=2
    trimClip(p, a.id, 'start', -50);
    expect(p.clips[a.id].start).toBeCloseTo(0);
    expect(p.clips[a.id].in).toBeCloseTo(0);
  });

  it('does not overlap neighbours on free tracks', () => {
    const { p, overlay } = setup();
    const a = video(p, overlay, 'b', 0, 5);
    video(p, overlay, 'b', 8, 5, 8);
    trimClip(p, a.id, 'end', 12);
    expect(clipEnd(p.clips[a.id])).toBeCloseTo(8);
  });

  it('ripples on magnetic tracks', () => {
    const { p, main } = setup();
    const a = video(p, main, 'a', 0, 10);
    const b = video(p, main, 'b', 10, 10);
    trimClip(p, a.id, 'end', 6);
    expect(p.clips[b.id].start).toBeCloseTo(6);
    trimClip(p, a.id, 'start', 2);
    expect(p.clips[a.id].start).toBe(0);
    expect(p.clips[a.id].in).toBeCloseTo(2);
    expect(p.clips[a.id].duration).toBeCloseTo(4);
    expect(p.clips[b.id].start).toBeCloseTo(4);
  });

  it('ripple trims to the playhead (Q / W)', () => {
    const { p, overlay } = setup();
    const a = video(p, overlay, 'b', 0, 10);
    const b = video(p, overlay, 'b', 10, 5, 10);
    rippleTrimToTime(p, 3, 'start', [a.id]);
    expect(p.clips[a.id].start).toBe(0);
    expect(p.clips[a.id].in).toBeCloseTo(3);
    expect(p.clips[b.id].start).toBeCloseTo(7);
    rippleTrimToTime(p, 5, 'end', [a.id]);
    expect(p.clips[a.id].duration).toBeCloseTo(5);
    expect(p.clips[b.id].start).toBeCloseTo(5);
  });
});

describe('overlaps and moves', () => {
  it('moves a dropped clip to a new track instead of overwriting', () => {
    const { p, overlay } = setup();
    video(p, overlay, 'b', 0, 10);
    const tracksBefore = p.tracks.length;
    const b = video(p, overlay, 'b', 5, 10);
    expect(b.trackId).not.toBe(overlay);
    expect(p.tracks.length).toBe(tracksBefore + 1);
    expect(p.tracks.find((t) => t.id === b.trackId)!.kind).toBe('video');
  });

  it('never moves a clip before zero', () => {
    const { p, overlay } = setup();
    const a = video(p, overlay, 'b', 2, 4);
    moveClips(p, [a.id], -10);
    expect(p.clips[a.id].start).toBe(0);
  });
});

describe('range operations', () => {
  it('ripple deletes a range across tracks', () => {
    const { p, main, overlay } = setup();
    video(p, main, 'b', 0, 20);
    video(p, overlay, 'b', 0, 20);
    p.markers.push({ id: 'm', time: 15, label: '', color: '#fff' });
    rippleDeleteRange(p, { start: 5, end: 10 });
    expect(projectDuration(p)).toBeCloseTo(15);
    const mainClips = trackClips(p, main);
    expect(mainClips).toHaveLength(2);
    expect(mainClips[1].start).toBeCloseTo(5);
    expect(mainClips[1].in).toBeCloseTo(10);
    expect(p.markers[0].time).toBeCloseTo(10);
  });

  it('keeps only a range', () => {
    const { p, main } = setup();
    video(p, main, 'b', 0, 20);
    keepRange(p, { start: 4, end: 9 });
    const clips = trackClips(p, main);
    expect(clips).toHaveLength(1);
    expect(clips[0].start).toBe(0);
    expect(clips[0].duration).toBeCloseTo(5);
    expect(clips[0].in).toBeCloseTo(4);
  });
});

describe('other edits', () => {
  it('detaches audio to an audio track and mutes the original', () => {
    const { p, main, audio } = setup();
    const a = video(p, main, 'a', 0, 10);
    const id = detachAudio(p, a.id)!;
    expect(p.clips[id].type).toBe('audio');
    expect(p.clips[id].trackId).toBe(audio);
    expect(p.clips[a.id].muted).toBe(true);
  });

  it('duplicates after the original', () => {
    const { p, overlay } = setup();
    const a = video(p, overlay, 'b', 1, 4);
    const [copy] = duplicateClips(p, [a.id]);
    expect(p.clips[copy].start).toBeCloseTo(5);
    expect(p.clips[copy].trackId).toBe(overlay);
  });

  it('speed changes push followers on free tracks', () => {
    const { p, overlay } = setup();
    const a = video(p, overlay, 'b', 0, 4);
    const b = video(p, overlay, 'b', 4, 4, 4);
    setClipSpeed(p, a.id, 0.5);
    expect(p.clips[a.id].duration).toBeCloseTo(8);
    expect(p.clips[b.id].start).toBeCloseTo(8);
  });

  it('packMagnetic is idempotent', () => {
    const { p, main } = setup();
    video(p, main, 'a', 0, 3);
    video(p, main, 'a', 3, 3);
    const before = JSON.stringify(p.clips);
    packMagnetic(p, main);
    expect(JSON.stringify(p.clips)).toBe(before);
  });
});

describe('keyframes', () => {
  it('interpolates and clamps', () => {
    const kfs = upsertKeyframe(upsertKeyframe(undefined, 1, 10, 'linear'), 3, 30, 'linear');
    expect(evalKeyframes(kfs, 0, 0)).toBe(10);
    expect(evalKeyframes(kfs, 2, 0)).toBeCloseTo(20);
    expect(evalKeyframes(kfs, 5, 0)).toBe(30);
  });

  it('retimes with boundary values', () => {
    const kfs = upsertKeyframe(upsertKeyframe(undefined, 0, 0, 'linear'), 10, 10, 'linear');
    const r = retimeKeyframes(kfs, 2, 4)!;
    expect(evalKeyframes(r, 0, 0)).toBeCloseTo(2);
    expect(evalKeyframes(r, 4, 0)).toBeCloseTo(6);
  });
});

describe('defaults', () => {
  it('ignores undefined overrides', async () => {
    const { createClip } = await import('./defaults');
    const c = createClip('text', 't', { textStyle: undefined, name: 'x' });
    expect(c.textStyle).not.toBeNull();
    expect(c.textStyle?.fontSize).toBeGreaterThan(0);
    expect(c.name).toBe('x');
  });
});
