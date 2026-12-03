/** One page in the editor: the page drawn by pdf.js, the objects on it, form fields, and the selection. */
import { memo, useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react';
import { Spinner } from '@framelumo/ui';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { FieldValue } from '../engine/forms';
import { arrowHead, arrowShaftEnd, inkPath } from '../engine/geometry';
import type { RGB } from '../engine/stamp';
import type { FieldWidget } from '../lib/fields';
import { renderPage } from '../lib/pdfjs';
import { isAbortError } from '../lib/errors';
import { cssFont } from '../components/stampPreview';
import type { TextLine } from './lines';
import { bboxOf, keepsRatio, type EdObj, type Tool } from './model';

export const css = (c: RGB) => `rgb(${c.map((v) => Math.round(Math.max(0, Math.min(1, v)) * 255)).join(' ')})`;

export type At = (e: { clientX: number; clientY: number }) => [number, number];

export interface PageLayerProps {
  pdf: PDFDocumentProxy;
  index: number;
  size: { width: number; height: number };
  z: number;
  tool: Tool;
  objects: EdObj[];
  draft: EdObj | null;
  selected: string | null;
  editing: string | null;
  imageUrl: (id: number) => string | undefined;
  lines: TextLine[] | null;
  fields: FieldWidget[];
  values: Record<string, FieldValue>;
  onValue: (name: string, v: FieldValue) => void;
  onSignField: (f: FieldWidget) => void;
  onDown: (e: ReactPointerEvent<HTMLDivElement>, page: number, at: At) => void;
  onDouble: (id: string) => void;
  onText: (id: string, text: string) => void;
  onTextDone: (id: string) => void;
  onCanvas: (index: number, canvas: HTMLCanvasElement | null) => void;
}

function sameList<T>(a: T[], b: T[]) {
  return a === b || (a.length === b.length && a.every((x, i) => x === b[i]));
}

export const PageLayer = memo(
  function PageLayer(p: PageLayerProps) {
    const root = useRef<HTMLDivElement>(null);
    const [near, setNear] = useState(false);

    useEffect(() => {
      const el = root.current;
      if (!el) return;
      const io = new IntersectionObserver((entries) => setNear(entries.some((e) => e.isIntersecting)), { rootMargin: '900px 0px' });
      io.observe(el);
      return () => io.disconnect();
    }, []);

    const at: At = (e) => {
      const r = root.current!.getBoundingClientRect();
      const x = ((e.clientX - r.left) / r.width) * p.size.width;
      const y = ((e.clientY - r.top) / r.height) * p.size.height;
      return [Math.max(0, Math.min(p.size.width, x)), Math.max(0, Math.min(p.size.height, y))];
    };

    const { z } = p;
    const W = p.size.width * z;
    const H = p.size.height * z;
    const sel = p.objects.find((o) => o.id === p.selected);

    return (
      <div
        ref={root}
        className={`pd-ed-page pd-tool-${p.tool}`}
        style={{ width: W, height: H }}
        data-page={p.index}
        onPointerDown={(e) => p.onDown(e, p.index, at)}
        onDoubleClick={(e) => {
          const id = (e.target as Element).closest('[data-obj]')?.getAttribute('data-obj');
          if (id) p.onDouble(id);
        }}
      >
        {near ? <PageBitmap pdf={p.pdf} index={p.index} z={z} onCanvas={p.onCanvas} /> : <div className="pd-ed-blank" />}
        {p.lines && (
          <div className="pd-runs" aria-hidden="true">
            {p.lines.map((l, i) => (
              <div key={i} data-run={i} className="pd-run" style={{ left: l.x * z - 2, top: l.y * z - 2, width: l.width * z + 4, height: l.height * z + 4 }} />
            ))}
          </div>
        )}
        {p.objects.map((o) => (
          <ObjectView key={o.id} o={o} z={z} page={p.size} url={o.type === 'image' ? p.imageUrl(o.image) : undefined} editing={p.editing === o.id} onText={p.onText} onTextDone={p.onTextDone} />
        ))}
        {p.draft && <ObjectView o={p.draft} z={z} page={p.size} draft />}
        {p.fields.length > 0 && <FormLayer fields={p.fields} z={z} values={p.values} onValue={p.onValue} onSign={p.onSignField} />}
        {sel && p.editing !== sel.id && <Selection o={sel} z={z} />}
        <span className="pd-ed-pagenum fl-num" aria-hidden="true">
          {p.index + 1}
        </span>
      </div>
    );
  },
  (a, b) => {
    for (const k of Object.keys(a) as (keyof PageLayerProps)[]) {
      if (k === 'objects' || k === 'lines' || k === 'fields') {
        const x = a[k] as unknown[] | null;
        const y = b[k] as unknown[] | null;
        if (x === y) continue;
        if (!x || !y || !sameList(x, y)) return false;
      } else if (a[k] !== b[k]) return false;
    }
    return true;
  },
);

/** The page itself, drawn when it is near the screen and again after zooming. */
const PageBitmap = memo(function PageBitmap({ pdf, index, z, onCanvas }: { pdf: PDFDocumentProxy; index: number; z: number; onCanvas: (index: number, c: HTMLCanvasElement | null) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [drawn, setDrawn] = useState(false);
  useEffect(() => {
    const c = new AbortController();
    const t = setTimeout(() => {
      void renderPage(pdf, index, { scale: z, forms: 'html', signal: c.signal }).then(
        ({ canvas }) => {
          if (c.signal.aborted || !box.current) return;
          canvas.className = 'pd-ed-canvas';
          box.current.replaceChildren(canvas);
          onCanvas(index, canvas);
          setDrawn(true);
        },
        (e) => {
          if (!isAbortError(e)) console.warn(e);
        },
      );
    }, 60);
    return () => {
      clearTimeout(t);
      c.abort();
    };
  }, [pdf, index, z, onCanvas]);
  useEffect(
    () => () => {
      onCanvas(index, null);
    },
    [index, onCanvas],
  );
  // The canvas goes into an element React leaves empty, so the two never fight over its children.
  return (
    <>
      <div className="pd-ed-bitmap" ref={box} />
      {!drawn && (
        <div className="pd-ed-loading">
          <Spinner />
        </div>
      )}
    </>
  );
});

function ObjectView({ o, z, page, url, editing, draft, onText, onTextDone }: { o: EdObj; z: number; page: { width: number; height: number }; url?: string; editing?: boolean; draft?: boolean; onText?: (id: string, t: string) => void; onTextDone?: (id: string) => void }) {
  const opacity = o.opacity ?? 1;
  const data = draft ? {} : { 'data-obj': o.id };
  switch (o.type) {
    case 'text': {
      const style: CSSProperties = {
        left: o.x * z,
        top: o.y * z,
        font: cssFont(o.font, o.size * z),
        lineHeight: o.lineHeight,
        color: css(o.color),
        textAlign: o.align,
        opacity,
        minWidth: Math.max(o.width * z, o.size * z * 0.6),
      };
      return (
        <>
          {o.cover && <div className="pd-ob-cover" style={{ left: o.cover.x * z, top: o.cover.y * z, width: o.cover.width * z, height: o.cover.height * z, background: css(o.cover.color ?? [1, 1, 1]) }} />}
          {editing ? (
            <TextEditor o={o} z={z} style={style} onText={onText!} onDone={onTextDone!} />
          ) : (
            <div {...data} className="pd-ob pd-ob-text" style={style}>
              {o.text || '​'}
            </div>
          )}
        </>
      );
    }
    case 'image':
      return url ? <img {...data} className="pd-ob pd-ob-image" src={url} alt="" draggable={false} style={{ left: o.x * z, top: o.y * z, width: o.width * z, height: o.height * z, opacity }} /> : null;
    case 'rect':
    case 'ellipse': {
      const sw = o.stroke ? o.strokeWidth : 0;
      return (
        <svg
          {...data}
          className="pd-ob pd-ob-shape"
          style={{ left: (o.x - sw / 2) * z, top: (o.y - sw / 2) * z, width: (o.width + sw) * z, height: (o.height + sw) * z, mixBlendMode: o.blend === 'multiply' ? 'multiply' : undefined, opacity }}
          viewBox={`${-sw / 2} ${-sw / 2} ${o.width + sw} ${o.height + sw}`}
          preserveAspectRatio="none"
        >
          {o.type === 'rect' ? (
            <rect x={0} y={0} width={o.width} height={o.height} fill={o.fill ? css(o.fill) : 'none'} stroke={o.stroke ? css(o.stroke) : 'none'} strokeWidth={sw} />
          ) : (
            <ellipse cx={o.width / 2} cy={o.height / 2} rx={o.width / 2} ry={o.height / 2} fill={o.fill ? css(o.fill) : 'none'} stroke={o.stroke ? css(o.stroke) : 'none'} strokeWidth={sw} />
          )}
        </svg>
      );
    }
    case 'line':
    case 'arrow': {
      const [ex, ey] = o.type === 'arrow' ? arrowShaftEnd(o) : [o.x2, o.y2];
      const d = `M${o.x1} ${o.y1} L${o.x2} ${o.y2}`;
      return (
        <svg className="pd-ob-full" viewBox={`0 0 ${page.width} ${page.height}`} style={{ width: page.width * z, height: page.height * z, opacity }}>
          <path d={`M${o.x1} ${o.y1} L${ex} ${ey}`} stroke={css(o.stroke)} strokeWidth={o.strokeWidth} strokeLinecap="round" fill="none" />
          {o.type === 'arrow' && <path d={arrowHead(o)} fill={css(o.stroke)} />}
          {!draft && <path {...data} className="pd-hit" d={d} stroke="transparent" strokeWidth={Math.max(o.strokeWidth, 14 / z)} fill="none" />}
        </svg>
      );
    }
    case 'ink':
      return (
        <svg className="pd-ob-full" viewBox={`0 0 ${page.width} ${page.height}`} style={{ width: page.width * z, height: page.height * z, opacity, mixBlendMode: o.blend === 'multiply' ? 'multiply' : undefined }}>
          {o.paths.map((pts, i) => {
            const d = inkPath(pts);
            return (
              <g key={i}>
                <path d={d} stroke={css(o.stroke)} strokeWidth={o.strokeWidth} strokeLinecap="round" strokeLinejoin="round" fill="none" />
                {!draft && <path {...data} className="pd-hit" d={d} stroke="transparent" strokeWidth={Math.max(o.strokeWidth, 14 / z)} fill="none" />}
              </g>
            );
          })}
        </svg>
      );
  }
}

/** Typing into a text box: it grows with the text. */
function TextEditor({ o, z, style, onText, onDone }: { o: Extract<EdObj, { type: 'text' }>; z: number; style: CSSProperties; onText: (id: string, t: string) => void; onDone: (id: string) => void }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const t = ref.current;
    if (!t) return;
    t.focus({ preventScroll: true });
    t.setSelectionRange(t.value.length, t.value.length);
  }, []);
  const lines = Math.max(1, o.text.split('\n').length);
  return (
    <textarea
      ref={ref}
      className="pd-ob pd-ob-edit"
      value={o.text}
      spellCheck
      rows={lines}
      wrap="off"
      aria-label="Text"
      style={{ ...style, width: Math.max(o.width * z, o.size * z * 2) + 4 * z + 4, height: lines * o.size * o.lineHeight * z + 2 }}
      onChange={(e) => onText(o.id, e.target.value)}
      onBlur={() => onDone(o.id)}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          ref.current?.blur();
        }
        e.stopPropagation();
      }}
      onPointerDown={(e) => e.stopPropagation()}
    />
  );
}

/** The frame around the selected object, with handles to resize it (or its two ends, for lines). */
function Selection({ o, z }: { o: EdObj; z: number }) {
  if (o.type === 'line' || o.type === 'arrow') {
    return (
      <>
        <span className="pd-handle" data-handle="p1" style={{ left: o.x1 * z, top: o.y1 * z }} />
        <span className="pd-handle" data-handle="p2" style={{ left: o.x2 * z, top: o.y2 * z }} />
      </>
    );
  }
  const b = bboxOf(o);
  const pad = o.type === 'ink' ? o.strokeWidth / 2 + 2 : 2;
  const corners = keepsRatio(o) && o.type !== 'image';
  const handles = corners ? ['nw', 'ne', 'se', 'sw'] : ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
  return (
    <div className="pd-sel" style={{ left: (b.x - pad) * z, top: (b.y - pad) * z, width: (b.width + 2 * pad) * z, height: (b.height + 2 * pad) * z }}>
      {handles.map((h) => (
        <span key={h} className={`pd-handle pd-h-${h}`} data-handle={h} />
      ))}
    </div>
  );
}

/** Inputs over the PDF's own form fields. */
function FormLayer({ fields, z, values, onValue, onSign }: { fields: FieldWidget[]; z: number; values: Record<string, FieldValue>; onValue: (name: string, v: FieldValue) => void; onSign: (f: FieldWidget) => void }) {
  return (
    <>
      {fields.map((f) => {
        const style: CSSProperties = { left: f.rect.x * z, top: f.rect.y * z, width: f.rect.width * z, height: f.rect.height * z };
        const auto = f.kind === 'text' && f.multiline ? 11 : Math.max(6, Math.min(f.rect.height * 0.68, 13));
        const fontSize = (f.fontSize || auto) * z;
        const label = f.name.split('.').pop();
        const stop = { onPointerDown: (e: ReactPointerEvent) => e.stopPropagation() };
        switch (f.kind) {
          case 'text': {
            const v = String(values[f.name] ?? '');
            const common = {
              className: 'pd-field',
              style: { ...style, fontSize, textAlign: f.align, letterSpacing: f.comb && f.maxLen ? `${Math.max(0, f.rect.width / f.maxLen - fontSize / z * 0.6) * z}px` : undefined },
              value: v,
              maxLength: f.maxLen,
              disabled: f.readOnly,
              'aria-label': label,
              title: label,
              ...stop,
            };
            return f.multiline ? (
              <textarea key={f.id} {...common} onChange={(e) => onValue(f.name, e.target.value)} />
            ) : (
              <input key={f.id} {...common} onChange={(e) => onValue(f.name, e.target.value)} />
            );
          }
          case 'checkbox':
            return (
              <label key={f.id} className="pd-field pd-field-check" style={style} title={label} {...stop}>
                <input type="checkbox" checked={!!values[f.name]} disabled={f.readOnly} aria-label={label} onChange={(e) => onValue(f.name, e.target.checked)} />
              </label>
            );
          case 'radio':
            return (
              <label key={f.id} className="pd-field pd-field-check pd-field-radio" style={style} title={`${label}: ${f.onValue}`} {...stop}>
                <input type="radio" name={`pd-${f.name}`} checked={values[f.name] === f.onValue} disabled={f.readOnly} aria-label={`${label}: ${f.onValue}`} onChange={() => onValue(f.name, f.onValue ?? '')} />
              </label>
            );
          case 'choice': {
            const v = values[f.name];
            return f.multiple ? (
              <select
                key={f.id}
                multiple
                className="pd-field"
                style={{ ...style, fontSize }}
                value={Array.isArray(v) ? v : []}
                disabled={f.readOnly}
                aria-label={label}
                onChange={(e) => onValue(f.name, [...e.target.selectedOptions].map((o) => o.value))}
                {...stop}
              >
                {f.options!.map((o) => (
                  <option key={o}>{o}</option>
                ))}
              </select>
            ) : (
              <select key={f.id} className="pd-field" style={{ ...style, fontSize }} value={String(v ?? '')} disabled={f.readOnly} aria-label={label} onChange={(e) => onValue(f.name, e.target.value)} {...stop}>
                <option value="">—</option>
                {f.options!.map((o) => (
                  <option key={o}>{o}</option>
                ))}
              </select>
            );
          }
          case 'signature':
            return (
              <button key={f.id} type="button" className="pd-field pd-field-sig" style={{ ...style, fontSize: Math.min(fontSize, 13) }} onClick={() => onSign(f)} {...stop}>
                Sign here
              </button>
            );
        }
      })}
    </>
  );
}
