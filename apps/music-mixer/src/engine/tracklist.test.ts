import { describe, expect, it } from 'vitest';
import { buildPlan } from './plan';
import { fakeAnalysis, project, track } from './testing';
import { clock, cueSheet, cueTime, tracklist, tracklistText } from './tracklist';

describe('tracklist', () => {
  const tracks = [track('a', { title: 'First', artist: 'Ann' }), track('b', { title: 'Second "Edit"', artist: '' }), track('c', { title: 'Third', artist: 'Cy' })];
  const plan = buildPlan(project(tracks), () => fakeAnalysis({ bpm: 124, duration: 1500, end: 1499 }), 44100);
  const entries = tracklist(plan, tracks, () => 21);

  it('starts each song in the middle of its transition', () => {
    expect(entries.map((e) => e.id)).toEqual(['a', 'b', 'c']);
    expect(entries[0].at).toBe(0);
    const tr = plan.transitions[0];
    expect(entries[1].at).toBeCloseTo((tr.start + tr.end) / 2, 9);
    expect(entries[2].at).toBeGreaterThan(entries[1].at);
  });

  it('writes text and CUE sheets', () => {
    expect(clock(3725)).toBe('1:02:05');
    expect(clock(65)).toBe('1:05');
    expect(clock(65, true)).toBe('0:01:05');
    expect(cueTime(61.4)).toBe('01:01:30');
    expect(cueTime(7200)).toBe('120:00:00');
    const text = tracklistText(entries, 'Friday mix', plan.duration, true);
    expect(text.split('\n')[2]).toBe('0:00:00 Ann – First (124 BPM, 8A)');
    expect(text).toContain('Second "Edit"');
    const cue = cueSheet(entries, 'Friday mix', 'Friday mix.mp3');
    expect(cue).toContain('FILE "Friday mix.mp3" MP3');
    expect(cue).toContain(`TITLE "Second 'Edit'"`);
    expect(cue).toContain('INDEX 01 00:00:00');
    expect(cue.match(/TRACK \d\d AUDIO/g)).toHaveLength(3);
  });
});
