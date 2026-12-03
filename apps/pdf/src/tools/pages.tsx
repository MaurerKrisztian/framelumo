/**
 * Organize, Rotate, Delete pages and Extract pages: one page grid, four ways to use it.
 */
import { useEffect, useRef, useState } from 'react';
import { CheckSquare, Copy, Download, FilePlus2, FileX2, FlipVertical2, Plus, Redo2, RotateCcw, RotateCw, Square, Trash2, Undo2, ZoomIn, ZoomOut } from 'lucide-react';
import { Button, Field, Notice, Range, Segmented, pickFiles, useHotkey } from '@framelumo/ui';
import type { PageSpec } from '../engine/assemble';
import { formatRanges, parseRanges } from '../engine/ranges';
import { runJob } from '../lib/jobs';
import { DocBar, FileGate, PasswordPrompt, SinglePdf } from '../components/files';
import { JobError, JobProgress, useJob } from '../components/job';
import { PageGrid, pagesOf, type GridPage } from '../components/PageGrid';
import { outName, pdfFile, ResultPanel } from '../components/Result';
import { ACCEPT_ALL, ToolHero, openFiles } from '../components/ToolLayout';
import { useWorkspace, type PdfItem, type WorkItem } from '../state/workspace';
import type { PageInfo } from '../pages';
import { plural, sourceOf, useGridSources } from './common';

export type Mode = 'organize' | 'rotate' | 'delete' | 'extract';

let blankCount = 0;

/** Pages of every ready file, in workspace order. */
function initialPages(items: WorkItem[]): GridPage[] {
  return items.filter((x) => x.status === 'ready').flatMap((x) => pagesOf(x.id, x.pages));
}

function useHistory<T>(initial: T) {
  const [state, setState] = useState({ past: [] as T[], present: initial, future: [] as T[] });
  return {
    value: state.present,
    set: (v: T | ((prev: T) => T)) =>
      setState((s) => {
        const next = typeof v === 'function' ? (v as (p: T) => T)(s.present) : v;
        return next === s.present ? s : { past: [...s.past.slice(-50), s.present], present: next, future: [] };
      }),
    /** Changes without an undo step (e.g. files added). */
    replace: (v: T | ((prev: T) => T)) => setState((s) => ({ ...s, present: typeof v === 'function' ? (v as (p: T) => T)(s.present) : v })),
    undo: () => setState((s) => (s.past.length ? { past: s.past.slice(0, -1), present: s.past[s.past.length - 1], future: [s.present, ...s.future] } : s)),
    redo: () => setState((s) => (s.future.length ? { past: [...s.past, s.present], present: s.future[0], future: s.future.slice(1) } : s)),
    canUndo: state.past.length > 0,
    canRedo: state.future.length > 0,
  };
}

/** Organize PDF: every open file's pages, rearranged freely into one PDF. */
export function OrganizeTool({ page }: { page: PageInfo }) {
  const items = useWorkspace();
  if (!items.length) {
    return (
      <>
        <ToolHero page={page} />
        <FileGate page={page} multiple title="Drop a PDF to organize" />
      </>
    );
  }
  return <PagesEditor page={page} mode="organize" items={items} />;
}

/** Rotate, Delete and Extract work on one PDF. */
export function SinglePagesTool({ page, mode }: { page: PageInfo; mode: Exclude<Mode, 'organize'> }) {
  return (
    <SinglePdf page={page} hero={<ToolHero page={page} />}>
      {(item) => <PagesEditor key={item.id} page={page} mode={mode} items={[item]} />}
    </SinglePdf>
  );
}

function PagesEditor({ page, mode, items }: { page: PageInfo; mode: Mode; items: WorkItem[] }) {
  const history = useHistory<GridPage[]>(initialPages(items));
  const pages = history.value;
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [size, setSize] = useState(150);
  const [range, setRange] = useState('');
  const [split, setSplit] = useState<'one' | 'each'>('one');
  const job = useJob<File[]>();
  const sources = useGridSources(items);
  const known = useRef(new Set(items.filter((x) => x.status === 'ready').map((x) => x.id)));
  const single = mode !== 'organize' ? (items[0] as PdfItem) : null;

  // Files added (or unlocked) while organizing: their pages go at the end. Removed files: gone.
  useEffect(() => {
    const ready = items.filter((x) => x.status === 'ready');
    const added = ready.filter((x) => !known.current.has(x.id));
    const ids = new Set(items.map((x) => x.id));
    for (const x of added) known.current.add(x.id);
    if (added.length || pages.some((p) => !p.blank && !ids.has(p.src))) {
      history.replace((cur) => [...cur.filter((p) => p.blank || ids.has(p.src)), ...added.flatMap((x) => pagesOf(x.id, x.pages))]);
    }
  }, [items]); // eslint-disable-line react-hooks/exhaustive-deps

  useHotkey('z', () => history.undo(), { mod: true, shift: false, enabled: mode === 'organize' || mode === 'rotate' });
  useHotkey('z', () => history.redo(), { mod: true, shift: true, enabled: mode === 'organize' || mode === 'rotate' });
  // Organize: Delete removes the selected pages, Ctrl+D duplicates them. Everywhere: Ctrl+A selects all.
  const dropSelected = () => {
    if (selected.size) remove(targets(false));
  };
  useHotkey('Delete', dropSelected, { enabled: mode === 'organize' });
  useHotkey('Backspace', dropSelected, { enabled: mode === 'organize' });
  useHotkey(
    'd',
    (e) => {
      if (!selected.size) return;
      e.preventDefault();
      duplicate(targets(false));
    },
    { mod: true, enabled: mode === 'organize' },
  );
  useHotkey(
    'a',
    (e) => {
      e.preventDefault();
      setSelected(new Set(pages.map((p) => p.key)));
    },
    { mod: true },
  );
  useHotkey('Escape', () => setSelected(new Set()), { enabled: selected.size > 0 });

  const sel = (p: GridPage) => selected.has(p.key);
  const targets = (fallbackAll: boolean) => (selected.size ? pages.filter(sel) : fallbackAll ? pages : []);
  const turn = (by: number, list: GridPage[]) => {
    const keys = new Set(list.map((p) => p.key));
    history.set(pages.map((p) => (keys.has(p.key) ? { ...p, rotate: (p.rotate + by + 360) % 360 } : p)));
  };
  const remove = (list: GridPage[]) => {
    const keys = new Set(list.map((p) => p.key));
    history.set(pages.filter((p) => !keys.has(p.key)));
    setSelected(new Set());
  };
  const duplicate = (list: GridPage[]) => {
    const keys = new Set(list.map((p) => p.key));
    history.set(pages.flatMap((p) => (keys.has(p.key) ? [p, { ...p, key: `${p.key}~${Math.random().toString(36).slice(2, 7)}` }] : [p])));
  };
  const blankAfter = (i: number) => {
    const ref = pages[i] ?? pages[pages.length - 1];
    const src = ref && items.find((x) => x.id === ref.src);
    const dims = src?.sizes[ref?.index ?? 0] ?? { width: 595.28, height: 841.89 };
    const blank: GridPage = { key: `blank-${++blankCount}`, src: '', index: 0, rotate: 0, blank: { width: dims.width, height: dims.height } };
    history.set([...pages.slice(0, i + 1), blank, ...pages.slice(i + 1)]);
  };

  // Delete and Extract: the pages chosen, also typed as ranges.
  const applyRange = (text: string) => {
    setRange(text);
    const list = parseRanges(text, pages.length);
    if (list) setSelected(new Set(list.map((i) => pages[i].key)));
  };
  useEffect(() => {
    if (mode !== 'delete' && mode !== 'extract') return;
    const typed = parseRanges(range, pages.length);
    const now = formatRanges(pages.flatMap((p, i) => (selected.has(p.key) ? [i] : [])));
    if (!typed || formatRanges(typed) !== now) setRange(now);
  }, [selected]); // eslint-disable-line react-hooks/exhaustive-deps

  const kept = mode === 'delete' ? pages.filter((p) => !sel(p)) : mode === 'extract' ? pages.filter(sel) : pages;
  const changed = mode === 'rotate' ? pages.some((p) => p.rotate) : mode === 'organize' ? true : selected.size > 0;

  const save = () =>
    job.start(mode === 'extract' ? 'Extracting' : 'Saving', async ({ progress, signal }) => {
      const order = items.filter((x) => x.status === 'ready');
      const index = new Map(order.map((x, i) => [x.id, i]));
      const srcs = await Promise.all(order.map((x) => sourceOf(x, { size: 'a4', orientation: 'auto', margin: 24 })));
      const spec = (p: GridPage): PageSpec => (p.blank ? { blank: p.blank, rotate: p.rotate } : { src: index.get(p.src)!, page: p.index, rotate: p.rotate });
      const base = order[0]?.name ?? 'document.pdf';
      if (mode === 'extract' && split === 'each') {
        const { pdfs } = await runJob({ op: 'assemble', sources: srcs, outputs: kept.map((p) => [spec(p)]) }, { onProgress: progress, signal });
        return pdfs!.map((b, i) => pdfFile(b, outName(base, `page-${kept[i].index + 1}`)));
      }
      const { pdfs } = await runJob({ op: 'assemble', sources: srcs, outputs: [kept.map(spec)] }, { onProgress: progress, signal });
      const suffix = { organize: 'organized', rotate: 'rotated', delete: 'edited', extract: 'extract' }[mode];
      return [pdfFile(pdfs![0], outName(base, suffix))];
    });

  if (job.result) {
    const summary =
      mode === 'delete'
        ? `${plural(selected.size, 'page')} removed, ${plural(kept.length, 'page')} left.`
        : mode === 'extract'
          ? `${plural(kept.length, 'page')} extracted.`
          : `${plural(kept.length, 'page')}.`;
    return <ResultPanel files={job.result} from={page.path} summary={summary} zipName={outName(items[0]?.name ?? 'pages', 'pages', '').replace(/\.$/, '')} onBack={job.clear} />;
  }

  const locked = items.filter((x): x is PdfItem => x.kind === 'pdf' && x.status === 'locked');
  const hint = {
    organize: 'Drag pages to reorder them. Select several with Shift or Ctrl/⌘ to move, turn or delete them together (Delete key, Ctrl/⌘+Z to undo).',
    rotate: 'Turn single pages with their buttons, or select pages and turn them all at once.',
    delete: 'Click the pages to remove, or type their numbers.',
    extract: 'Click the pages to copy into a new PDF, or type their numbers.',
  }[mode];

  return (
    <div className="pd-work">
      {single && <DocBar item={single} disabled={job.running} />}
      <div className="pd-toolbar" role="toolbar" aria-label="Page actions">
        {(mode === 'organize' || mode === 'rotate') && (
          <>
            <Button size="sm" icon={<RotateCcw />} onClick={() => turn(-90, targets(true))} title={selected.size ? 'Turn the selected pages left' : 'Turn every page left'}>
              {selected.size ? 'Left' : 'All left'}
            </Button>
            <Button size="sm" icon={<RotateCw />} onClick={() => turn(90, targets(true))} title={selected.size ? 'Turn the selected pages right' : 'Turn every page right'}>
              {selected.size ? 'Right' : 'All right'}
            </Button>
          </>
        )}
        {mode === 'organize' && (
          <>
            <Button size="sm" icon={<Trash2 />} disabled={!selected.size} onClick={() => remove(targets(false))}>
              Delete
            </Button>
            <Button size="sm" icon={<Copy />} disabled={!selected.size} onClick={() => duplicate(targets(false))}>
              Duplicate
            </Button>
            <Button size="sm" icon={<FilePlus2 />} onClick={() => blankAfter(selected.size ? pages.findIndex((p) => p.key === [...selected].pop()) : pages.length - 1)}>
              Blank page
            </Button>
            <Button size="sm" icon={<FlipVertical2 />} onClick={() => history.set([...pages].reverse())} title="Reverse the page order">
              Reverse
            </Button>
          </>
        )}
        {(mode === 'delete' || mode === 'extract') && (
          <label className="pd-range-input">
            <span>{mode === 'delete' ? 'Pages to remove' : 'Pages to extract'}</span>
            <input className="fl-input" value={range} placeholder="e.g. 1-3, 7" onChange={(e) => applyRange(e.target.value)} aria-invalid={!!range.trim() && !parseRanges(range, pages.length)} />
          </label>
        )}
        <Button size="sm" variant="ghost" icon={selected.size === pages.length ? <Square /> : <CheckSquare />} onClick={() => setSelected(selected.size === pages.length ? new Set() : new Set(pages.map((p) => p.key)))}>
          {selected.size === pages.length ? 'Select none' : 'Select all'}
        </Button>
        <span className="pd-push" />
        {(mode === 'organize' || mode === 'rotate') && (
          <>
            <Button size="sm" variant="ghost" iconOnly icon={<Undo2 />} title="Undo (Ctrl+Z)" disabled={!history.canUndo} onClick={history.undo} />
            <Button size="sm" variant="ghost" iconOnly icon={<Redo2 />} title="Redo (Ctrl+Shift+Z)" disabled={!history.canRedo} onClick={history.redo} />
          </>
        )}
        <span className="pd-zoom">
          <ZoomOut aria-hidden="true" />
          <Range value={size} min={90} max={280} step={10} onChange={setSize} label="Thumbnail size" />
          <ZoomIn aria-hidden="true" />
        </span>
        {mode === 'organize' && (
          <Button size="sm" icon={<Plus />} onClick={() => void pickFiles(ACCEPT_ALL, true).then((f) => f.length && openFiles(f))}>
            Add files
          </Button>
        )}
      </div>
      <p className="fl-hint pd-grid-hint">{hint}</p>

      {locked.map((x) => (
        <PasswordPrompt key={x.id} item={x} />
      ))}

      <PageGrid
        pages={pages}
        sources={sources}
        size={size}
        selected={selected}
        onSelect={setSelected}
        onReorder={mode === 'organize' ? history.set : undefined}
        showSource={mode === 'organize' && items.length > 1}
        pageClass={(p) => (mode === 'delete' && sel(p) ? 'is-deleted' : mode === 'extract' && selected.size && !sel(p) ? 'is-muted' : undefined)}
        actions={(p, i) =>
          mode === 'organize' ? (
            <>
              <Button size="sm" variant="secondary" iconOnly icon={<RotateCcw />} title="Turn left" onClick={() => turn(-90, [p])} />
              <Button size="sm" variant="secondary" iconOnly icon={<RotateCw />} title="Turn right" onClick={() => turn(90, [p])} />
              <Button size="sm" variant="secondary" iconOnly icon={<Copy />} title="Duplicate" onClick={() => duplicate([p])} />
              <Button size="sm" variant="secondary" iconOnly icon={<FilePlus2 />} title="Blank page after this one" onClick={() => blankAfter(i)} />
              <Button size="sm" variant="secondary" iconOnly icon={<Trash2 />} title="Delete" onClick={() => remove([p])} />
            </>
          ) : mode === 'rotate' ? (
            <>
              <Button size="sm" variant="secondary" iconOnly icon={<RotateCcw />} title="Turn left" onClick={() => turn(-90, [p])} />
              <Button size="sm" variant="secondary" iconOnly icon={<RotateCw />} title="Turn right" onClick={() => turn(90, [p])} />
            </>
          ) : mode === 'delete' ? (
            <Button size="sm" variant={sel(p) ? 'primary' : 'secondary'} iconOnly icon={<FileX2 />} title={sel(p) ? 'Keep this page' : 'Remove this page'} onClick={() => setSelected((s) => toggle(s, p.key))} />
          ) : null
        }
      />

      {mode === 'extract' && (
        <div className="pd-options fl-panel fl-panel-pad">
          <Field label="Save as">
            <Segmented<'one' | 'each'>
              label="Save as"
              value={split}
              onChange={setSplit}
              options={[
                { value: 'one', label: 'One PDF' },
                { value: 'each', label: 'A PDF per page' },
              ]}
            />
          </Field>
        </div>
      )}

      {job.error && <JobError message={job.error} />}
      {mode === 'delete' && kept.length === 0 && <Notice tone="warn">A PDF needs at least one page: keep one or more.</Notice>}
      {job.running ? (
        <JobProgress value={job.progress} label={job.label} onCancel={job.cancel} />
      ) : (
        <div className="pd-cta">
          <Button variant="primary" size="lg" icon={<Download />} disabled={!changed || kept.length === 0} onClick={() => void save()}>
            {mode === 'delete' ? `Remove ${plural(selected.size, 'page')}` : mode === 'extract' ? `Extract ${plural(kept.length, 'page')}` : mode === 'rotate' ? 'Save the turned PDF' : `Save ${plural(kept.length, 'page')}`}
          </Button>
          <span className="fl-dim">{mode === 'rotate' && !changed ? 'Turn a page first.' : mode !== 'organize' && !selected.size ? 'Pick pages first.' : ''}</span>
        </div>
      )}
    </div>
  );
}

function toggle(s: Set<string>, key: string): Set<string> {
  const next = new Set(s);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  return next;
}
