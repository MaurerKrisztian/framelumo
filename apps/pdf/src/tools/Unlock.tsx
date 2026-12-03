import { LockOpen } from 'lucide-react';
import { Button, Notice } from '@framelumo/ui';
import { runJob } from '../lib/jobs';
import { DocBar, SinglePdf } from '../components/files';
import { JobError, JobProgress, useJob } from '../components/job';
import { outName, pdfFile, ResultPanel } from '../components/Result';
import { ToolHero } from '../components/ToolLayout';
import type { PdfItem } from '../state/workspace';
import type { PageInfo } from '../pages';
import { sourceOf } from './common';

export default function Unlock({ page }: { page: PageInfo }) {
  return (
    <SinglePdf page={page} hero={<ToolHero page={page} />}>
      {(item) => <Unlocker key={item.id} page={page} item={item} />}
    </SinglePdf>
  );
}

function Unlocker({ page, item }: { page: PageInfo; item: PdfItem }) {
  const job = useJob<File>();
  const run = () =>
    job.start('Unlocking', async ({ progress, signal }) => {
      const { pdfs } = await runJob({ op: 'unlock', source: await sourceOf(item) }, { onProgress: progress, signal });
      return pdfFile(pdfs![0], outName(item.name, 'unlocked'));
    });

  if (job.result) return <ResultPanel files={[job.result]} from={page.path} summary="No password and no limits: it opens anywhere." onBack={job.clear} />;

  return (
    <div className="pd-work">
      <DocBar item={item} disabled={job.running} />
      {item.protected ? (
        <Notice tone="success" title={item.password ? 'Password accepted' : 'This PDF has limits on printing, copying or changes'}>
          The unlocked copy opens without a password and has no limits. Only unlock files you’re allowed to.
        </Notice>
      ) : (
        <Notice title="This PDF isn't protected">It has no password and no limits, so there is nothing to unlock.</Notice>
      )}
      {job.error && <JobError message={job.error} />}
      {job.running ? (
        <JobProgress value={job.progress} label={job.label} onCancel={job.cancel} />
      ) : (
        <div className="pd-cta">
          <Button variant="primary" size="lg" icon={<LockOpen />} disabled={!item.protected} onClick={() => void run()}>
            Save an unlocked copy
          </Button>
        </div>
      )}
    </div>
  );
}
