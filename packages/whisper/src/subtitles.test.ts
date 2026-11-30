import { describe, expect, it } from 'vitest';
import { captionAt, parseStamp, parseSubtitles, shiftCaptions, toSRT, toTranscript, toVTT } from './subtitles';

describe('parseSubtitles', () => {
  it('reads SRT, including multi-line cues and CRLF line endings', () => {
    const srt = '﻿1\r\n00:00:01,500 --> 00:00:03,250\r\nHello <i>there</i>\r\nsecond line\r\n\r\n2\r\n00:01:01,000 --> 00:01:02,001\r\nLater\r\n';
    expect(parseSubtitles(srt)).toEqual([
      { start: 1.5, end: 3.25, text: 'Hello there\nsecond line' },
      { start: 61, end: 62.001, text: 'Later' },
    ]);
  });

  it('reads WebVTT with cue settings, ids and notes', () => {
    const vtt = 'WEBVTT\n\nNOTE made by hand\n\nintro\n00:01.000 --> 00:02.500 align:start line:0\n<v Roger>Hi\n\n00:03.000 --> 00:04.000\n{\\an8}Top';
    expect(parseSubtitles(vtt)).toEqual([
      { start: 1, end: 2.5, text: 'Hi' },
      { start: 3, end: 4, text: 'Top' },
    ]);
  });

  it('round-trips what it writes', () => {
    const caps = [
      { start: 0.5, end: 2, text: 'One' },
      { start: 2.5, end: 4.75, text: 'Two\nlines' },
    ];
    expect(parseSubtitles(toSRT(caps))).toEqual(caps);
    expect(parseSubtitles(toVTT(caps))).toEqual(caps);
  });

  it('rejects files without cues', () => {
    expect(() => parseSubtitles('just some text')).toThrow();
  });
});

describe('helpers', () => {
  it('parses timestamps', () => {
    expect(parseStamp('01:02:03,456')).toBeCloseTo(3723.456);
    expect(parseStamp('02:03.5')).toBeCloseTo(123.5);
    expect(parseStamp('nope')).toBeNull();
  });

  it('writes transcripts with paragraphs', () => {
    const caps = [
      { start: 0, end: 1, text: 'Hello\nworld.' },
      { start: 1.2, end: 2, text: 'Same paragraph.' },
      { start: 70, end: 71, text: 'Later.' },
    ];
    expect(toTranscript(caps)).toBe('Hello world. Same paragraph.\n\nLater.\n');
    expect(toTranscript(caps, { timestamps: true })).toBe('[0:00] Hello world. Same paragraph.\n\n[1:10] Later.\n');
  });

  it('finds the caption on screen and shifts timing', () => {
    const caps = [
      { start: 1, end: 2, text: 'a' },
      { start: 3, end: 4, text: 'b' },
    ];
    expect(captionAt(caps, 0.5)).toBe(-1);
    expect(captionAt(caps, 1.5)).toBe(0);
    expect(captionAt(caps, 2.5)).toBe(-1);
    expect(captionAt(caps, 3)).toBe(1);
    expect(shiftCaptions(caps, -1.5)).toEqual([
      { start: 0, end: 0.5, text: 'a' },
      { start: 1.5, end: 2.5, text: 'b' },
    ]);
  });
});
