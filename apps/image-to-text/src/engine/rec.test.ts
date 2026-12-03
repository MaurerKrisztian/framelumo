import { describe, expect, it } from 'vitest';
import { ctcDecode, ctcLabels, parseCharacterDict, recBatches, recWidth, REC_MIN_WIDTH, reverseVisual, words, type DecodedChar } from './rec';

describe('parseCharacterDict', () => {
  it('reads plain, quoted and escaped characters', () => {
    const yml = [
      'Global:',
      '  model_name: test',
      'PostProcess:',
      '  name: CTCLabelDecode',
      '  character_dict:',
      '  - a',
      "  - ''''",
      '  - \'"\'',
      '  - "\\\\"',
      '  - "\\u00e9"',
      '  - 　',
      '  - ő',
      'Other:',
      '  - not a character',
    ].join('\n');
    expect(parseCharacterDict(yml)).toEqual(['a', "'", '"', '\\', 'é', '　', 'ő']);
  });

  it('fails without a character list', () => {
    expect(() => parseCharacterDict('Global:\n  x: 1\n')).toThrow();
  });
});

describe('ctcDecode', () => {
  const labels = ctcLabels(['a', 'b']); // blank, a, b, space
  const probs = (rows: number[][]) => Float32Array.from(rows.flat());

  it('merges repeats and drops blanks', () => {
    // a a _ a b space b
    const p = probs([
      [0, 0.9, 0.1, 0],
      [0, 0.8, 0.2, 0],
      [1, 0, 0, 0],
      [0, 0.7, 0.3, 0],
      [0, 0.1, 0.9, 0],
      [0, 0, 0, 1],
      [0, 0.2, 0.8, 0],
      [1, 0, 0, 0],
    ]);
    const d = ctcDecode(p, 0, 8, 4, labels);
    expect(d.text).toBe('aab b');
    expect(d.chars[0]).toMatchObject({ text: 'a', start: 0, end: 2 / 8 });
    expect(d.chars[0].prob).toBeCloseTo(0.9);
    expect(d.confidence).toBeCloseTo((0.9 + 0.7 + 0.9 + 1 + 0.8) / 5);
  });

  it('reads one line of a batch', () => {
    const p = probs([
      [1, 0, 0, 0],
      [1, 0, 0, 0],
      [0, 0, 1, 0],
      [1, 0, 0, 0],
    ]);
    expect(ctcDecode(p, 8, 2, 4, labels).text).toBe('b');
    expect(ctcDecode(p, 0, 2, 4, labels)).toEqual({ text: '', confidence: 0, chars: [] });
  });
});

describe('reverseVisual', () => {
  const chars = (s: string): DecodedChar[] => [...s].map((text, i) => ({ text, start: i / 10, end: (i + 1) / 10, prob: 1 }));
  it('reverses right-to-left text but keeps numbers and Latin runs', () => {
    expect(
      reverseVisual(chars('2026 بمع'))
        .map((c) => c.text)
        .join(''),
    ).toBe('عمب2026 ');
    expect(
      reverseVisual(chars('ab'))
        .map((c) => c.text)
        .join(''),
    ).toBe('ab');
  });
});

describe('words', () => {
  it('splits at spaces with spans along the line', () => {
    const c = (text: string, start: number, end: number): DecodedChar => ({ text, start, end, prob: 1 });
    const w = words([c('h', 0.1, 0.15), c('i', 0.2, 0.25), c(' ', 0.3, 0.32), c('y', 0.4, 0.45), c('o', 0.5, 0.55)], 0.5);
    expect(w.map((x) => x.text)).toEqual(['hi', 'yo']);
    expect(w[0].start).toBeGreaterThan(0);
    expect(w[0].end).toBeLessThan(w[1].start);
    // Spans are shares of the line itself (half of the padded input here).
    expect(w[1].end).toBeLessThanOrEqual(1);
    expect(w[1].end).toBeGreaterThan(0.9);
  });
});

describe('batches', () => {
  it('sizes inputs from the crop', () => {
    expect(recWidth(200, 48)).toBe(200);
    expect(recWidth(100, 24)).toBe(200);
    expect(recWidth(1e6, 10)).toBe(6400);
  });

  it('groups similar widths, each padded to its widest', () => {
    const b = recBatches([900, 100, 400, 120, 1000], 2);
    expect(b.map((x) => x.items)).toEqual([
      [1, 3],
      [2, 0],
      [4],
    ]);
    expect(b[0].width).toBe(REC_MIN_WIDTH);
    expect(b[1].width).toBe(900);
  });
});
