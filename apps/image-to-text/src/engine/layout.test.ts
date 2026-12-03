import { describe, expect, it } from 'vitest';
import { rotatePoint, type Point, type Quad } from './geometry';
import { layout, layoutText, pageText, readingDirection, type LayoutLine } from './layout';

/** A line of text `text` at (x, y), `w` wide and 20 high, about 9 pixels per character unless given. */
const line = (text: string, x: number, y: number, w = text.length * 9, h = 20): LayoutLine => ({
  text,
  quad: [
    [x, y],
    [x + w, y],
    [x + w, y + h],
    [x, y + h],
  ],
});

const text = (lines: LayoutLine[], keepLines = true, rtl = false) => layoutText({ lines, paragraphs: layout(lines, { rtl }).paragraphs }, keepLines);

describe('layout', () => {
  it('reads two columns one after the other', () => {
    const lines = [
      line('Title of the page', 10, 10),
      // Columns of running text, each line filling the column.
      line('the right column starts here and', 420, 60, 360),
      line('the left column starts here and it', 10, 60, 360),
      line('goes on in the right column too.', 420, 86, 290),
      line('goes on for another line of text.', 10, 86, 300),
    ];
    expect(text(lines)).toBe('Title of the page\n\nthe left column starts here and it\ngoes on for another line of text.\n\nthe right column starts here and\ngoes on in the right column too.');
    expect(text(lines, false)).toBe('Title of the page\n\nthe left column starts here and it goes on for another line of text.\n\nthe right column starts here and goes on in the right column too.');
  });

  it('keeps table rows together, cells apart', () => {
    const lines = [line('Item', 10, 10), line('Price', 400, 10), line('Coffee', 10, 36), line('24.90', 400, 36), line('Milk', 10, 62), line('1.20', 400, 62)];
    expect(text(lines, false)).toBe('Item\tPrice\nCoffee\t24.90\nMilk\t1.20');
  });

  it('joins pieces of one line with a space', () => {
    expect(text([line('Hello', 10, 10), line('world', 70, 11)])).toBe('Hello world');
  });

  it('keeps meant line breaks: lists, a paragraph’s last line', () => {
    const lines = [
      line('A paragraph of running text that fills the column', 10, 10, 450),
      line('and ends here.', 10, 36),
      line('Next paragraph without extra space between the', 10, 62, 450),
      line('lines, joined when lines are joined.', 10, 88),
    ];
    expect(text(lines, false)).toBe('A paragraph of running text that fills the column and ends here.\nNext paragraph without extra space between the lines, joined when lines are joined.');
  });

  it('mends words broken at a line end', () => {
    const lines = [line('This sentence has a word bro-', 10, 10, 450), line('ken across two lines.', 10, 36)];
    expect(text(lines, false)).toBe('This sentence has a word broken across two lines.');
  });

  it('joins Chinese and Japanese lines without a space', () => {
    const lines = [line('中文识别测试今天天气很好我们去公园散步', 10, 10, 400), line('日本語のテキスト', 10, 36, 160)];
    expect(text(lines, false)).toBe('中文识别测试今天天气很好我们去公园散步日本語のテキスト');
  });

  it('reads a slanted page in order', () => {
    const turned = (l: LayoutLine): LayoutLine => ({ ...l, quad: l.quad.map((p) => rotatePoint(p, 0.2)) as Quad });
    const lines = [line('first line', 10, 10), line('second line', 10, 40), line('third line', 10, 70)].map(turned);
    expect(text(lines.reverse())).toBe('first line\nsecond line\nthird line');
  });

  it('reads an upside-down page in order', () => {
    // Each box's first edge runs along its text, so upside-down lines run right to left.
    const flip = (p: Point): Point => [1000 - p[0], 1000 - p[1]];
    const lines = [line('first line', 10, 10), line('second line', 10, 40)].map((l) => ({ ...l, quad: l.quad.map(flip) as Quad }));
    expect(readingDirection(lines.map((l) => l.quad))).toBeCloseTo(Math.PI);
    expect(text(lines)).toBe('first line\nsecond line');
  });

  it('reads right-to-left rows and columns from the right', () => {
    const lines = [line('right', 400, 10), line('left', 10, 10)];
    expect(text(lines, true, true)).toBe('right\tleft');
  });

  it('gives the reading order of the lines', () => {
    const l = layout([line('b', 10, 40), line('a', 10, 10), line('   ', 10, 70)]);
    expect(l.order).toEqual([1, 0]);
    expect(l.paragraphs.flatMap((p) => p.rows.map((r) => r.text))).toEqual(['a', 'b']);
  });

  it('says where each line is in the text', () => {
    const lines = [line('Hello', 10, 10), line('world', 70, 11), line('Next line here', 10, 60)];
    const t = pageText({ lines, paragraphs: layout(lines).paragraphs }, true);
    expect(t.text).toBe('Hello world\nNext line here');
    expect(t.spans.map((s) => s && t.text.slice(...s))).toEqual(['Hello', 'world', 'Next line here']);
  });
});
