import { useState } from 'react';
import { ArrowDownAZ, FileImage, Plus, RotateCcw, RotateCw, Trash2, X } from 'lucide-react';
import { Button, Field, Notice, Segmented, Select, pickFiles } from '@framelumo/ui';
import type { PageSpec } from '../engine/assemble';
import type { ImagePageOptions } from '../engine/images';
import { runJob } from '../lib/jobs';
import { FileGate, IMAGE_ACCEPT } from '../components/files';
import { JobError, JobProgress, useJob } from '../components/job';
import { PageGrid, type GridPage } from '../components/PageGrid';
import { outName, pdfFile, ResultPanel } from '../components/Result';
import { ToolHero, openFiles } from '../components/ToolLayout';
import { linkTo } from '../router';
import { useWorkspace, workspace, type ImageItem } from '../state/workspace';
import type { PageInfo } from '../pages';
import { plural, sourceOf, useGridSources } from './common';

type Size = ImagePageOptions['size'];
type Margin = 'none' | 'small' | 'big';
const MARGIN: Record<Margin, number> = { none: 0, small: 18, big: 40 };

export default function ImageToPdf({ page }: { page: PageInfo }) {
  const items = useWorkspace();
  const images = items.filter((x): x is ImageItem => x.kind === 'image');
  const pdfCount = items.length - images.length;
  const [turns, setTurns] = useState<Record<string, number>>({});
  const [size, setSize] = useState<Size>('a4');
  const [orientation, setOrientation] = useState<ImagePageOptions['orientation']>('auto');
  const [margin, setMargin] = useState<Margin>('small');
  const [each, setEach] = useState(false);
  const job = useJob<File[]>();
  const sources = useGridSources(images);

  if (!images.length) {
    return (
      <>
        <ToolHero page={page} />
        {pdfCount > 0 && (
          <Notice title="This tool turns pictures into a PDF" action={<a {...linkTo('merge-pdf')}>Combine PDFs and pictures in Merge PDF</a>}>
            The PDFs you opened stay open for the other tools.
          </Notice>
        )}
        <FileGate page={page} multiple title="Drop your pictures here" />
      </>
    );
  }

  const usable = images.filter((x) => x.status === 'ready');
  const broken = images.filter((x) => x.status === 'error');
  const turn = (id: string, by: number) => setTurns((t) => ({ ...t, [id]: (((t[id] ?? 0) + by) % 360 + 360) % 360 }));

  const make = () =>
    job.start('Making the PDF', async ({ progress, signal }) => {
      const layout: ImagePageOptions = { size, orientation, margin: size === 'fit' ? 0 : MARGIN[margin] };
      const srcs = await Promise.all(usable.map((x) => sourceOf(x, layout)));
      const spec = (i: number): PageSpec => ({ src: i, page: 0, rotate: turns[usable[i].id] ?? 0 });
      const outputs = each ? usable.map((_, i) => [spec(i)]) : [usable.map((_, i) => spec(i))];
      const { pdfs } = await runJob({ op: 'assemble', sources: srcs, outputs }, { onProgress: progress, signal });
      if (each) return pdfs!.map((b, i) => pdfFile(b, outName(usable[i].name, '')));
      return [pdfFile(pdfs![0], usable.length === 1 ? outName(usable[0].name, '') : outName(usable[0].name, `and-${usable.length - 1}-more`))];
    });

  if (job.result) {
    return <ResultPanel files={job.result} from={page.path} summary={`${plural(usable.length, 'picture')} → ${each ? plural(usable.length, 'PDF') : plural(usable.length, 'page')}.`} zipName="pictures-pdf" onBack={job.clear} />;
  }

  const grid: GridPage[] = images.map((x) => ({ key: x.id, src: x.id, index: 0, rotate: turns[x.id] ?? 0 }));

  return (
    <div className="pd-work">
      <div className="pd-toolbar">
        <strong>{plural(images.length, 'picture')}</strong>
        <span className="fl-dim">· drag to change the order</span>
        <span className="pd-push" />
        <Button size="sm" variant="ghost" icon={<ArrowDownAZ />} onClick={() => workspace.reorder([...images].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true })).map((x) => x.id))}>
          Sort by name
        </Button>
        <Button size="sm" variant="ghost" icon={<Trash2 />} onClick={() => images.forEach((x) => workspace.remove(x.id))}>
          Remove all
        </Button>
        <Button size="sm" icon={<Plus />} onClick={() => void pickFiles(IMAGE_ACCEPT, true).then((f) => f.length && openFiles(f))}>
          Add pictures
        </Button>
      </div>

      <PageGrid
        pages={grid}
        sources={sources}
        size={150}
        onReorder={(next) => workspace.reorder(next.map((p) => p.key))}
        label={(p, i) => (
          <span className="pd-card-info">
            <span className="pd-card-name" title={sources.get(p.src)?.name}>
              {i + 1}. {sources.get(p.src)?.name}
            </span>
          </span>
        )}
        pageClass={(p) => (images.find((x) => x.id === p.key)?.status === 'error' ? 'is-muted' : undefined)}
        actions={(p) => (
          <>
            <Button size="sm" variant="secondary" iconOnly icon={<RotateCcw />} title="Turn left" onClick={() => turn(p.key, -90)} />
            <Button size="sm" variant="secondary" iconOnly icon={<RotateCw />} title="Turn right" onClick={() => turn(p.key, 90)} />
            <Button size="sm" variant="secondary" iconOnly icon={<X />} title="Remove" onClick={() => workspace.remove(p.key)} />
          </>
        )}
      />

      {broken.length > 0 && (
        <Notice tone="warn" title={`${plural(broken.length, 'picture')} can't be read in this browser and will be left out`}>
          {broken.map((x) => x.name).join(', ')}
        </Notice>
      )}
      {pdfCount > 0 && (
        <p className="fl-hint">
          {plural(pdfCount, 'PDF')} you opened {pdfCount === 1 ? 'is' : 'are'} left out here. To put PDFs and pictures together, use <a {...linkTo('merge-pdf')}>Merge PDF</a>.
        </p>
      )}

      <div className="pd-options fl-panel fl-panel-pad pd-options-grid">
        <Field label="Page size">
          <Select<Size>
            value={size}
            onChange={setSize}
            options={[
              { value: 'a4', label: 'A4 (210 × 297 mm)' },
              { value: 'letter', label: 'US Letter (8.5 × 11 in)' },
              { value: 'legal', label: 'US Legal (8.5 × 14 in)' },
              { value: 'a3', label: 'A3 (297 × 420 mm)' },
              { value: 'a5', label: 'A5 (148 × 210 mm)' },
              { value: 'fit', label: 'Same as each picture' },
            ]}
          />
        </Field>
        {size !== 'fit' && (
          <>
            <Field label="Orientation">
              <Segmented<ImagePageOptions['orientation']>
                label="Orientation"
                value={orientation}
                onChange={setOrientation}
                options={[
                  { value: 'auto', label: 'Auto', title: 'Landscape pages for wide pictures' },
                  { value: 'portrait', label: 'Portrait' },
                  { value: 'landscape', label: 'Landscape' },
                ]}
              />
            </Field>
            <Field label="Margin">
              <Segmented<Margin>
                label="Margin"
                value={margin}
                onChange={setMargin}
                options={[
                  { value: 'none', label: 'None' },
                  { value: 'small', label: 'Small' },
                  { value: 'big', label: 'Big' },
                ]}
              />
            </Field>
          </>
        )}
        {usable.length > 1 && (
          <Field label="Save as">
            <Segmented<'one' | 'each'>
              label="Save as"
              value={each ? 'each' : 'one'}
              onChange={(v) => setEach(v === 'each')}
              options={[
                { value: 'one', label: 'One PDF' },
                { value: 'each', label: 'A PDF per picture' },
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
          <Button variant="primary" size="lg" icon={<FileImage />} disabled={!usable.length} onClick={() => void make()}>
            {each ? `Make ${plural(usable.length, 'PDF')}` : `Make the PDF (${plural(usable.length, 'page')})`}
          </Button>
          <span className="fl-dim">Photos go in at full quality.</span>
        </div>
      )}
    </div>
  );
}
