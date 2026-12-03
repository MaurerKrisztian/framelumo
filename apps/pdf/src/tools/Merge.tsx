import { useState } from 'react';
import { ArrowDownAZ, Combine, Plus, Trash2, X } from 'lucide-react';
import { Button, Field, Notice, Segmented, pickFiles } from '@framelumo/ui';
import { parseRanges } from '../engine/ranges';
import type { PageSpec } from '../engine/assemble';
import { runJob } from '../lib/jobs';
import { FileCardInfo, FileGate, PasswordPrompt } from '../components/files';
import { JobError, JobProgress, useJob } from '../components/job';
import { PageGrid, type GridPage } from '../components/PageGrid';
import { outName, pdfFile, ResultPanel } from '../components/Result';
import { ACCEPT_ALL, ToolHero, openFiles } from '../components/ToolLayout';
import { linkTo } from '../router';
import { useWorkspace, workspace, type PdfItem } from '../state/workspace';
import type { PageInfo } from '../pages';
import { plural, Section, sourceOf, useGridSources } from './common';

type ImageSize = 'fit' | 'a4' | 'letter';

export default function Merge({ page }: { page: PageInfo }) {
  const items = useWorkspace();
  const [ranges, setRanges] = useState<Record<string, string>>({});
  const [imageSize, setImageSize] = useState<ImageSize>('a4');
  const job = useJob<File>();
  const sources = useGridSources(items);

  const locked = items.filter((x): x is PdfItem => x.kind === 'pdf' && x.status === 'locked');
  const broken = items.filter((x) => x.status === 'error');
  const opening = items.some((x) => x.kind === 'pdf' && x.status === 'opening');
  const usable = items.filter((x) => x.status === 'ready');
  const badRange = usable.find((x) => ranges[x.id]?.trim() && !parseRanges(ranges[x.id], x.pages));
  const hasImages = usable.some((x) => x.kind === 'image');
  const totalPages = usable.reduce((n, x) => n + (ranges[x.id]?.trim() ? (parseRanges(ranges[x.id], x.pages)?.length ?? 0) : x.pages), 0);

  if (!items.length) {
    return (
      <>
        <ToolHero page={page} />
        <FileGate page={page} multiple title="Drop the PDFs to merge" />
      </>
    );
  }

  const merge = () =>
    job.start('Merging', async ({ progress, signal }) => {
      const list = usable;
      const layout = { size: imageSize, orientation: 'auto' as const, margin: imageSize === 'fit' ? 0 : 24 };
      const srcs = await Promise.all(list.map((x) => sourceOf(x, layout)));
      const plan: PageSpec[] = list.flatMap((x, src) => {
        const picked = ranges[x.id]?.trim() ? (parseRanges(ranges[x.id], x.pages) ?? []) : Array.from({ length: x.pages }, (_, i) => i);
        return picked.map((p) => ({ src, page: p }));
      });
      const { pdfs } = await runJob({ op: 'assemble', sources: srcs, outputs: [plan] }, { onProgress: progress, signal });
      const first = list.find((x) => x.kind === 'pdf') ?? list[0];
      return pdfFile(pdfs![0], outName(first.name, 'merged'));
    });

  if (job.result) {
    return <ResultPanel files={[job.result]} from={page.path} summary={`${plural(usable.length, 'file')} merged into ${plural(totalPages, 'page')}.`} onBack={job.clear} />;
  }

  const order: GridPage[] = items.map((x) => ({ key: x.id, src: x.id, index: 0, rotate: 0 }));

  return (
    <div className="pd-work">
      <div className="pd-toolbar">
        <strong>{plural(items.length, 'file')}</strong>
        <span className="fl-dim">· drag to change the order</span>
        <span className="pd-push" />
        <Button size="sm" variant="ghost" icon={<ArrowDownAZ />} onClick={() => workspace.reorder([...items].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true })).map((x) => x.id))}>
          Sort by name
        </Button>
        <Button size="sm" variant="ghost" icon={<Trash2 />} onClick={() => workspace.clear()}>
          Remove all
        </Button>
        <Button size="sm" icon={<Plus />} onClick={() => void pickFiles(ACCEPT_ALL, true).then((f) => f.length && openFiles(f))}>
          Add files
        </Button>
      </div>

      <PageGrid
        pages={order}
        sources={sources}
        size={170}
        onReorder={(next) => workspace.reorder(next.map((p) => p.key))}
        label={(p) => <FileCardInfo item={items.find((x) => x.id === p.key)!} />}
        actions={(p) => <Button size="sm" variant="secondary" iconOnly icon={<X />} title="Remove from the list" onClick={() => workspace.remove(p.key)} />}
        pageClass={(p) => {
          const x = items.find((i) => i.id === p.key);
          return x?.status === 'ready' ? undefined : 'is-muted';
        }}
      />

      {locked.map((x) => (
        <PasswordPrompt key={x.id} item={x} />
      ))}
      {broken.length > 0 && <Notice tone="warn" title="Some files can't be opened and are left out">{broken.map((x) => x.name).join(', ')}</Notice>}

      <div className="pd-options fl-panel fl-panel-pad">
        <Section title="Pages to take from each file" aside={<span className="fl-dim">all when left empty</span>}>
          <ul className="pd-ranges">
            {usable
              .filter((x) => x.kind === 'pdf' && x.pages > 1)
              .map((x) => (
                <li key={x.id}>
                  <span className="pd-ranges-name" title={x.name}>
                    {x.name}
                  </span>
                  <input
                    className="fl-input"
                    placeholder={`1-${x.pages}`}
                    aria-label={`Pages of ${x.name}`}
                    value={ranges[x.id] ?? ''}
                    aria-invalid={!!ranges[x.id]?.trim() && !parseRanges(ranges[x.id], x.pages)}
                    onChange={(e) => setRanges({ ...ranges, [x.id]: e.target.value })}
                  />
                  <span className="fl-dim fl-num">of {x.pages}</span>
                </li>
              ))}
          </ul>
          <p className="fl-hint">
            Like “1-3, 5”. To move single pages between files, use <a {...linkTo('organize-pdf')}>Organize PDF</a> (your files stay open).
          </p>
        </Section>
        {hasImages && (
          <Field label="Page size for pictures">
            <Segmented<ImageSize>
              label="Page size for pictures"
              value={imageSize}
              onChange={setImageSize}
              options={[
                { value: 'a4', label: 'A4' },
                { value: 'letter', label: 'Letter' },
                { value: 'fit', label: 'Same as picture' },
              ]}
            />
          </Field>
        )}
      </div>

      {job.error && <JobError message={job.error} />}
      {job.running ? (
        <JobProgress value={job.progress} label={job.label} onCancel={job.cancel} />
      ) : (
        <div className="pd-cta">
          <Button variant="primary" size="lg" icon={<Combine />} disabled={usable.length < 1 || opening || !!badRange || totalPages === 0} onClick={() => void merge()}>
            {usable.length < 2 ? 'Make the PDF' : `Merge ${plural(usable.length, 'file')}`}
          </Button>
          <span className="fl-dim">
            {opening ? 'Opening files…' : badRange ? `Check the pages of “${badRange.name}”.` : usable.length < 2 ? 'Add another file to merge.' : `${plural(totalPages, 'page')} in total`}
          </span>
        </div>
      )}
    </div>
  );
}
