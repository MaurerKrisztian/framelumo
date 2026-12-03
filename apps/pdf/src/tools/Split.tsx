import { useMemo, useState } from 'react';
import { Scissors } from 'lucide-react';
import { Button, Field, Notice, Segmented } from '@framelumo/ui';
import { formatRanges, parseRangeGroups } from '../engine/ranges';
import { runJob } from '../lib/jobs';
import { DocBar, SinglePdf } from '../components/files';
import { JobError, JobProgress, useJob } from '../components/job';
import { PageGrid, pagesOf } from '../components/PageGrid';
import { outName, pdfFile, ResultPanel } from '../components/Result';
import { ToolHero } from '../components/ToolLayout';
import { stripExtension } from '@framelumo/media/format';
import type { PdfItem } from '../state/workspace';
import type { PageInfo } from '../pages';
import { plural, sourceOf, useGridSources } from './common';

type Mode = 'pick' | 'each' | 'every' | 'ranges';

export default function Split({ page }: { page: PageInfo }) {
  return (
    <SinglePdf page={page} hero={<ToolHero page={page} />}>
      {(item) => <Splitter key={item.id} page={page} item={item} />}
    </SinglePdf>
  );
}

function Splitter({ page, item }: { page: PageInfo; item: PdfItem }) {
  const [mode, setMode] = useState<Mode>(item.pages > 1 ? 'pick' : 'each');
  const [every, setEvery] = useState(2);
  const [ranges, setRanges] = useState('');
  // Pick: the pages where a new file starts (the first page always does).
  const [starts, setStarts] = useState<Set<string>>(new Set());
  const job = useJob<File[]>();
  const sources = useGridSources([item]);
  const pages = useMemo(() => pagesOf(item.id, item.pages), [item.id, item.pages]);
  const n = item.pages;

  const parts: number[][] | null = useMemo(() => {
    const all = Array.from({ length: n }, (_, i) => i);
    if (mode === 'each') return all.map((i) => [i]);
    if (mode === 'every') {
      const k = Math.max(1, Math.floor(every) || 1);
      const out: number[][] = [];
      for (let i = 0; i < n; i += k) out.push(all.slice(i, i + k));
      return out;
    }
    if (mode === 'ranges') return ranges.trim() ? parseRangeGroups(ranges, n) : null;
    const cuts = pages.flatMap((p, i) => (i > 0 && starts.has(p.key) ? [i] : []));
    const bounds = [0, ...cuts, n];
    return bounds.slice(0, -1).map((a, k) => all.slice(a, bounds[k + 1]));
  }, [mode, every, ranges, starts, n, pages]);

  // Which part each page is in (the first one, when ranges overlap), for the colours in the grid.
  const partOf = useMemo(() => {
    const m = new Map<number, number>();
    parts?.forEach((g, k) => g.forEach((i) => !m.has(i) && m.set(i, k)));
    return m;
  }, [parts]);

  const split = () =>
    job.start('Splitting', async ({ progress, signal }) => {
      const list = parts!;
      const { pdfs } = await runJob({ op: 'assemble', sources: [await sourceOf(item)], outputs: list.map((g) => g.map((i) => ({ src: 0, page: i }))) }, { onProgress: progress, signal });
      const width = String(n).length;
      return pdfs!.map((b, k) => {
        const g = list[k];
        const label = mode === 'each' ? `page-${String(g[0] + 1).padStart(width, '0')}` : g.length === 1 ? `page-${g[0] + 1}` : `pages-${formatRanges(g).replace(/, /g, '_')}`;
        return pdfFile(b, outName(item.name, label));
      });
    });

  if (job.result) {
    return <ResultPanel files={job.result} from={page.path} summary={`“${item.name}” split into ${plural(job.result.length, 'file')}.`} zipName={`${stripExtension(item.name)}-split`} onBack={job.clear} />;
  }

  const tooMany = (parts?.length ?? 0) > 2000;

  return (
    <div className="pd-work">
      <DocBar item={item} disabled={job.running} />
      <div className="pd-options fl-panel fl-panel-pad">
        <Field label="How to split">
          <Segmented<Mode>
            label="How to split"
            value={mode}
            onChange={setMode}
            options={[
              { value: 'pick', label: 'Pick where', disabled: n < 2 },
              { value: 'each', label: 'Every page' },
              { value: 'every', label: 'Every few pages' },
              { value: 'ranges', label: 'By page ranges' },
            ]}
          />
        </Field>
        {mode === 'pick' && <p className="fl-hint">Click a page to start a new file there. Each colour is one file.</p>}
        {mode === 'each' && <p className="fl-hint">Each page becomes its own PDF ({plural(n, 'file')}).</p>}
        {mode === 'every' && (
          <Field label="Pages in each file">
            <input className="fl-input pd-num-input" aria-label="Pages in each file" type="number" min={1} max={n} value={every} onChange={(e) => setEvery(Math.max(1, Number(e.target.value) || 1))} />
          </Field>
        )}
        {mode === 'ranges' && (
          <Field label="Page ranges, one file each" hint={`Like “1-3, 4-8, 9-” makes three files. “odd” and “even” work too. The PDF has ${plural(n, 'page')}.`}>
            <input
              className="fl-input"
              aria-label="Page ranges"
              value={ranges}
              placeholder={n > 3 ? `1-${Math.ceil(n / 2)}, ${Math.ceil(n / 2) + 1}-${n}` : '1, 2'}
              aria-invalid={!!ranges.trim() && !parts}
              onChange={(e) => setRanges(e.target.value)}
            />
          </Field>
        )}
        {parts && parts.length > 0 && (
          <p className="pd-parts fl-dim">
            {parts.length === 1 ? 'One file: ' : `${parts.length} files: `}
            {parts
              .slice(0, 12)
              .map((g) => (g.length === 1 ? `page ${g[0] + 1}` : `pages ${formatRanges(g)}`))
              .join(' · ')}
            {parts.length > 12 ? ' · …' : ''}
          </p>
        )}
      </div>

      <PageGrid
        pages={pages}
        sources={sources}
        size={130}
        selected={mode === 'pick' ? starts : undefined}
        onSelect={mode === 'pick' ? (s) => setStarts(new Set([...s].filter((k) => k !== pages[0].key))) : undefined}
        pageClass={(_, i) => (partOf.has(i) ? `pd-part pd-part-${partOf.get(i)! % 6}` : 'is-muted')}
        label={(_, i) => (
          <>
            {i + 1}
            {partOf.has(i) && (i === 0 || partOf.get(i - 1) !== partOf.get(i)) && <span className="pd-part-tag">file {partOf.get(i)! + 1}</span>}
          </>
        )}
      />

      {job.error && <JobError message={job.error} />}
      {tooMany && <Notice tone="warn">That would make more than 2000 files. Choose bigger parts.</Notice>}
      {job.running ? (
        <JobProgress value={job.progress} label={job.label} onCancel={job.cancel} />
      ) : (
        <div className="pd-cta">
          <Button variant="primary" size="lg" icon={<Scissors />} disabled={!parts || !parts.length || tooMany || (mode === 'pick' && parts.length < 2)} onClick={() => void split()}>
            {parts && parts.length > 1 ? `Split into ${plural(parts.length, 'file')}` : 'Split'}
          </Button>
          <span className="fl-dim">{mode === 'pick' && parts && parts.length < 2 ? 'Click the page where the second file should start.' : mode === 'ranges' && !parts ? 'Type the page ranges.' : ''}</span>
        </div>
      )}
    </div>
  );
}
