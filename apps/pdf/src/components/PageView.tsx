/**
 * A page drawn large, with an SVG layer on top in view space (points from the top-left of the page
 * as shown), for previews and for drawing boxes on it (crop, redact, watermark, page numbers).
 */
import { useEffect, useRef, useState, type ReactNode, type PointerEvent as ReactPointerEvent } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { Button, Spinner } from '@framelumo/ui';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { thumbnail } from '../lib/pdfjs';

export interface PageViewProps {
  pdf: PDFDocumentProxy;
  index: number;
  /** The page as shown, in points. */
  size: { width: number; height: number };
  /** Picture width in CSS pixels (it is scaled down to fit narrow screens). */
  width?: number;
  /** SVG content, in points. */
  children?: ReactNode;
  className?: string;
  onPointerDown?: (e: ReactPointerEvent<SVGSVGElement>, at: (e: { clientX: number; clientY: number }) => [number, number]) => void;
  label?: string;
}

export function PageView({ pdf, index, size, width = 520, children, className, onPointerDown, label }: PageViewProps) {
  const [url, setUrl] = useState<string | null>(null);
  const svg = useRef<SVGSVGElement>(null);
  useEffect(() => {
    let alive = true;
    const gone = new AbortController();
    setUrl(null);
    void thumbnail(pdf, index, width, { signal: gone.signal, priority: -1 }).then((u) => alive && setUrl(u), () => undefined);
    return () => {
      alive = false;
      // Paging through quickly: pages not drawn yet are dropped.
      gone.abort();
    };
  }, [pdf, index, width]);

  /** Client pixels to points on the page, kept inside it. */
  const at = (e: { clientX: number; clientY: number }): [number, number] => {
    const r = svg.current!.getBoundingClientRect();
    const x = ((e.clientX - r.left) / r.width) * size.width;
    const y = ((e.clientY - r.top) / r.height) * size.height;
    return [Math.max(0, Math.min(size.width, x)), Math.max(0, Math.min(size.height, y))];
  };

  return (
    <div className={`pd-pageview${className ? ` ${className}` : ''}`} style={{ maxWidth: width, aspectRatio: `${size.width} / ${size.height}` }}>
      {url ? <img src={url} alt={label ?? `Page ${index + 1}`} draggable={false} /> : <Spinner />}
      <svg
        ref={svg}
        viewBox={`0 0 ${size.width} ${size.height}`}
        preserveAspectRatio="none"
        onPointerDown={onPointerDown ? (e) => onPointerDown(e, at) : undefined}
        aria-hidden={onPointerDown ? undefined : true}
      >
        {children}
      </svg>
    </div>
  );
}

/** Previous / next page buttons with "Page 3 of 9". */
export function PagePager({ index, count, onChange }: { index: number; count: number; onChange: (i: number) => void }) {
  if (count < 2) return null;
  return (
    <div className="pd-pager">
      <Button size="sm" variant="ghost" iconOnly icon={<ChevronLeft />} title="Previous page" disabled={index <= 0} onClick={() => onChange(index - 1)} />
      <span className="fl-num">
        Page {index + 1} of {count}
      </span>
      <Button size="sm" variant="ghost" iconOnly icon={<ChevronRight />} title="Next page" disabled={index >= count - 1} onClick={() => onChange(index + 1)} />
    </div>
  );
}

/** Follows the pointer from a pointerdown until it is let go (with capture, so it works outside too). */
export function dragPointer(e: ReactPointerEvent<Element>, move: (ev: PointerEvent) => void, up?: (ev: PointerEvent) => void) {
  const el = e.currentTarget as Element;
  const id = e.pointerId;
  try {
    el.setPointerCapture(id);
  } catch {
    // Not every element can capture (e.g. one being removed).
  }
  const onMove = (ev: PointerEvent) => {
    if (ev.pointerId === id) move(ev);
  };
  const onUp = (ev: PointerEvent) => {
    if (ev.pointerId !== id) return;
    el.removeEventListener('pointermove', onMove as EventListener);
    el.removeEventListener('pointerup', onUp as EventListener);
    el.removeEventListener('pointercancel', onUp as EventListener);
    up?.(ev);
  };
  el.addEventListener('pointermove', onMove as EventListener);
  el.addEventListener('pointerup', onUp as EventListener);
  el.addEventListener('pointercancel', onUp as EventListener);
}

/** "#ff0000" ↔ [1, 0, 0]. */
export function hexToRgb(hex: string): [number, number, number] {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  const n = m ? parseInt(m[1], 16) : 0;
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

export function rgbToHex([r, g, b]: [number, number, number]): string {
  return `#${[r, g, b].map((v) => Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16).padStart(2, '0')).join('')}`;
}
