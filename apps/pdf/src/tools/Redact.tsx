import { useEffect, useMemo, useRef, useState } from 'react';
import { EyeOff, Search, Trash2, X } from 'lucide-react';
import { Button, Notice, Segmented, Switch, useHotkey } from '@framelumo/ui';
import type { RedactedPage } from '../engine/redact';
import { mapAtOnce } from '../engine/parallel';
import type { Rect } from '../engine/space';
import { runJob } from '../lib/jobs';
import { encodeCanvas } from '../lib/encode';
import { pageText, renderPage, type TextItem } from '../lib/pdfjs';
import { DocBar, SinglePdf } from '../components/files';
import { JobError, JobProgress, useJob } from '../components/job';
import { dragPointer, PagePager, PageView } from '../components/PageView';
import { outName, pdfFile, ResultPanel } from '../components/Result';
import { ToolHero } from '../components/ToolLayout';
import type { PdfItem } from '../state/workspace';
import type { PageInfo } from '../pages';
import { plural, Section, sourceOf } from './common';

interface Box extends Rect {
  id: number;
  page: number;
}

type Find = 'text' | 'email' | 'phone';
const PATTERNS: Record<Exclude<Find, 'text'>, RegExp> = {
  email: /[\p{L}\d._%+-]+@[\p{L}\d.-]+\.\p{L}{2,}/gu,
  phone: /\+?\(?\d[\d\s().-]{6,}\d/g,
};

let nextId = 1;
const DPI = 200;
const MAX_PIXELS = 16_000_000;

/** Where `query` (or a pattern) is on a page: boxes in view space. */
function findOn(items: TextItem[], page: number, find: Find, query: string, matchCase: boolean): Box[] {
  const out: Box[] = [];
  const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = find === 'text' ? new RegExp(escape(query.trim()), matchCase ? 'g' : 'gi') : new RegExp(PATTERNS[find].source, PATTERNS[find].flags);
  for (const it of items) {
    if (!it.str.trim()) continue;
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(it.str))) {
      if (!m[0]) {
        re.lastIndex++;
        continue;
      }
      const a = m.index / it.str.length;
      const b = (m.index + m[0].length) / it.str.length;
      // Text runs are mostly left to right; tall, narrow runs are vertical.
      const vertical = it.height > it.width * 1.5 && it.str.length > 1;
      const pad = 1;
      out.push(
        vertical
          ? { id: nextId++, page, x: it.x - pad, y: it.y + it.height * a - pad, width: it.width + 2 * pad, height: it.height * (b - a) + 2 * pad }
          : { id: nextId++, page, x: it.x + it.width * a - pad, y: it.y - pad, width: it.width * (b - a) + 2 * pad, height: it.height + 2 * pad },
      );
    }
  }
  return out;
}

export default function Redact({ page }: { page: PageInfo }) {
  return (
    <SinglePdf page={page} hero={<ToolHero page={page} />}>
      {(item) => <Redactor key={item.id} page={page} item={item} />}
    </SinglePdf>
  );
}

function Redactor({ page, item }: { page: PageInfo; item: PdfItem }) {
  const [index, setIndex] = useState(0);
  const [boxes, setBoxes] = useState<Box[]>([]);
  const [selected, setSelected] = useState<number | null>(null);
  const [find, setFind] = useState<Find>('text');
  const [query, setQuery] = useState('');
  const [matchCase, setMatchCase] = useState(false);
  const [found, setFound] = useState<Box[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [color, setColor] = useState<'black' | 'white'>('black');
  const [wipe, setWipe] = useState(true);
  const texts = useRef(new Map<number, TextItem[]>());
  const job = useJob<File>();
  const size = item.sizes[index] ?? { width: 612, height: 792 };
  const pagesWithBoxes = useMemo(() => [...new Set(boxes.map((b) => b.page))].sort((a, b) => a - b), [boxes]);

  useEffect(() => setFound(null), [query, matchCase]);
  // Emails and phone numbers need nothing typed: they are looked for as soon as they are picked.
  useEffect(() => {
    setFound(null);
    if (find !== 'text') void search();
  }, [find]); // eslint-disable-line react-hooks/exhaustive-deps
  useHotkey('Delete', () => selected !== null && remove(selected));
  useHotkey('Backspace', () => selected !== null && remove(selected));

  const remove = (id: number) => {
    setBoxes((list) => list.filter((b) => b.id !== id));
    setSelected(null);
  };

  const search = async () => {
    if (find === 'text' && !query.trim()) return;
    setSearching(true);
    try {
      // The text of every page (read once), several pages at a time.
      const pages = await mapAtOnce(Array.from({ length: item.pages }, (_, i) => i), 8, async (i) => {
        let items = texts.current.get(i);
        if (!items) {
          items = await pageText(item.pdf!, i);
          texts.current.set(i, items);
        }
        return items;
      });
      const all: Box[] = pages.flatMap((items, i) => findOn(items, i, find, query, matchCase));
      setFound(all);
      if (all.length && !all.some((b) => b.page === index)) setIndex(all[0].page);
    } finally {
      setSearching(false);
    }
  };

  const onDown = (e: React.PointerEvent<SVGSVGElement>, at: (e: { clientX: number; clientY: number }) => [number, number]) => {
    e.preventDefault();
    const hit = (e.target as Element).closest('[data-box]');
    const [sx, sy] = at(e);
    if (hit) {
      // Move a box.
      const id = Number(hit.getAttribute('data-box'));
      const b0 = boxes.find((b) => b.id === id)!;
      setSelected(id);
      dragPointer(e, (ev) => {
        const [x, y] = at(ev);
        const nx = Math.max(0, Math.min(size.width - b0.width, b0.x + x - sx));
        const ny = Math.max(0, Math.min(size.height - b0.height, b0.y + y - sy));
        setBoxes((list) => list.map((b) => (b.id === id ? { ...b, x: nx, y: ny } : b)));
      });
      return;
    }
    // Draw a new box.
    const id = nextId++;
    setSelected(null);
    dragPointer(
      e,
      (ev) => {
        const [x, y] = at(ev);
        const box: Box = { id, page: index, x: Math.min(sx, x), y: Math.min(sy, y), width: Math.abs(x - sx), height: Math.abs(y - sy) };
        setBoxes((list) => [...list.filter((b) => b.id !== id), box]);
      },
      () => {
        // A click (no drag) makes no box.
        setBoxes((list) => list.filter((b) => b.id !== id || (b.width > 3 && b.height > 3)));
        setSelected(id);
      },
    );
  };

  const run = () =>
    job.start('Redacting', async ({ progress, signal, label }) => {
      label('Drawing the redacted pages');
      let done = 0;
      // A few pages at a time: the next page is drawn while the last one is being saved.
      const out: RedactedPage[] = await mapAtOnce(
        pagesWithBoxes,
        2,
        async (i) => {
          const sz = item.sizes[i];
          let scale = DPI / 72;
          const area = sz.width * sz.height * scale * scale;
          if (area > MAX_PIXELS) scale *= Math.sqrt(MAX_PIXELS / area);
          const { canvas } = await renderPage(item.pdf!, i, { scale, pixelRatio: 1, forms: true, signal });
          const ctx = canvas.getContext('2d')!;
          const s = canvas.width / sz.width;
          ctx.fillStyle = color === 'black' ? '#000' : '#fff';
          for (const b of boxes) if (b.page === i) ctx.fillRect(Math.floor(b.x * s), Math.floor(b.y * s), Math.ceil(b.width * s) + 1, Math.ceil(b.height * s) + 1);
          const blob = await encodeCanvas(canvas, 'image/jpeg', 0.9);
          canvas.width = canvas.height = 0;
          progress((++done / pagesWithBoxes.length) * 0.6);
          return { page: i, image: new Uint8Array(await blob.arrayBuffer()), type: 'image/jpeg' };
        },
        signal,
      );
      label('Removing what was under the boxes');
      const { pdfs } = await runJob({ op: 'redact', source: await sourceOf(item), pages: out, wipe }, { onProgress: (p) => progress(0.6 + p * 0.4), signal });
      return pdfFile(pdfs![0], outName(item.name, 'redacted'));
    });

  if (job.result) {
    return (
      <ResultPanel files={[job.result]} from={page.path} summary={`${plural(boxes.length, 'area')} on ${plural(pagesWithBoxes.length, 'page')} redacted. What was under them is gone from the file.`} onBack={job.clear} />
    );
  }

  const here = boxes.filter((b) => b.page === index);
  const foundHere = found?.filter((b) => b.page === index) ?? [];

  return (
    <div className="pd-work pd-split">
      <div className="pd-split-main">
        <DocBar item={item} disabled={job.running} />
        <div className="pd-preview">
          <PageView pdf={item.pdf!} index={index} size={size} width={640} onPointerDown={onDown} className="is-editing is-drawing">
            {foundHere.map((b) => (
              <rect key={b.id} className="pd-found" x={b.x} y={b.y} width={b.width} height={b.height} />
            ))}
            {here.map((b) => (
              <rect key={b.id} data-box={b.id} className={`pd-redact${b.id === selected ? ' is-selected' : ''}${color === 'white' ? ' is-white' : ''}`} x={b.x} y={b.y} width={b.width} height={b.height} />
            ))}
          </PageView>
          <PagePager index={index} count={item.pages} onChange={setIndex} />
          <p className="fl-hint">Drag on the page to cover an area. Drag a box to move it; select it and press Delete to remove it.</p>
        </div>
      </div>
      <aside className="pd-split-side fl-panel fl-panel-pad">
        <Section title="Find and redact">
          <Segmented<Find>
            label="What to find"
            value={find}
            onChange={setFind}
            options={[
              { value: 'text', label: 'Words' },
              { value: 'email', label: 'Emails' },
              { value: 'phone', label: 'Phones', title: 'Phone numbers' },
            ]}
          />
          <form
            className="pd-search-row"
            onSubmit={(e) => {
              e.preventDefault();
              void search();
            }}
          >
            {find === 'text' && <input className="fl-input" type="search" placeholder="A name, a number…" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Text to find" />}
            <Button type="submit" icon={<Search />} loading={searching} disabled={find === 'text' && !query.trim()}>
              Find
            </Button>
          </form>
          {find === 'text' && <Switch checked={matchCase} onChange={setMatchCase} label="Match upper and lower case" />}
          {found && (
            <div className="pd-found-row">
              <span className="fl-num">{found.length ? `${plural(found.length, 'match', 'matches')} on ${plural(new Set(found.map((b) => b.page)).size, 'page')}` : 'Nothing found.'}</span>
              {found.length > 0 && (
                <Button
                  size="sm"
                  variant="primary"
                  onClick={() => {
                    setBoxes((list) => [...list, ...found]);
                    setFound(null);
                  }}
                >
                  Redact all
                </Button>
              )}
            </div>
          )}
          {found && !found.length && find === 'text' && <p className="fl-hint">Scanned pages have no text to search: draw boxes over them instead.</p>}
        </Section>
        <Section title={`Areas to redact (${boxes.length})`} aside={boxes.length > 0 && <Button size="sm" variant="ghost" icon={<Trash2 />} onClick={() => setBoxes([])}>Clear</Button>}>
          {pagesWithBoxes.length ? (
            <ul className="pd-redact-pages">
              {pagesWithBoxes.map((p) => (
                <li key={p}>
                  <button type="button" className="pd-link" onClick={() => setIndex(p)}>
                    Page {p + 1}
                  </button>
                  <span className="fl-dim fl-num">{plural(boxes.filter((b) => b.page === p).length, 'area')}</span>
                  <Button size="sm" variant="ghost" iconOnly icon={<X />} title={`Remove the areas on page ${p + 1}`} onClick={() => setBoxes((list) => list.filter((b) => b.page !== p))} />
                </li>
              ))}
            </ul>
          ) : (
            <p className="fl-dim">None yet.</p>
          )}
          <Segmented<'black' | 'white'>
            label="Box colour"
            value={color}
            onChange={setColor}
            options={[
              { value: 'black', label: 'Black boxes' },
              { value: 'white', label: 'White (erase)' },
            ]}
          />
          <Switch checked={wipe} onChange={setWipe} label="Also remove hidden details" hint="Title, author and other metadata that could name people." />
        </Section>
        <Notice>Pages with boxes are saved as pictures, so the hidden text can't be copied or recovered. Other pages stay as they are.</Notice>
        {job.error && <JobError message={job.error} />}
        {job.running ? (
          <JobProgress value={job.progress} label={job.label} onCancel={job.cancel} />
        ) : (
          <Button variant="primary" size="lg" block icon={<EyeOff />} disabled={!boxes.length} onClick={() => void run()}>
            Redact {boxes.length ? plural(boxes.length, 'area') : ''}
          </Button>
        )}
      </aside>
    </div>
  );
}
