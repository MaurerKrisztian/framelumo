/**
 * The page with the lines of text found on it outlined. Pointing at a line shows it in the text,
 * clicking it selects it there, and dragging a box over part of the page picks the lines in it.
 */
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { Copy, ScanSearch, X } from 'lucide-react';
import { Button, Segmented, Spinner } from '@framelumo/ui';
import type { Point, Quad } from './engine/geometry';
import { pagePreview, type Job, type PageState } from './store';

/** Width PDF pages are drawn at to be shown. */
const PREVIEW_WIDTH = 1600;

/** The picture to show for a page: the file itself, or the PDF page drawn. */
function usePageImage(job: Job, index: number): string | null {
  const [url, setUrl] = useState<{ key: string; url: string } | null>(null);
  const key = `${job.id}:${index}`;
  useEffect(() => {
    if (job.kind !== 'pdf' || job.password || job.error) return;
    let alive = true;
    pagePreview(job, index, PREVIEW_WIDTH)
      .then((u) => alive && setUrl({ key, url: u }))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [job, index, key]);
  if (job.kind === 'image') return job.url;
  return url?.key === key ? url.url : null;
}

const inside = (q: Quad, [x, y]: Point) => {
  // Convex: on the same side of every edge.
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const [ax, ay] = q[i];
    const [bx, by] = q[(i + 1) % 4];
    const s = Math.sign((bx - ax) * (y - ay) - (by - ay) * (x - ax));
    if (s && sign && s !== sign) return false;
    if (s) sign = s;
  }
  return true;
};

/** Where the "Copy lines" button goes: under the box, over it, or in it (a box as tall as the page). */
function pickPlace(box: { a: Point; b: Point }, H: number): 'below' | 'above' | 'inside' {
  if (Math.max(box.a[1], box.b[1]) / H < 0.86) return 'below';
  return Math.min(box.a[1], box.b[1]) / H > 0.14 ? 'above' : 'inside';
}

function pickStyle(box: { a: Point; b: Point }, W: number, H: number) {
  const place = pickPlace(box, H);
  const y = place === 'above' ? Math.min(box.a[1], box.b[1]) : Math.max(box.a[1], box.b[1]);
  // At the box's right edge, but never pushed out on the left.
  return { left: `max(12rem, ${(Math.max(box.a[0], box.b[0]) / W) * 100}%)`, top: `${(y / H) * 100}%` };
}

const center = (q: Quad): Point => [(q[0][0] + q[1][0] + q[2][0] + q[3][0]) / 4, (q[0][1] + q[1][1] + q[2][1] + q[3][1]) / 4];

export interface ViewerProps {
  job: Job;
  page: PageState;
  /** Lines shown as selected (in the text, or picked here). */
  active: ReadonlySet<number>;
  /** Lines picked by clicking or by dragging a box (empty: none). */
  onPick: (lines: number[], box: boolean) => void;
  /** Copies the lines picked with a box. */
  onCopyPicked?: () => void;
  picked: number;
}

export function Viewer({ job, page, active, onPick, onCopyPicked, picked }: ViewerProps) {
  const src = usePageImage(job, page.index);
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
  const [zoom, setZoom] = useState<'fit' | 'full'>('fit');
  const [hover, setHover] = useState<number | null>(null);
  const [drag, setDrag] = useState<{ a: Point; b: Point } | null>(null);
  const [box, setBox] = useState<{ a: Point; b: Point } | null>(null);
  const svg = useRef<SVGSVGElement>(null);
  const r = page.status === 'done' ? page.result : null;
  const W = r?.width ?? natural?.w ?? 4;
  const H = r?.height ?? natural?.h ?? 3;

  // A new page clears the box.
  useEffect(() => {
    setBox(null);
    setDrag(null);
    setHover(null);
  }, [job.id, page.index]);
  useEffect(() => {
    if (!picked) setBox(null);
  }, [picked]);

  const toPage = (e: ReactPointerEvent): Point => {
    const rect = svg.current!.getBoundingClientRect();
    return [((e.clientX - rect.left) / rect.width) * W, ((e.clientY - rect.top) / rect.height) * H];
  };
  const lineAt = (p: Point) => (r ? r.lines.findIndex((l) => inside(l.quad, p)) : -1);
  const pxPerUnit = () => (svg.current ? svg.current.getBoundingClientRect().width / W : 1);

  const onDown = (e: ReactPointerEvent) => {
    if (!r || e.button !== 0) return;
    (e.target as Element).setPointerCapture?.(e.pointerId);
    const p = toPage(e);
    setDrag({ a: p, b: p });
  };
  const onMove = (e: ReactPointerEvent) => {
    if (!r) return;
    const p = toPage(e);
    if (drag) setDrag({ a: drag.a, b: p });
    else {
      const i = lineAt(p);
      setHover(i < 0 ? null : i);
    }
  };
  const onUp = (e: ReactPointerEvent) => {
    if (!r || !drag) return;
    const b = toPage(e);
    const k = pxPerUnit();
    setDrag(null);
    if (Math.hypot((b[0] - drag.a[0]) * k, (b[1] - drag.a[1]) * k) < 6) {
      // A click: the line under the pointer.
      const i = lineAt(b);
      setBox(null);
      onPick(i < 0 ? [] : [i], false);
      return;
    }
    const x0 = Math.min(drag.a[0], b[0]);
    const x1 = Math.max(drag.a[0], b[0]);
    const y0 = Math.min(drag.a[1], b[1]);
    const y1 = Math.max(drag.a[1], b[1]);
    const lines = r.lines.flatMap((l, i) => {
      const [cx, cy] = center(l.quad);
      return cx >= x0 && cx <= x1 && cy >= y0 && cy <= y1 ? [i] : [];
    });
    setBox(lines.length ? { a: drag.a, b } : null);
    onPick(lines, true);
  };

  const rect = drag ?? box;
  const boxStyle = (q: { a: Point; b: Point }) => ({ x: Math.min(q.a[0], q.b[0]), y: Math.min(q.a[1], q.b[1]), width: Math.abs(q.b[0] - q.a[0]), height: Math.abs(q.b[1] - q.a[1]) });
  const stroke = Math.max(1, W / 800);
  const running = page.status === 'running' || page.status === 'queued';
  const progress = page.progress;
  const status = !running
    ? null
    : page.status === 'queued'
      ? 'Waiting…'
      : progress?.step === 'read'
        ? `Reading ${progress.done} of ${progress.total} lines…`
        : progress?.step === 'detect'
          ? 'Finding the text…'
          : progress?.step === 'orientation'
            ? 'Checking which way is up…'
            : job.kind === 'pdf'
              ? 'Opening the page…'
              : 'Starting…';

  return (
    <div className="ocr-viewer">
      <div className={`ocr-viewport is-${zoom}`}>
        <div
          className="ocr-page"
          style={
            zoom === 'full'
              ? { width: W / (window.devicePixelRatio || 1), aspectRatio: `${W} / ${H}` }
              : // As wide as fits, no taller than the viewport (the height follows from the aspect ratio).
                { aspectRatio: `${W} / ${H}`, width: `min(100%, calc((var(--ocr-view-h, 72vh) - 26px) * ${W / H}))` }
          }
        >
          {src ? (
            <img src={src} alt={job.kind === 'pdf' ? `Page ${page.index + 1} of ${job.file.name}` : job.file.name} draggable={false} onLoad={(e) => setNatural({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })} />
          ) : (
            <div className="ocr-page-wait">
              <Spinner />
            </div>
          )}
          <svg
            ref={svg}
            className={`ocr-overlay${r ? ' is-ready' : ''}`}
            viewBox={`0 0 ${W} ${H}`}
            preserveAspectRatio="none"
            onPointerDown={onDown}
            onPointerMove={onMove}
            onPointerUp={onUp}
            onPointerCancel={() => setDrag(null)}
            onPointerLeave={() => !drag && setHover(null)}
            role="img"
            aria-label={r ? `${r.lines.length} lines of text found` : 'Page'}
          >
            {r?.lines.map((l, i) => (
              <polygon
                key={i}
                points={l.quad.map((p) => p.join(',')).join(' ')}
                className={`ocr-line${active.has(i) ? ' is-active' : ''}${hover === i ? ' is-hover' : ''}${l.confidence < 0.8 ? ' is-unsure' : ''}`}
                strokeWidth={stroke}
              >
                <title>{`${l.text}${page.source === 'ocr' ? ` (${Math.round(l.confidence * 100)}% sure)` : ''}`}</title>
              </polygon>
            ))}
            {rect && <rect className="ocr-box" {...boxStyle(rect)} strokeWidth={stroke * 1.5} />}
          </svg>
          {status && (
            <div className="ocr-working" role="status">
              <span className="ocr-scan" aria-hidden="true" />
              <span className="ocr-working-label">
                <Spinner /> {status}
              </span>
            </div>
          )}
          {box && picked > 0 && onCopyPicked && (
            <div className={`ocr-pick is-${pickPlace(box, H)}`} style={pickStyle(box, W, H)}>
              <Button size="sm" variant="primary" icon={<Copy />} onClick={onCopyPicked}>
                Copy {picked} line{picked === 1 ? '' : 's'}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                iconOnly
                icon={<X />}
                aria-label="Clear the box"
                onClick={() => {
                  setBox(null);
                  onPick([], true);
                }}
              />
            </div>
          )}
        </div>
      </div>
      <div className="ocr-viewer-bar">
        <span className="fl-dim ocr-viewer-hint">{r ? (r.lines.length ? 'Click a line, or drag a box over part of the page to copy just that.' : 'No text was found on this page.') : ' '}</span>
        <Segmented<'fit' | 'full'>
          label="Zoom"
          value={zoom}
          onChange={setZoom}
          options={[
            { value: 'fit', label: 'Fit' },
            {
              value: 'full',
              label: (
                <span className="ocr-zoom-label">
                  <ScanSearch aria-hidden="true" /> 100%
                </span>
              ),
            },
          ]}
        />
      </div>
    </div>
  );
}
