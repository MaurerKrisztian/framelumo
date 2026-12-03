/**
 * The PDF editor, also behind Sign PDF and Fill PDF Form: add and change text, pictures, drawings,
 * shapes, highlights and signatures on the pages, and fill in the PDF's own form fields. Everything
 * is placed in view space and written into the PDF by the worker (engine/edit.ts) on save.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  ArrowUpRight,
  Bold,
  CalendarDays,
  Check,
  Circle,
  Copy,
  Download,
  Eraser,
  Highlighter,
  ImagePlus,
  Italic,
  Minus,
  MousePointer2,
  Pencil,
  Redo2,
  Signature as SignatureIcon,
  Square,
  TextCursorInput,
  Trash2,
  Type,
  Undo2,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { Button, Notice, Select, Spinner, Switch, pickFiles, toast, useBeforeUnload } from '@framelumo/ui';
import type { FieldValue } from '../engine/forms';
import type { FontFamily } from '../engine/fonts';
import { baselineOffset } from '../engine/metrics';
import type { RGB } from '../engine/stamp';
import { readFields, initialValues, type FieldWidget } from '../lib/fields';
import { FAMILIES, loadFontFace } from '../lib/fonts';
import { runJob } from '../lib/jobs';
import { pageText } from '../lib/pdfjs';
import { DocBar } from '../components/files';
import { JobError, JobProgress, useJob } from '../components/job';
import { dragPointer, hexToRgb, rgbToHex } from '../components/PageView';
import { outName, pdfFile, ResultPanel } from '../components/Result';
import { textWidth } from '../components/stampPreview';
import { linkTo } from '../router';
import { imageInput, type PdfItem } from '../state/workspace';
import type { PageInfo } from '../pages';
import { plural, sourceOf } from '../tools/common';
import { sampleColors, textLines, type TextLine } from './lines';
import { bboxOf, DEFAULT_STYLES, fit, forEngine, keepsRatio, markInk, moveBy, newId, type EdObj, type Styles, type Tool } from './model';
import { PageLayer, type At } from './PageLayer';
import { SignatureDialog } from './SignatureDialog';
import type { Role, Signature } from './signatures';

export type EditorMode = 'edit' | 'sign' | 'form';

interface StoredImage {
  bytes: Uint8Array;
  type: 'image/png' | 'image/jpeg';
  url: string;
}

const ZOOMS = [0.5, 0.67, 0.8, 1, 1.25, 1.5, 2, 2.5, 3];
const SHORTCUTS: Record<string, Tool> = { v: 'select', t: 'text', e: 'edit-text', d: 'draw', h: 'highlight', r: 'rect', o: 'ellipse', l: 'line', a: 'arrow', w: 'whiteout' };
const SWATCHES: RGB[] = [
  [0, 0, 0],
  [0.11, 0.3, 0.85],
  [0.88, 0.11, 0.28],
  [0.09, 0.6, 0.32],
  [0.95, 0.55, 0.05],
  [1, 1, 1],
];

const measure = (o: Extract<EdObj, { type: 'text' }>, text = o.text) => Math.max(...text.split('\n').map((l) => textWidth(l, o.font, o.size)), 0);

export function Editor({ page, item, mode }: { page: PageInfo; item: PdfItem; mode: EditorMode }) {
  const pdf = item.pdf!;
  const [z, setZ] = useState(1);
  const [tool, setTool] = useState<Tool>('select');
  const [objects, setObjects] = useState<EdObj[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState<EdObj | null>(null);
  const [styles, setStyles] = useState<Styles>(DEFAULT_STYLES);
  const [, setVersion] = useState(0);
  const [fields, setFields] = useState<FieldWidget[] | null>(null);
  const [values, setValues] = useState<Record<string, FieldValue>>({});
  const [lines, setLines] = useState<Map<number, TextLine[]>>(new Map());
  const [sign, setSign] = useState<{ role: Role; target?: FieldWidget } | null>(null);
  const [flatten, setFlatten] = useState(false);
  const job = useJob<File>();

  const past = useRef<EdObj[][]>([]);
  const future = useRef<EdObj[][]>([]);
  const images = useRef(new Map<number, StoredImage>());
  const imageSeq = useRef(0);
  const canvases = useRef(new Map<number, HTMLCanvasElement>());
  const pagesEl = useRef<HTMLDivElement>(null);
  const initial = useRef<Record<string, FieldValue>>({});
  // The latest state, for pointer and keyboard handlers set up once.
  const st = useRef({ objects, selected, editing, tool, styles, z });
  st.current = { objects, selected, editing, tool, styles, z };

  const changedFields = useMemo(() => Object.keys(values).filter((k) => JSON.stringify(values[k]) !== JSON.stringify(initial.current[k])), [values]);
  const dirty = objects.length > 0 || changedFields.length > 0;
  useBeforeUnload(dirty && !job.result, 'Your changes to the PDF are not saved yet.');

  // ----- history -----
  const record = useCallback(() => {
    past.current.push(st.current.objects);
    if (past.current.length > 200) past.current.shift();
    future.current = [];
    setVersion((v) => v + 1);
  }, []);
  const change = useCallback(
    (next: EdObj[] | ((list: EdObj[]) => EdObj[])) => {
      record();
      setObjects(next);
    },
    [record],
  );
  const undo = useCallback(() => {
    const prev = past.current.pop();
    if (!prev) return;
    future.current.unshift(st.current.objects);
    setObjects(prev);
    setEditing(null);
    setVersion((v) => v + 1);
  }, []);
  const redo = useCallback(() => {
    const next = future.current.shift();
    if (!next) return;
    past.current.push(st.current.objects);
    setObjects(next);
    setEditing(null);
    setVersion((v) => v + 1);
  }, []);

  // ----- setup: fit the page width, read the form fields -----
  useEffect(() => {
    const el = pagesEl.current;
    const widest = Math.max(...item.sizes.map((s) => s.width), 1);
    const avail = (el?.clientWidth ?? window.innerWidth) - 24;
    setZ(Math.max(0.4, Math.min(1.25, Math.round((avail / widest) * 100) / 100)));
  }, [item.sizes]);

  useEffect(() => {
    let alive = true;
    void readFields(pdf).then(
      (f) => {
        if (!alive) return;
        setFields(f);
        initial.current = initialValues(f);
        setValues(initialValues(f));
      },
      () => alive && setFields([]),
    );
    return () => {
      alive = false;
    };
  }, [pdf]);

  const fieldsByPage = useMemo(() => {
    const m = new Map<number, FieldWidget[]>();
    for (const f of fields ?? []) m.set(f.page, [...(m.get(f.page) ?? []), f]);
    return m;
  }, [fields]);
  const objectsByPage = useMemo(() => {
    const m = new Map<number, EdObj[]>();
    for (const o of objects) m.set(o.page, [...(m.get(o.page) ?? []), o]);
    return m;
  }, [objects]);

  // Lines of existing text, read when "Edit text" is chosen.
  useEffect(() => {
    if (tool !== 'edit-text') return;
    let alive = true;
    // The page in view first, then outwards from it, so its text can be clicked right away.
    const from = visibleSpot().page;
    const order = Array.from({ length: item.pages }, (_, i) => i).sort((a, b) => Math.abs(a - from) - Math.abs(b - from) || a - b);
    void (async () => {
      for (const i of order) {
        if (!alive) return;
        if (lines.has(i)) continue;
        const found = textLines(await pageText(pdf, i, { styles: true }));
        if (!alive) return;
        setLines((m) => new Map(m).set(i, found));
      }
    })();
    return () => {
      alive = false;
    };
  }, [tool, pdf, item.pages]); // eslint-disable-line react-hooks/exhaustive-deps

  // Fonts of the text on the pages, so it is measured and shown right.
  const fontKeys = useMemo(() => [...new Set(objects.flatMap((o) => (o.type === 'text' ? [`${o.font.family}|${!!o.font.bold}|${!!o.font.italic}`] : [])))].join(','), [objects]);
  useEffect(() => {
    let alive = true;
    const specs = fontKeys ? fontKeys.split(',').map((k) => k.split('|')) : [];
    void Promise.all(specs.map(([family, b, i]) => loadFontFace({ family: family as FontFamily, bold: b === 'true', italic: i === 'true' }))).then(() => {
      if (!alive) return;
      // Re-measure now that the real fonts are here.
      setObjects((list) => list.map((o) => (o.type === 'text' ? { ...o, width: measure(o) } : o)));
    }, () => undefined);
    return () => {
      alive = false;
    };
  }, [fontKeys]);

  // ----- helpers -----
  /** The page most in view, and the middle of what is visible of it. */
  const visibleSpot = (): { page: number; x: number; y: number } => {
    const els = [...(pagesEl.current?.querySelectorAll<HTMLElement>('[data-page]') ?? [])];
    let best = { page: 0, area: -1, x: 0, y: 0 };
    const vh = window.innerHeight;
    for (const el of els) {
      const r = el.getBoundingClientRect();
      const top = Math.max(r.top, 0);
      const bottom = Math.min(r.bottom, vh);
      const area = bottom - top;
      if (area > best.area) {
        const i = Number(el.dataset.page);
        best = { page: i, area, x: (r.width / 2) / st.current.z, y: ((top + bottom) / 2 - r.top) / st.current.z };
      }
    }
    return best;
  };

  const addObject = (o: EdObj, select = true) => {
    change((list) => [...list, o]);
    if (select) setSelected(o.id);
  };

  const addImage = (bytes: Uint8Array, type: StoredImage['type']): number => {
    const id = ++imageSeq.current;
    images.current.set(id, { bytes, type, url: URL.createObjectURL(new Blob([bytes as BlobPart], { type })) });
    return id;
  };
  useEffect(() => {
    const map = images.current;
    return () => {
      for (const im of map.values()) URL.revokeObjectURL(im.url);
    };
  }, []);
  const imageUrl = useCallback((id: number) => images.current.get(id)?.url, []);
  const onCanvas = useCallback((i: number, c: HTMLCanvasElement | null) => {
    if (c) canvases.current.set(i, c);
    else canvases.current.delete(i);
  }, []);

  const update = (id: string, patch: (o: EdObj) => EdObj, history = true) => {
    const fn = (list: EdObj[]) => list.map((o) => (o.id === id ? patch(o) : o));
    if (history) change(fn);
    else setObjects(fn);
  };
  const remove = (id: string) => {
    change((list) => list.filter((o) => o.id !== id));
    setSelected(null);
    setEditing(null);
  };
  const duplicate = (id: string) => {
    const o = st.current.objects.find((x) => x.id === id);
    if (!o) return;
    const copy = { ...moveBy(o, 12, 12), id: newId() } as EdObj;
    if (copy.type === 'text') delete copy.cover;
    addObject(copy);
  };

  const insertPicture = async () => {
    const [f] = await pickFiles('image/*', false);
    if (!f) return;
    try {
      const input = await imageInput(f, { upright: true });
      const bmp = await createImageBitmap(new Blob([input.bytes as BlobPart], { type: input.type }));
      const ratio = bmp.height / bmp.width;
      bmp.close();
      const at = visibleSpot();
      const size = item.sizes[at.page];
      const w = Math.min(size.width * 0.5, (bmp.width || 300) * 0.75);
      const h = w * ratio;
      const id = addImage(input.bytes, input.type);
      addObject({ id: newId(), type: 'image', page: at.page, x: Math.max(0, at.x - w / 2), y: Math.max(0, at.y - h / 2), width: w, height: h, image: id });
      setTool('select');
    } catch (e) {
      toast((e as Error).message, { tone: 'error' });
    }
  };

  const placeSignature = async (sig: Signature, role: Role, target?: FieldWidget) => {
    setSign(null);
    const spot = target ? { page: target.page, x: target.rect.x + target.rect.width / 2, y: target.rect.y + target.rect.height / 2 } : visibleSpot();
    let w = role === 'signature' ? 150 : 60;
    let h = w * sig.ratio;
    if (target) {
      // Fit inside the signature field.
      const k = Math.min((target.rect.width * 0.95) / w, (target.rect.height * 0.9) / h);
      w *= k;
      h *= k;
    }
    const x = spot.x - w / 2;
    const y = spot.y - h / 2;
    if (sig.kind === 'ink') {
      addObject({ id: newId(), type: 'ink', page: spot.page, paths: sig.paths.map((p) => p.map((v, i) => (i % 2 ? y + v * w : x + v * w))), stroke: sig.color, strokeWidth: Math.max(0.4, sig.width * w) });
    } else {
      const bytes = new Uint8Array(await (await fetch(sig.dataUrl)).arrayBuffer());
      addObject({ id: newId(), type: 'image', page: spot.page, x, y, width: w, height: h, image: addImage(bytes, 'image/png') });
    }
    setTool('select');
  };

  const addText = (text: string, at = visibleSpot(), edit = false) => {
    const s = st.current.styles.text;
    const o: EdObj = { id: newId(), type: 'text', page: at.page, x: at.x, y: at.y - (s.size * 1.2) / 2, width: 0, text, size: s.size, font: s.font, color: s.color, align: s.align, lineHeight: 1.2 };
    o.width = measure(o);
    if (!edit) o.x = Math.max(0, at.x - o.width / 2);
    addObject(o);
    if (edit) setEditing(o.id);
  };

  // ----- pointer: select, move, resize, create -----
  const onDown = useCallback(
    (e: ReactPointerEvent<HTMLDivElement>, page: number, at: At) => {
      if (e.button !== 0) return;
      const target = e.target as HTMLElement;
      if (target.closest('.pd-field, .pd-ob-edit')) return;
      const { tool: t, objects: list, selected: sel, styles: sty, z: zoom } = st.current;
      const [px, py] = at(e);
      const handle = target.closest('[data-handle]')?.getAttribute('data-handle');
      const objId = target.closest('[data-obj]')?.getAttribute('data-obj');

      // Resize the selected object.
      if (handle && sel) {
        const o0 = list.find((o) => o.id === sel);
        if (!o0) return;
        e.preventDefault();
        const b0 = bboxOf(o0);
        let moved = false;
        dragPointer(e, (ev) => {
          const [x, y] = at(ev);
          if (!moved) {
            moved = true;
            record();
          }
          let next: EdObj;
          if ((o0.type === 'line' || o0.type === 'arrow') && (handle === 'p1' || handle === 'p2')) {
            next = handle === 'p1' ? { ...o0, x1: x, y1: y } : { ...o0, x2: x, y2: y };
          } else {
            let l = b0.x;
            let tp = b0.y;
            let r = b0.x + b0.width;
            let b = b0.y + b0.height;
            if (handle.includes('w')) l = Math.min(x, r - 4);
            if (handle.includes('e')) r = Math.max(x, l + 4);
            if (handle.includes('n')) tp = Math.min(y, b - 4);
            if (handle.includes('s')) b = Math.max(y, tp + 4);
            if (keepsRatio(o0) && handle.length === 2 && b0.width > 0 && b0.height > 0) {
              // Corners keep the shape: the height follows the width.
              const h = ((r - l) * b0.height) / b0.width;
              if (handle.includes('n')) tp = b - h;
              else b = tp + h;
            }
            next = fit(o0, b0, { x: l, y: tp, width: r - l, height: b - tp });
          }
          setObjects((cur) => cur.map((o) => (o.id === o0.id ? next : o)));
        });
        return;
      }

      // Pick and move an object (text can also be picked with the text tool).
      const hit = objId ? list.find((o) => o.id === objId) : undefined;
      if (hit && (t === 'select' || (t === 'text' && hit.type === 'text'))) {
        e.preventDefault();
        const wasSelected = sel === hit.id;
        setSelected(hit.id);
        const b0 = bboxOf(hit);
        let moved = false;
        dragPointer(
          e,
          (ev) => {
            const [x, y] = at(ev);
            const dx = x - px;
            const dy = y - py;
            if (!moved && Math.hypot(dx, dy) * zoom < 4) return;
            if (!moved) {
              moved = true;
              record();
            }
            setObjects((cur) => cur.map((o) => (o.id === hit.id ? fit(hit, b0, { ...b0, x: b0.x + dx, y: b0.y + dy }) : o)));
          },
          () => {
            // A second click on text starts typing in it.
            if (!moved && hit.type === 'text' && (wasSelected || t === 'text')) {
              record();
              setEditing(hit.id);
            }
          },
        );
        return;
      }

      setSelected(null);
      if (t === 'select') return;
      e.preventDefault();

      if (t === 'text') {
        addText('', { page, x: px, y: py }, true);
        return;
      }

      if (t === 'edit-text') {
        const run = target.closest('[data-run]')?.getAttribute('data-run');
        const line = run !== null && run !== undefined ? lines.get(page)?.[Number(run)] : undefined;
        if (!line) {
          toast('Click on a line of text to change it.', { duration: 2000 });
          return;
        }
        const size = Math.round(line.size * 10) / 10;
        const { ink, paper } = sampleColors(canvases.current.get(page), item.sizes[page], line);
        const font = { family: line.family, bold: line.bold, italic: line.italic };
        const o: EdObj = {
          id: newId(),
          type: 'text',
          page,
          x: line.x,
          y: line.baseline - baselineOffset(line.family, size, 1.2, 0),
          width: line.width,
          text: line.text,
          size,
          font,
          color: ink,
          align: 'left',
          lineHeight: 1.2,
          cover: { x: line.x - 1, y: line.y - 1, width: line.width + 2, height: line.height + 2, color: paper },
        };
        addObject(o);
        setEditing(o.id);
        return;
      }

      const id = newId();
      if (t === 'draw') {
        const pts = [px, py];
        const base = { id, type: 'ink' as const, page, stroke: sty.draw.color, strokeWidth: sty.draw.width };
        setDraft({ ...base, paths: [pts] });
        dragPointer(
          e,
          (ev) => {
            const events = (ev as PointerEvent).getCoalescedEvents?.() ?? [ev];
            for (const c of events) pts.push(...at(c));
            setDraft({ ...base, paths: [[...pts]] });
          },
          () => {
            setDraft(null);
            if (pts.length === 2) pts.push(px + 0.1, py);
            addObject({ ...base, paths: [pts] }, false);
          },
        );
        return;
      }

      if (t === 'line' || t === 'arrow') {
        const base = { id, type: t, page, stroke: sty.shape.stroke, strokeWidth: sty.shape.width, x1: px, y1: py };
        let last: EdObj | null = null;
        dragPointer(
          e,
          (ev) => {
            const [x, y] = at(ev);
            last = { ...base, x2: x, y2: y };
            setDraft(last);
          },
          () => {
            setDraft(null);
            if (last && last.type !== 'text' && 'x2' in last && Math.hypot(last.x2 - px, last.y2 - py) > 4) {
              addObject(last);
              setTool('select');
            }
          },
        );
        return;
      }

      // Boxes: rectangle, ellipse, highlight, white-out.
      const kind = t === 'ellipse' ? 'ellipse' : 'rect';
      const look =
        t === 'highlight'
          ? { fill: sty.highlight.color, stroke: null, strokeWidth: 0, blend: 'multiply' as const }
          : t === 'whiteout'
            ? { fill: [1, 1, 1] as RGB, stroke: null, strokeWidth: 0 }
            : { fill: sty.shape.fill, stroke: sty.shape.stroke, strokeWidth: sty.shape.width };
      let last: EdObj | null = null;
      dragPointer(
        e,
        (ev) => {
          const [x, y] = at(ev);
          last = { id, type: kind, page, x: Math.min(px, x), y: Math.min(py, y), width: Math.abs(x - px), height: Math.abs(y - py), ...look };
          setDraft(last);
        },
        () => {
          setDraft(null);
          if (last && (last.type === 'rect' || last.type === 'ellipse') && last.width > 3 && last.height > 3) {
            addObject(last, t !== 'highlight');
            if (t !== 'highlight') setTool('select');
          }
        },
      );
    },
    [lines, item.sizes, record], // eslint-disable-line react-hooks/exhaustive-deps
  );

  const onDouble = useCallback(
    (id: string) => {
      const o = st.current.objects.find((x) => x.id === id);
      if (o?.type === 'text') {
        record();
        setSelected(id);
        setEditing(id);
      }
    },
    [record],
  );
  const onText = useCallback((id: string, text: string) => {
    setObjects((list) => list.map((o) => (o.id === id && o.type === 'text' ? { ...o, text, width: measure(o, text) } : o)));
  }, []);
  const onTextDone = useCallback((id: string) => {
    setEditing((cur) => (cur === id ? null : cur));
    // Empty new text goes away; emptied existing text keeps its cover (the old text stays hidden).
    setObjects((list) => list.filter((o) => !(o.id === id && o.type === 'text' && !o.text.trim() && !o.cover)));
    setTool((t) => (t === 'text' ? 'select' : t));
  }, []);
  const onValue = useCallback((name: string, v: FieldValue) => setValues((cur) => ({ ...cur, [name]: v })), []);
  const onSignField = useCallback((f: FieldWidget) => setSign({ role: 'signature', target: f }), []);

  // ----- keyboard -----
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t?.closest('input, textarea, select, [contenteditable="true"]') || document.querySelector('dialog[open]')) return;
      const { selected: sel, objects: list } = st.current;
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();
      if (mod && key === 'z') {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
      } else if (mod && key === 'y') {
        e.preventDefault();
        redo();
      } else if (mod && key === 'd' && sel) {
        e.preventDefault();
        duplicate(sel);
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && sel) {
        e.preventDefault();
        remove(sel);
      } else if (e.key === 'Escape') {
        setSelected(null);
        setTool('select');
      } else if (e.key.startsWith('Arrow') && sel) {
        e.preventDefault();
        const step = e.shiftKey ? 10 : 1;
        const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key] ?? [0, 0];
        const o = list.find((x) => x.id === sel);
        if (o) update(sel, () => moveBy(o, d[0], d[1]));
      } else if (!mod && !e.altKey && mode !== 'form' && SHORTCUTS[key]) {
        setTool(SHORTCUTS[key]);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }); // Re-bound each render: it uses the latest helpers.

  // Sign PDF starts with making (or choosing) a signature.
  const opened = useRef(false);
  useEffect(() => {
    if (mode === 'sign' && !opened.current) {
      opened.current = true;
      setSign({ role: 'signature' });
    }
  }, [mode]);

  // ----- save -----
  const save = () =>
    job.start('Saving', async ({ progress, signal }) => {
      setEditing(null);
      setSelected(null);
      const list = st.current.objects;
      // Text widths with the real fonts (they matter for centred and right-aligned lines).
      await Promise.all(list.filter((o) => o.type === 'text').map((o) => loadFontFace((o as Extract<EdObj, { type: 'text' }>).font)));
      const measured = list.map((o) => (o.type === 'text' ? { ...o, width: measure(o) } : o));
      const used = [...new Set(measured.flatMap((o) => (o.type === 'image' ? [o.image] : [])))];
      const index = new Map(used.map((id, i) => [id, i]));
      const imgs = used.map((id) => {
        const im = images.current.get(id)!;
        return { bytes: im.bytes.slice(), type: im.type };
      });
      const form = changedFields.length || flatten ? { values: Object.fromEntries(changedFields.map((k) => [k, values[k]])), flatten } : undefined;
      const r = await runJob({ op: 'edit', source: await sourceOf(item), objects: forEngine(measured, index), images: imgs, form }, { onProgress: progress, signal });
      if (r.failedFields?.length) toast(`${plural(r.failedFields.length, 'field')} couldn't be filled: ${r.failedFields.slice(0, 3).join(', ')}`, { tone: 'error' });
      return pdfFile(r.pdfs![0], outName(item.name, mode === 'sign' ? 'signed' : mode === 'form' ? 'filled' : 'edited'));
    });

  if (job.result) {
    return (
      <ResultPanel
        files={[job.result]}
        from={page.path}
        summary={mode === 'sign' ? 'Signed. The signature is part of the page now.' : mode === 'form' ? (flatten ? 'Filled in and locked.' : 'Filled in. The fields can still be changed.') : 'Your changes are saved in the PDF.'}
        onBack={job.clear}
      />
    );
  }

  const sel = objects.find((o) => o.id === selected) ?? null;
  const noFields = mode === 'form' && fields !== null && fields.length === 0;
  // Shapes show only their icon (with a tooltip), so the bar fits on laptop screens.
  const toolButton = (id: Tool, icon: ReactNode, label: string, key?: string, compact?: boolean) => (
    <Button key={id} size="sm" variant={tool === id ? 'primary' : 'ghost'} icon={icon} aria-pressed={tool === id} aria-label={label} title={key ? `${label} (${key})` : label} onClick={() => setTool(id)} className={compact ? 'pd-ed-tool pd-ed-compact' : 'pd-ed-tool'}>
      <span>{label}</span>
    </Button>
  );

  return (
    <div className={`pd-work pd-editor pd-editor-${mode}`}>
      <DocBar item={item} disabled={job.running} />
      <div className="pd-ed-bar" role="toolbar" aria-label="Editing tools">
        <div className="pd-ed-tools">
          {mode === 'edit' && (
            <>
              {toolButton('select', <MousePointer2 />, 'Select', 'V')}
              {toolButton('text', <Type />, 'Add text', 'T')}
              {toolButton('edit-text', <TextCursorInput />, 'Edit text', 'E')}
              {toolButton('draw', <Pencil />, 'Draw', 'D')}
              {toolButton('highlight', <Highlighter />, 'Highlight', 'H')}
              {toolButton('whiteout', <Eraser />, 'White-out', 'W')}
              {toolButton('rect', <Square />, 'Box', 'R', true)}
              {toolButton('ellipse', <Circle />, 'Circle', 'O', true)}
              {toolButton('line', <Minus />, 'Line', 'L', true)}
              {toolButton('arrow', <ArrowUpRight />, 'Arrow', 'A', true)}
              <Button size="sm" variant="ghost" icon={<ImagePlus />} title="Add a picture" onClick={() => void insertPicture()} className="pd-ed-tool">
                <span>Picture</span>
              </Button>
              <Button size="sm" variant="ghost" icon={<SignatureIcon />} title="Add your signature" onClick={() => setSign({ role: 'signature' })} className="pd-ed-tool">
                <span>Sign</span>
              </Button>
            </>
          )}
          {mode === 'sign' && (
            <>
              <Button size="sm" variant="primary" icon={<SignatureIcon />} onClick={() => setSign({ role: 'signature' })} className="pd-ed-tool">
                <span>Signature</span>
              </Button>
              <Button size="sm" variant="ghost" icon={<SignatureIcon />} onClick={() => setSign({ role: 'initials' })} className="pd-ed-tool">
                <span>Initials</span>
              </Button>
              <Button size="sm" variant="ghost" icon={<CalendarDays />} onClick={() => addText(new Date().toLocaleDateString())} className="pd-ed-tool">
                <span>Date</span>
              </Button>
              {toolButton('text', <Type />, 'Text', 'T')}
              <Button size="sm" variant="ghost" icon={<Check />} title="Check mark" onClick={() => {
                const at = visibleSpot();
                addObject(markInk('check', at.page, at.x - 8, at.y - 8, 16, [0, 0, 0]));
              }} className="pd-ed-tool">
                <span>Check</span>
              </Button>
              <Button size="sm" variant="ghost" icon={<X />} title="Cross" onClick={() => {
                const at = visibleSpot();
                addObject(markInk('cross', at.page, at.x - 8, at.y - 8, 16, [0, 0, 0]));
              }} className="pd-ed-tool">
                <span>Cross</span>
              </Button>
              {toolButton('select', <MousePointer2 />, 'Move', 'V')}
              {toolButton('draw', <Pencil />, 'Draw', 'D')}
            </>
          )}
          {mode === 'form' && fields && fields.length > 0 && (
            <>
              <span className="fl-dim">{plural(new Set(fields.filter((f) => f.kind !== 'signature').map((f) => f.name)).size, 'field')} to fill in</span>
              <Switch checked={flatten} onChange={setFlatten} label="Lock the answers" hint="Flatten: the fields become part of the page." />
            </>
          )}
        </div>
        <div className="pd-ed-right">
          {mode !== 'form' && (
            <>
              <Button size="sm" variant="ghost" iconOnly icon={<Undo2 />} title="Undo (Ctrl+Z)" disabled={!past.current.length} onClick={undo} />
              <Button size="sm" variant="ghost" iconOnly icon={<Redo2 />} title="Redo (Ctrl+Shift+Z)" disabled={!future.current.length} onClick={redo} />
            </>
          )}
          <Button size="sm" variant="ghost" iconOnly icon={<ZoomOut />} title="Zoom out" onClick={() => setZ((v) => [...ZOOMS].reverse().find((s) => s < v - 0.01) ?? v)} />
          <span className="pd-ed-zoom fl-num">{Math.round(z * 100)}%</span>
          <Button size="sm" variant="ghost" iconOnly icon={<ZoomIn />} title="Zoom in" onClick={() => setZ((v) => ZOOMS.find((s) => s > v + 0.01) ?? v)} />
          <Button size="sm" variant="primary" icon={<Download />} disabled={job.running || (!dirty && !flatten)} onClick={() => void save()}>
            Save
          </Button>
        </div>
      </div>
      {mode !== 'form' && <PropsBar sel={sel} tool={tool} styles={styles} setStyles={setStyles} update={update} remove={remove} duplicate={duplicate} />}

      {noFields && (
        <Notice title="This PDF has no fields to fill in" action={<a {...linkTo('edit-pdf')}>Type on it in the PDF Editor</a>}>
          Its form, if it has one, is part of the page. The PDF Editor lets you type anywhere on it, tick boxes and sign.
        </Notice>
      )}
      {mode === 'form' && fields === null && (
        <div className="pd-loading">
          <Spinner label="Finding the fields" />
        </div>
      )}
      {mode === 'sign' && !objects.length && <p className="fl-hint pd-ed-hint">Make your signature, then drag it where it belongs. Signature fields in the PDF show “Sign here”: click one to sign in it.</p>}
      {mode === 'edit' && tool === 'edit-text' && <p className="fl-hint pd-ed-hint">Click a line of text to change it. The new text covers the old one.</p>}

      {job.error && <JobError message={job.error} />}
      {job.running && <JobProgress value={job.progress} label={job.label} onCancel={job.cancel} />}

      <div className="pd-ed-pages" ref={pagesEl}>
        {Array.from({ length: item.pages }, (_, i) => (
          <PageLayer
            key={i}
            pdf={pdf}
            index={i}
            size={item.sizes[i] ?? { width: 612, height: 792 }}
            z={z}
            tool={mode === 'form' ? 'select' : tool}
            objects={objectsByPage.get(i) ?? EMPTY}
            draft={draft && draft.page === i ? draft : null}
            selected={selected}
            editing={editing}
            imageUrl={imageUrl}
            lines={tool === 'edit-text' ? (lines.get(i) ?? EMPTY_LINES) : null}
            fields={fieldsByPage.get(i) ?? EMPTY_FIELDS}
            values={values}
            onValue={onValue}
            onSignField={onSignField}
            onDown={onDown}
            onDouble={onDouble}
            onText={onText}
            onTextDone={onTextDone}
            onCanvas={onCanvas}
          />
        ))}
      </div>

      {sign && <SignatureDialog open role={sign.role} onClose={() => setSign(null)} onPick={(s) => void placeSignature(s, sign.role, sign.target)} />}
    </div>
  );
}

const EMPTY: EdObj[] = [];
const EMPTY_LINES: TextLine[] = [];
const EMPTY_FIELDS: FieldWidget[] = [];

/** Settings of the selected object, or of the next one the current tool makes. */
function PropsBar({ sel, tool, styles, setStyles, update, remove, duplicate }: { sel: EdObj | null; tool: Tool; styles: Styles; setStyles: (s: Styles) => void; update: (id: string, p: (o: EdObj) => EdObj) => void; remove: (id: string) => void; duplicate: (id: string) => void }) {
  const kind = sel ? (sel.type === 'rect' && sel.blend === 'multiply' ? 'highlight' : sel.type) : tool;
  const set = <K extends keyof Styles>(k: K, v: Partial<Styles[K]>) => setStyles({ ...styles, [k]: { ...styles[k], ...v } });
  const swatches = (value: RGB, onPick: (c: RGB) => void, label: string) => (
    <span className="pd-swatches" role="group" aria-label={label}>
      {SWATCHES.map((c) => (
        <button key={c.join()} type="button" className="pd-swatch" style={{ background: rgbToHex(c) }} aria-label={rgbToHex(c)} aria-pressed={rgbToHex(c) === rgbToHex(value)} onClick={() => onPick(c)} />
      ))}
      <input type="color" className="pd-color" value={rgbToHex(value)} onChange={(e) => onPick(hexToRgb(e.target.value))} aria-label={`${label}: other`} title="Other colour" />
    </span>
  );

  let body: ReactNode = null;
  if (kind === 'text' || kind === 'edit-text') {
    const t = sel?.type === 'text' ? sel : null;
    const s = t ? { font: t.font, size: t.size, color: t.color, align: t.align } : styles.text;
    const apply = (v: Partial<Styles['text']>) => {
      set('text', v);
      if (t) update(t.id, (o) => (o.type === 'text' ? { ...o, ...v, width: measure({ ...o, ...v }) } : o));
    };
    body = (
      <>
        <Select<FontFamily> label="Font" value={s.font.family} onChange={(family) => apply({ font: { ...s.font, family } })} options={FAMILIES} />
        <input className="fl-input pd-num-input" type="number" min={4} max={200} step={1} value={Math.round(s.size * 10) / 10} aria-label="Text size" title="Text size (points)" onChange={(e) => apply({ size: Math.max(2, Number(e.target.value) || s.size) })} />
        <Button size="sm" variant={s.font.bold ? 'primary' : 'ghost'} iconOnly icon={<Bold />} title="Bold" aria-pressed={!!s.font.bold} onClick={() => apply({ font: { ...s.font, bold: !s.font.bold } })} />
        <Button size="sm" variant={s.font.italic ? 'primary' : 'ghost'} iconOnly icon={<Italic />} title="Italic" aria-pressed={!!s.font.italic} onClick={() => apply({ font: { ...s.font, italic: !s.font.italic } })} />
        <Button size="sm" variant={s.align === 'left' ? 'primary' : 'ghost'} iconOnly icon={<AlignLeft />} title="Align left" onClick={() => apply({ align: 'left' })} />
        <Button size="sm" variant={s.align === 'center' ? 'primary' : 'ghost'} iconOnly icon={<AlignCenter />} title="Centre" onClick={() => apply({ align: 'center' })} />
        <Button size="sm" variant={s.align === 'right' ? 'primary' : 'ghost'} iconOnly icon={<AlignRight />} title="Align right" onClick={() => apply({ align: 'right' })} />
        {swatches(s.color, (color) => apply({ color }), 'Text colour')}
      </>
    );
  } else if (kind === 'draw' || kind === 'ink') {
    const o = sel?.type === 'ink' ? sel : null;
    const s = o ? { color: o.stroke, width: o.strokeWidth } : styles.draw;
    const apply = (v: Partial<Styles['draw']>) => {
      set('draw', v);
      if (o) update(o.id, (x) => (x.type === 'ink' ? { ...x, stroke: v.color ?? x.stroke, strokeWidth: v.width ?? x.strokeWidth } : x));
    };
    body = (
      <>
        {swatches(s.color, (color) => apply({ color }), 'Pen colour')}
        <label className="pd-inline">
          <span className="fl-dim">Width</span>
          <input type="range" className="fl-range" min={0.5} max={12} step={0.5} value={s.width} onChange={(e) => apply({ width: Number(e.target.value) })} aria-label="Pen width" />
        </label>
      </>
    );
  } else if (kind === 'highlight') {
    const o = sel?.type === 'rect' ? sel : null;
    const color = o?.fill ?? styles.highlight.color;
    body = swatches(
      color,
      (c) => {
        set('highlight', { color: c });
        if (o) update(o.id, (x) => (x.type === 'rect' ? { ...x, fill: c } : x));
      },
      'Highlight colour',
    );
  } else if (kind === 'rect' || kind === 'ellipse' || kind === 'line' || kind === 'arrow') {
    const o = sel && (sel.type === 'rect' || sel.type === 'ellipse' || sel.type === 'line' || sel.type === 'arrow') ? sel : null;
    const s = o ? { stroke: o.stroke ?? styles.shape.stroke, fill: 'fill' in o ? o.fill : null, width: o.strokeWidth } : styles.shape;
    const apply = (v: Partial<Styles['shape']>) => {
      set('shape', v);
      if (o) update(o.id, (x) => (x.type === 'rect' || x.type === 'ellipse' ? { ...x, stroke: v.stroke ?? x.stroke, fill: v.fill !== undefined ? v.fill : x.fill, strokeWidth: v.width ?? x.strokeWidth } : x.type === 'line' || x.type === 'arrow' ? { ...x, stroke: v.stroke ?? x.stroke, strokeWidth: v.width ?? x.strokeWidth } : x));
    };
    const filled = kind === 'rect' || kind === 'ellipse';
    body = (
      <>
        {swatches(s.stroke, (stroke) => apply({ stroke }), 'Line colour')}
        {filled && (
          <label className="pd-inline">
            <input type="checkbox" checked={!!s.fill} onChange={(e) => apply({ fill: e.target.checked ? (s.fill ?? [1, 0.95, 0.6]) : null })} /> Fill
            {s.fill && <input type="color" className="pd-color" value={rgbToHex(s.fill)} onChange={(e) => apply({ fill: hexToRgb(e.target.value) })} aria-label="Fill colour" />}
          </label>
        )}
        <label className="pd-inline">
          <span className="fl-dim">Width</span>
          <input type="range" className="fl-range" min={0.5} max={12} step={0.5} value={s.width} onChange={(e) => apply({ width: Number(e.target.value) })} aria-label="Line width" />
        </label>
      </>
    );
  } else if (kind === 'image' && sel) {
    body = (
      <label className="pd-inline">
        <span className="fl-dim">Opacity</span>
        <input type="range" className="fl-range" min={0.1} max={1} step={0.05} value={sel.opacity ?? 1} onChange={(e) => update(sel.id, (o) => ({ ...o, opacity: Number(e.target.value) }))} aria-label="Opacity" />
      </label>
    );
  }
  if (!body && !sel) return null;
  return (
    <div className="pd-ed-props" aria-label="Settings">
      {body}
      {sel && (
        <span className="pd-ed-props-end">
          <Button size="sm" variant="ghost" iconOnly icon={<Copy />} title="Duplicate (Ctrl+D)" onClick={() => duplicate(sel.id)} />
          <Button size="sm" variant="ghost" iconOnly icon={<Trash2 />} title="Delete (Del)" onClick={() => remove(sel.id)} />
        </span>
      )}
    </div>
  );
}
