import { describe, expect, it } from 'vitest';
import { cleanText, DEFAULT_CAPTION_OPTIONS, groupWords, segmentsToWords, splitWindows, wrapLines, type Word } from './captions';
import { toSRT, toVTT } from './subtitles';

const words = (spec: [string, number, number][]): Word[] => spec.map(([text, start, end]) => ({ text, start, end }));

describe('cleanText', () => {
  it('drops non-speech annotations', () => {
    expect(cleanText(' [BLANK_AUDIO] ')).toBe('');
    expect(cleanText('(upbeat music)')).toBe('');
    expect(cleanText('♪')).toBe('');
    expect(cleanText('  Hello   world ')).toBe('Hello world');
  });
});

describe('groupWords', () => {
  it('breaks at sentence ends and long pauses', () => {
    const caps = groupWords(
      words([
        [' Hello', 0, 0.4],
        [' there.', 0.4, 0.8],
        [' This', 0.9, 1.1],
        [' is', 1.1, 1.2],
        [' a', 1.2, 1.3],
        [' test', 1.3, 1.6],
        [' again', 3.0, 3.4],
      ]),
    );
    expect(caps.map((c) => c.text)).toEqual(['Hello there.', 'This is a test', 'again']);
    expect(caps[0].start).toBe(0);
    // Captions never overlap.
    for (let i = 1; i < caps.length; i++) expect(caps[i].start).toBeGreaterThanOrEqual(caps[i - 1].end);
  });

  it('respects the word limit and minimum duration', () => {
    const many = Array.from({ length: 10 }, (_, i) => [`w${i}`, i * 0.2, i * 0.2 + 0.15] as [string, number, number]);
    const caps = groupWords(words(many), { ...DEFAULT_CAPTION_OPTIONS, maxWords: 4 });
    expect(caps.map((c) => c.text.split(' ').length)).toEqual([4, 4, 2]);
    expect(caps[2].end - caps[2].start).toBeGreaterThanOrEqual(DEFAULT_CAPTION_OPTIONS.minDuration - 1e-9);
  });

  it('does not leave a single word on its own', () => {
    const caps = groupWords(
      words([
        [' Thanks', 0, 0.3],
        [' for', 0.3, 0.4],
        [' watching,', 0.4, 0.8],
        [' and', 0.8, 0.9],
        [' see', 0.9, 1.1],
        [' you', 1.1, 1.2],
        [' next', 1.2, 1.5],
        [' time.', 2.2, 2.6], // 0.7 s pause before the last word
      ]),
    );
    expect(caps.map((c) => c.text)).toEqual(['Thanks for watching, and see you next time.']);
  });

  it('drops repeated phrases from decoder loops', () => {
    const caps = groupWords(
      words([
        [' See', 0, 0.2],
        [' you', 0.2, 0.4],
        [' in', 0.4, 0.5],
        [' the', 0.5, 0.6],
        [' next', 0.6, 0.9],
        [' video!', 0.9, 1.4],
        [' See', 2.0, 2.2],
        [' you', 2.2, 2.4],
        [' in', 2.4, 2.5],
        [' the', 2.5, 2.6],
        [' next', 2.6, 2.9],
      ]),
    );
    expect(caps.map((c) => c.text)).toEqual(['See you in the next video!']);
  });

  it('lets the last word of a sentence stay with its caption', () => {
    const spec: [string, number, number][] = ['Today', 'we', 'are', 'testing', 'automatic', 'captions', 'on', 'a', 'short', 'video.', 'The', 'speech'].map((w, i) => [` ${w}`, i * 0.3, i * 0.3 + 0.25]);
    const caps = groupWords(words(spec), { ...DEFAULT_CAPTION_OPTIONS, maxWords: 9 });
    expect(caps[0].text).toBe('Today we are testing automatic captions on a short video.');
    expect(caps[1].text).toBe('The speech');
  });

  it('skips hallucinated annotations', () => {
    expect(groupWords(words([[' [Music]', 0, 2]]))).toEqual([]);
  });
});

describe('segmentsToWords', () => {
  it('spreads time over the words of a segment', () => {
    const w = segmentsToWords([{ text: ' Hi there', start: 1, end: 2 }]);
    expect(w.map((x) => x.text)).toEqual(['Hi', 'there']);
    expect(w[0].start).toBe(1);
    expect(w[1].end).toBeCloseTo(2);
  });
});

describe('formatting', () => {
  it('wraps into two balanced lines', () => {
    expect(wrapLines('short', 40)).toBe('short');
    const wrapped = wrapLines('the quick brown fox jumps over the lazy dog', 25);
    expect(wrapped.split('\n')).toHaveLength(2);
    for (const line of wrapped.split('\n')) expect(line.length).toBeLessThanOrEqual(25);
  });

  it('writes SRT and VTT', () => {
    const caps = [{ start: 1.5, end: 3.25, text: 'Hello' }, { start: 3661, end: 3662.001, text: 'Later' }];
    expect(toSRT(caps)).toBe('1\n00:00:01,500 --> 00:00:03,250\nHello\n\n2\n01:01:01,000 --> 01:01:02,001\nLater\n');
    expect(toVTT(caps).startsWith('WEBVTT\n\n00:00:01.500 --> 00:00:03.250\nHello\n')).toBe(true);
  });
});

describe('splitWindows', () => {
  it('cuts long audio at quiet moments', () => {
    const sr = 1000;
    const a = new Float32Array(60 * sr).map((_, i) => (Math.floor(i / sr) === 25 ? 0 : Math.sin(i))); // silence at 25-26s
    const w = splitWindows(a, sr, 28, 8);
    expect(w[0].start).toBe(0);
    expect(w[0].end / sr).toBeGreaterThan(25);
    expect(w[0].end / sr).toBeLessThan(26);
    expect(w[w.length - 1].end).toBe(a.length);
    for (const x of w) expect((x.end - x.start) / sr).toBeLessThanOrEqual(28.001);
  });
});
