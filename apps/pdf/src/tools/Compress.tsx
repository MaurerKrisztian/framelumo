import { useState } from 'react';
import { Minimize2 } from 'lucide-react';
import { Button, Choices, Notice, Switch } from '@framelumo/ui';
import { formatBytes } from '@framelumo/media/format';
import type { CompressOptions } from '../engine/compress';
import { runJob } from '../lib/jobs';
import { DocBar, SinglePdf } from '../components/files';
import { JobError, JobProgress, useJob } from '../components/job';
import { outName, pdfFile, ResultPanel } from '../components/Result';
import { ToolHero } from '../components/ToolLayout';
import { useWorkspace, type PdfItem } from '../state/workspace';
import type { PageInfo } from '../pages';
import { plural, sourceOf } from './common';

type Level = 'less' | 'recommended' | 'extreme';
const LEVELS: Record<Level, CompressOptions> = {
  less: { dpi: 220, quality: 0.82 },
  recommended: { dpi: 150, quality: 0.7 },
  extreme: { dpi: 96, quality: 0.5 },
};

interface Done {
  files: File[];
  before: number;
  after: number;
  /** Files that couldn't be made smaller (kept as they were). */
  same: number;
}

export default function Compress({ page }: { page: PageInfo }) {
  return (
    <SinglePdf page={page} hero={<ToolHero page={page} />}>
      {(item) => <Compressor key={item.id} page={page} item={item} />}
    </SinglePdf>
  );
}

const pct = (before: number, after: number) => Math.round((1 - after / before) * 100);

function Compressor({ page, item }: { page: PageInfo; item: PdfItem }) {
  const [level, setLevel] = useState<Level>('recommended');
  const others = useWorkspace().filter((x): x is PdfItem => x.kind === 'pdf' && x.status === 'ready');
  const [all, setAll] = useState(false);
  const job = useJob<Done>();
  const targets = all && others.length > 1 ? others : [item];

  const run = () =>
    job.start('Compressing', async ({ progress, signal, label }) => {
      const files: File[] = [];
      let before = 0;
      let after = 0;
      let same = 0;
      for (let k = 0; k < targets.length; k++) {
        const x = targets[k];
        if (targets.length > 1) label(`Compressing ${k + 1} of ${targets.length}`);
        const { pdfs } = await runJob({ op: 'compress', source: await sourceOf(x), options: LEVELS[level] }, { onProgress: (p) => progress((k + p) / targets.length), signal });
        const out = pdfs![0];
        before += x.file.size;
        // A file that didn't get smaller is given back as it was (protected files keep their password).
        if (!x.protected && out.byteLength >= x.file.size * 0.99) {
          same++;
          after += x.file.size;
          files.push(new File([x.file], outName(x.name, 'compressed'), { type: 'application/pdf' }));
        } else {
          after += out.byteLength;
          files.push(pdfFile(out, outName(x.name, 'compressed')));
        }
      }
      return { files, before, after, same };
    });

  if (job.result) {
    const r = job.result;
    const saved = pct(r.before, r.after);
    return (
      <ResultPanel
        files={r.files}
        from={page.path}
        zipName="compressed-pdfs"
        summary={
          saved > 0 ? (
            <>
              {formatBytes(r.before)} → <strong>{formatBytes(r.after)}</strong> <span className="pd-saved">−{saved}%</span>
            </>
          ) : (
            'Already as small as it gets: the file is kept as it was.'
          )
        }
        onBack={job.clear}
      >
        {r.same > 0 && saved > 0 && <p className="fl-hint">{plural(r.same, 'file was', 'files were')} already compact and kept as they were.</p>}
        {saved > 0 && saved < 10 && level !== 'extreme' && <p className="fl-hint">Want it smaller? Go back and try “Extreme”.</p>}
      </ResultPanel>
    );
  }

  return (
    <div className="pd-work">
      <DocBar item={item} disabled={job.running} />
      <div className="pd-options fl-panel fl-panel-pad">
        <Choices<Level>
          label="How much to compress"
          value={level}
          onChange={setLevel}
          columns={190}
          options={[
            { value: 'less', label: 'Less', description: 'Best quality, a smaller file. Pictures kept sharp for printing.' },
            { value: 'recommended', label: 'Recommended', description: 'Much smaller, and still looks good on screens and paper.', badge: 'Best for most' },
            { value: 'extreme', label: 'Extreme', description: 'As small as possible. Pictures get softer; text stays sharp.' },
          ]}
        />
        {others.length > 1 && <Switch checked={all} onChange={setAll} label={`Compress all ${others.length} open PDFs`} hint="Each one is compressed on its own; you get them in a ZIP." />}
        <p className="fl-hint">Text and drawings are never blurred: only photos and pictures are made smaller, and leftovers editing apps keep in files are removed.</p>
      </div>
      {item.protected && !all && <Notice>The compressed copy is saved without the password.</Notice>}
      {job.error && <JobError message={job.error} />}
      {job.running ? (
        <JobProgress value={job.progress} label={job.label} onCancel={job.cancel} />
      ) : (
        <div className="pd-cta">
          <Button variant="primary" size="lg" icon={<Minimize2 />} onClick={() => void run()}>
            {targets.length > 1 ? `Compress ${plural(targets.length, 'PDF')}` : 'Compress PDF'}
          </Button>
          <span className="fl-dim fl-num">{formatBytes(targets.reduce((n, x) => n + x.file.size, 0))} now</span>
        </div>
      )}
    </div>
  );
}
