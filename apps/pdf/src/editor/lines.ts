/** Lines of existing text on a page (pdf.js text runs joined), for editing text in place. */
import type { FontFamily } from '../engine/fonts';
import type { TextItem } from '../lib/pdfjs';

export interface TextLine {
  text: string;
  /** Box in view space. */
  x: number;
  y: number;
  width: number;
  height: number;
  size: number;
  baseline: number;
  family: FontFamily;
  bold: boolean;
  italic: boolean;
}

export function familyOf(it: Pick<TextItem, 'family' | 'fontName'>): FontFamily {
  const s = `${it.family} ${it.fontName}`.toLowerCase();
  if (/mono|courier|consol|menlo/.test(s)) return 'mono';
  if (/sans/.test(s)) return 'sans';
  if (/serif|times|garamond|georgia|cambria|minion|roman|palatino|book/.test(s)) return 'serif';
  return 'sans';
}

/** Joins runs on the same baseline that sit next to each other (pdf.js often splits words and styles). */
export function textLines(items: TextItem[]): TextLine[] {
  const runs = items.filter((it) => it.horizontal && it.str.length > 0 && it.width > 0).sort((a, b) => a.baseline - b.baseline || a.x - b.x);
  const lines: TextLine[] = [];
  for (const it of runs) {
    const family = familyOf(it);
    const last = lines.length ? lines[lines.length - 1] : null;
    const gap = last ? it.x - (last.x + last.width) : Infinity;
    const join =
      last &&
      Math.abs(last.baseline - it.baseline) < 0.35 * Math.max(last.size, it.fontSize) &&
      Math.abs(last.size - it.fontSize) < 0.25 * last.size &&
      gap > -0.5 * last.size &&
      gap < 1.2 * last.size &&
      last.bold === it.bold &&
      last.italic === it.italic &&
      last.family === family;
    if (join && last) {
      const space = gap > 0.18 * last.size && !last.text.endsWith(' ') && !it.str.startsWith(' ') ? ' ' : '';
      last.text += space + it.str;
      const right = Math.max(last.x + last.width, it.x + it.width);
      const top = Math.min(last.y, it.y);
      const bottom = Math.max(last.y + last.height, it.y + it.height);
      last.width = right - last.x;
      last.y = top;
      last.height = bottom - top;
    } else if (it.str.trim()) {
      lines.push({ text: it.str, x: it.x, y: it.y, width: it.width, height: it.height, size: it.fontSize, baseline: it.baseline, family, bold: it.bold, italic: it.italic });
    }
  }
  return lines.map((l) => ({ ...l, text: l.text.replace(/\s+$/, '') })).filter((l) => l.text.trim());
}

/** The ink and paper colours of a line, read from the drawn page (black on white when unsure). */
export function sampleColors(canvas: HTMLCanvasElement | undefined, page: { width: number; height: number }, l: TextLine): { ink: [number, number, number]; paper: [number, number, number] } {
  const fallback = { ink: [0, 0, 0] as [number, number, number], paper: [1, 1, 1] as [number, number, number] };
  if (!canvas || !canvas.width) return fallback;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return fallback;
  const s = canvas.width / page.width;
  const x0 = Math.max(0, Math.floor(l.x * s));
  const y0 = Math.max(0, Math.floor(l.y * s));
  const w = Math.max(1, Math.min(canvas.width - x0, Math.ceil(l.width * s)));
  const h = Math.max(1, Math.min(canvas.height - y0, Math.ceil(l.height * s)));
  try {
    const px = ctx.getImageData(x0, y0, w, h).data;
    let best = 765;
    let ink: [number, number, number] = [0, 0, 0];
    for (let i = 0; i < px.length; i += 4) {
      const sum = px[i] + px[i + 1] + px[i + 2];
      if (sum < best) {
        best = sum;
        ink = [px[i] / 255, px[i + 1] / 255, px[i + 2] / 255];
      }
    }
    // The paper: the most common light colour just outside the box.
    const around: [number, number][] = [
      [x0 - 3, y0 + h / 2],
      [x0 + w + 3, y0 + h / 2],
      [x0 + w / 2, y0 - 3],
      [x0 + w / 2, y0 + h + 3],
    ];
    const samples = around
      .filter(([x, y]) => x >= 0 && y >= 0 && x < canvas.width && y < canvas.height)
      .map(([x, y]) => ctx.getImageData(Math.round(x), Math.round(y), 1, 1).data)
      .map((d) => [d[0], d[1], d[2]] as [number, number, number])
      .sort((a, b) => b[0] + b[1] + b[2] - (a[0] + a[1] + a[2]));
    const paper = samples.length ? (samples[Math.floor(samples.length / 2)].map((v) => v / 255) as [number, number, number]) : fallback.paper;
    // Nearly black ink is black (anti-aliasing makes it a little lighter).
    if (best < 120) ink = [0, 0, 0];
    return { ink: best > 600 ? fallback.ink : ink, paper };
  } catch {
    return fallback;
  }
}
