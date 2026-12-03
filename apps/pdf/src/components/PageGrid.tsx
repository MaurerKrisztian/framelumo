import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { FilePlus2 } from 'lucide-react';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { PageThumb } from './files';

/** One page in a grid: page `index` of open file `src`, or a blank page, turned `rotate` degrees more. */
export interface GridPage {
  key: string;
  src: string;
  index: number;
  rotate: number;
  blank?: { width: number; height: number };
}

export interface GridSource {
  pdf?: PDFDocumentProxy;
  /** For pictures. */
  url?: string;
  name: string;
}

export interface PageGridProps {
  pages: GridPage[];
  sources: Map<string, GridSource>;
  /** Keys of selected pages. */
  selected?: Set<string>;
  onSelect?: (next: Set<string>) => void;
  /** Drag and drop (and Alt+arrow keys) to reorder. */
  onReorder?: (pages: GridPage[]) => void;
  /** Buttons over a page (shown on hover and focus). */
  actions?: (p: GridPage, i: number) => ReactNode;
  /** Extra class for a page, e.g. 'is-deleted'. */
  pageClass?: (p: GridPage, i: number) => string | undefined;
  /** Text under a page (default: its number). */
  label?: (p: GridPage, i: number) => ReactNode;
  size?: number;
  /** Shows a page number badge from the source file (merge: "file 2 · p. 3"). */
  showSource?: boolean;
}

const rotation = (r: number) => ((r % 360) + 360) % 360;

/**
 * Page thumbnails in a grid: click to select (Shift for a range, Ctrl/⌘ to add), drag to reorder.
 * Keyboard: arrows move focus, Space selects, Alt+arrows move the page.
 */
export function PageGrid({ pages, sources, selected, onSelect, onReorder, actions, pageClass, label, size = 150, showSource }: PageGridProps) {
  const grid = useRef<HTMLOListElement>(null);
  const anchor = useRef<number | null>(null);
  const [drag, setDrag] = useState<{ from: number; to: number; x: number; y: number } | null>(null);
  const [focus, setFocus] = useState(0);

  useEffect(() => {
    if (focus >= pages.length) setFocus(Math.max(0, pages.length - 1));
  }, [pages.length, focus]);

  const select = (i: number, e: { shiftKey: boolean; metaKey: boolean; ctrlKey: boolean }) => {
    if (!onSelect || !selected) return;
    const key = pages[i].key;
    const next = new Set(selected);
    if (e.shiftKey && anchor.current !== null) {
      const [a, b] = [Math.min(anchor.current, i), Math.max(anchor.current, i)];
      for (let k = a; k <= b; k++) next.add(pages[k].key);
    } else if (next.has(key)) next.delete(key);
    else next.add(key);
    anchor.current = i;
    onSelect(next);
  };

  const indexAt = (x: number, y: number): number => {
    const cells = [...(grid.current?.querySelectorAll<HTMLElement>('[data-cell]') ?? [])];
    let best = pages.length;
    let bestDist = Infinity;
    cells.forEach((c, i) => {
      const r = c.getBoundingClientRect();
      const cy = r.top + r.height / 2;
      if (Math.abs(y - cy) > r.height) return;
      const before = x < r.left + r.width / 2;
      const d = Math.hypot(x - (r.left + r.width / 2), y - cy);
      if (d < bestDist) {
        bestDist = d;
        best = before ? i : i + 1;
      }
    });
    return best;
  };

  const startDrag = (i: number, e: ReactPointerEvent<HTMLElement>) => {
    if (!onReorder || e.button !== 0 || (e.target as HTMLElement).closest('button, input, a')) return;
    const startX = e.clientX;
    const startY = e.clientY;
    let moved = false;
    const el = e.currentTarget;
    const move = (ev: PointerEvent) => {
      if (!moved && Math.hypot(ev.clientX - startX, ev.clientY - startY) < 6) return;
      if (!moved) {
        moved = true;
        el.setPointerCapture(ev.pointerId);
      }
      ev.preventDefault();
      setDrag({ from: i, to: indexAt(ev.clientX, ev.clientY), x: ev.clientX, y: ev.clientY });
      // Scroll the page while dragging near its edges.
      if (ev.clientY < 70) window.scrollBy(0, -12);
      else if (ev.clientY > window.innerHeight - 70) window.scrollBy(0, 12);
    };
    const up = (ev: PointerEvent) => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
      if (moved) {
        const to = indexAt(ev.clientX, ev.clientY);
        setDrag(null);
        // Several selected pages move together.
        const group = selected?.has(pages[i].key) && selected.size > 1 ? pages.filter((p) => selected.has(p.key)) : [pages[i]];
        const keys = new Set(group.map((p) => p.key));
        const before = pages.slice(0, to).filter((p) => !keys.has(p.key));
        const after = pages.slice(to).filter((p) => !keys.has(p.key));
        const next = [...before, ...group, ...after];
        if (next.some((p, k) => p.key !== pages[k].key)) onReorder(next);
      }
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  };

  const keys = (i: number, e: KeyboardEvent<HTMLElement>) => {
    const cols = Math.max(1, Math.round((grid.current?.clientWidth ?? size) / (size + 16)));
    const delta = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -cols, ArrowDown: cols }[e.key];
    if (delta !== undefined) {
      e.preventDefault();
      const j = Math.max(0, Math.min(pages.length - 1, i + delta));
      if (e.altKey && onReorder) {
        const next = [...pages];
        const [p] = next.splice(i, 1);
        next.splice(j, 0, p);
        onReorder(next);
      }
      setFocus(j);
      requestAnimationFrame(() => grid.current?.querySelectorAll<HTMLElement>('[data-cell]')[j]?.focus());
    } else if (e.key === ' ' || e.key === 'Enter') {
      if ((e.target as HTMLElement) !== e.currentTarget) return;
      e.preventDefault();
      select(i, e);
    }
  };

  return (
    <ol className={`pd-grid${drag ? ' is-dragging' : ''}`} ref={grid} style={{ '--cell': `${size}px` } as CSSProperties} aria-label="Pages">
      {pages.map((p, i) => {
        const src = sources.get(p.src);
        const sel = selected?.has(p.key);
        const r = rotation(p.rotate);
        return (
          <li
            key={p.key}
            data-cell
            className={['pd-cell', sel && 'is-selected', drag?.from === i && 'is-lifted', drag && drag.to === i && 'drop-before', drag && drag.to === i + 1 && i === pages.length - 1 && 'drop-after', pageClass?.(p, i)]
              .filter(Boolean)
              .join(' ')}
            tabIndex={i === focus ? 0 : -1}
            aria-selected={selected ? !!sel : undefined}
            aria-label={`Page ${i + 1}${src ? ` (${src.name}, page ${p.index + 1})` : ''}`}
            onFocus={() => setFocus(i)}
            onPointerDown={(e) => startDrag(i, e)}
            onClick={(e) => {
              if ((e.target as HTMLElement).closest('button, input, a')) return;
              select(i, e);
            }}
            onKeyDown={(e) => keys(i, e)}
          >
            <div className="pd-cell-page">
              {p.blank ? (
                <div className="pd-blank" style={{ aspectRatio: `${r % 180 ? p.blank.height : p.blank.width} / ${r % 180 ? p.blank.width : p.blank.height}` }}>
                  <FilePlus2 aria-hidden="true" />
                  <span>Blank</span>
                </div>
              ) : src?.pdf ? (
                <PageThumb pdf={src.pdf} index={p.index} width={Math.round(size * 1.1)} rotate={r} />
              ) : src?.url ? (
                <div className="pd-thumb-img">
                  <img src={src.url} alt="" draggable={false} style={r ? { transform: `rotate(${r}deg)` } : undefined} />
                </div>
              ) : null}
              {actions && <div className="pd-cell-actions">{actions(p, i)}</div>}
              {selected && <span className="pd-cell-check" aria-hidden="true" />}
            </div>
            <div className="pd-cell-label fl-num">
              {label ? label(p, i) : i + 1}
              {showSource && src && <span className="fl-dim"> · {src.name.length > 14 ? `${src.name.slice(0, 12)}…` : src.name}</span>}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

/** Pages of one open PDF, in order, unturned. */
export function pagesOf(src: string, count: number): GridPage[] {
  return Array.from({ length: count }, (_, i) => ({ key: `${src}:${i}`, src, index: i, rotate: 0 }));
}
