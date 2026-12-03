/**
 * The editor's changes, written into the PDF. Everything is in view space (points from the top-left
 * of the page as shown), so it lands where it was placed on screen, upright, whatever the page's
 * rotation and crop box.
 */
import { BlendMode, LineCapStyle, rgb, type PDFDocument, type PDFImage } from '@cantoo/pdf-lib';
import { baselineOffset, drawableText, FontBox, type FontLoader, type FontSpec } from './fonts';
import { drawUpright } from './space';
import { arrowHead, arrowShaftEnd, inkPath } from './geometry';

export { arrowHead, arrowShaftEnd, inkPath };
import type { RGB } from './stamp';

interface Base {
  page: number;
  /** 0–1. */
  opacity?: number;
}

export interface TextObj extends Base {
  type: 'text';
  x: number;
  y: number;
  /** Box width (for centred and right-aligned lines). */
  width: number;
  text: string;
  size: number;
  font: FontSpec;
  color: RGB;
  align: 'left' | 'center' | 'right';
  /** Line height in ems. */
  lineHeight: number;
  /** Painted first (white unless `color` says otherwise): hides the text this replaces ("Edit text"). */
  cover?: { x: number; y: number; width: number; height: number; color?: RGB };
}

export interface ImageObj extends Base {
  type: 'image';
  x: number;
  y: number;
  width: number;
  height: number;
  /** Index into the images passed with the objects. */
  image: number;
}

export interface ShapeObj extends Base {
  type: 'rect' | 'ellipse';
  x: number;
  y: number;
  width: number;
  height: number;
  fill: RGB | null;
  stroke: RGB | null;
  strokeWidth: number;
  /** Multiply: a highlighter that keeps the text under it readable. */
  blend?: 'multiply';
}

export interface LineObj extends Base {
  type: 'line' | 'arrow';
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  stroke: RGB;
  strokeWidth: number;
}

export interface InkObj extends Base {
  type: 'ink';
  /** Strokes, each as x, y, x, y… */
  paths: number[][];
  stroke: RGB;
  strokeWidth: number;
  blend?: 'multiply';
}

export type EditObj = TextObj | ImageObj | ShapeObj | LineObj | InkObj;

export interface EditImage {
  bytes: Uint8Array;
  type: 'image/png' | 'image/jpeg';
}

export async function applyEdits(doc: PDFDocument, objects: EditObj[], images: EditImage[], loadFont?: FontLoader, onProgress?: (p: number) => void): Promise<void> {
  const fonts = new FontBox(doc, loadFont);
  const embedded = new Map<number, Promise<PDFImage>>();
  const image = (i: number) => {
    let p = embedded.get(i);
    if (!p) {
      const im = images[i];
      p = im.type === 'image/png' ? doc.embedPng(im.bytes) : doc.embedJpg(im.bytes);
      embedded.set(i, p);
    }
    return p;
  };
  const pages = doc.getPages();
  // Fonts and images first (async), then everything is drawn page by page, in order.
  const ready = await Promise.all(
    objects.map(async (o) => {
      if (o.type === 'text') return fonts.get(o.font, o.text);
      if (o.type === 'image') return image(o.image);
      return null;
    }),
  );
  objects.forEach((o, k) => {
    const page = pages[o.page];
    if (!page) return;
    const opacity = o.opacity ?? 1;
    drawUpright(page, (g) => {
      const up = (y: number) => g.height - y;
      switch (o.type) {
        case 'text': {
          const font = ready[k] as Awaited<ReturnType<FontBox['get']>>;
          if (o.cover) page.drawRectangle({ x: o.cover.x, y: up(o.cover.y + o.cover.height), width: o.cover.width, height: o.cover.height, color: rgb(...(o.cover.color ?? [1, 1, 1])) });
          drawableText(font, o.text)
            .split('\n')
            .forEach((line, i) => {
              if (!line) return;
              const w = font.widthOfTextAtSize(line, o.size);
              const x = o.align === 'center' ? o.x + (o.width - w) / 2 : o.align === 'right' ? o.x + o.width - w : o.x;
              page.drawText(line, { x, y: up(o.y + baselineOffset(o.font.family, o.size, o.lineHeight, i)), size: o.size, font, color: rgb(...o.color), opacity });
            });
          break;
        }
        case 'image':
          page.drawImage(ready[k] as PDFImage, { x: o.x, y: up(o.y + o.height), width: o.width, height: o.height, opacity });
          break;
        case 'rect':
        case 'ellipse': {
          const common = {
            color: o.fill ? rgb(...o.fill) : undefined,
            borderColor: o.stroke ? rgb(...o.stroke) : undefined,
            borderWidth: o.stroke ? o.strokeWidth : 0,
            opacity,
            borderOpacity: opacity,
            blendMode: o.blend === 'multiply' ? BlendMode.Multiply : undefined,
          };
          if (o.type === 'rect') page.drawRectangle({ x: o.x, y: up(o.y + o.height), width: o.width, height: o.height, ...common });
          else page.drawEllipse({ x: o.x + o.width / 2, y: up(o.y + o.height / 2), xScale: o.width / 2, yScale: o.height / 2, ...common });
          break;
        }
        case 'line':
        case 'arrow': {
          const [ex, ey] = o.type === 'arrow' ? arrowShaftEnd(o) : [o.x2, o.y2];
          page.drawLine({ start: { x: o.x1, y: up(o.y1) }, end: { x: ex, y: up(ey) }, thickness: o.strokeWidth, color: rgb(...o.stroke), opacity, lineCap: LineCapStyle.Round });
          if (o.type === 'arrow') page.drawSvgPath(arrowHead(o), { x: 0, y: g.height, color: rgb(...o.stroke), opacity });
          break;
        }
        case 'ink':
          for (const pts of o.paths) {
            const d = inkPath(pts);
            if (!d) continue;
            page.drawSvgPath(d, {
              x: 0,
              y: g.height,
              borderColor: rgb(...o.stroke),
              borderWidth: o.strokeWidth,
              borderOpacity: opacity,
              borderLineCap: LineCapStyle.Round,
              blendMode: o.blend === 'multiply' ? BlendMode.Multiply : undefined,
            });
          }
          break;
      }
    });
    onProgress?.((k + 1) / objects.length);
  });
}
