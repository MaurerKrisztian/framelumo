import { beforeEach, describe, expect, it } from 'vitest';
import { closeFile, getState, importSubtitleFile, insertCue, mergeWithNext, redo, replaceAll, shiftAll, splitCue, undo, updateCue } from './store';
import { subtitleText } from './export';

const SRT = `1
00:00:01,000 --> 00:00:03,000
Hello there

2
00:00:03,500 --> 00:00:05,000
general Kenobi

3
00:00:06,000 --> 00:00:08,000
hello again
`;

const texts = () => getState().cues.map((c) => c.text);

beforeEach(async () => {
  closeFile();
  await importSubtitleFile(new File([SRT], 'subs.srt'));
});

describe('editing subtitles', () => {
  it('imports SRT and writes it back', () => {
    expect(texts()).toEqual(['Hello there', 'general Kenobi', 'hello again']);
    expect(subtitleText(getState().cues, 'srt')).toBe(SRT.replace(/\n$/, '').concat('\n'));
  });

  it('merges typing in one caption into a single undo step', () => {
    const id = getState().cues[0].id;
    updateCue(id, { text: 'Hello t' });
    updateCue(id, { text: 'Hello th' });
    updateCue(id, { text: 'Hello there!' });
    expect(texts()[0]).toBe('Hello there!');
    undo();
    expect(texts()[0]).toBe('Hello there');
    redo();
    expect(texts()[0]).toBe('Hello there!');
  });

  it('merges, splits and inserts captions', () => {
    const [a] = getState().cues;
    mergeWithNext(a.id);
    expect(texts()).toEqual(['Hello there general Kenobi', 'hello again']);
    expect(getState().cues[0]).toMatchObject({ start: 1, end: 5 });
    splitCue(getState().cues[0].id, 'Hello there'.length);
    expect(texts()).toEqual(['Hello there', 'general Kenobi', 'hello again']);
    const id = insertCue(getState().cues[2].id);
    const added = getState().cues.find((c) => c.id === id)!;
    expect(added.start).toBeGreaterThan(8);
    undo();
    undo();
    undo();
    expect(texts()).toEqual(['Hello there', 'general Kenobi', 'hello again']);
  });

  it('keeps captions sorted when times change', () => {
    const last = getState().cues[2];
    updateCue(last.id, { start: 0.2, end: 0.8 });
    expect(texts()[0]).toBe('hello again');
  });

  it('replaces text and shifts timing', () => {
    expect(replaceAll('hello', 'Hi', false)).toBe(2);
    expect(texts()).toEqual(['Hi there', 'general Kenobi', 'Hi again']);
    shiftAll(-1.5);
    expect(getState().cues.map((c) => c.start)).toEqual([0, 2, 4.5]);
  });
});
