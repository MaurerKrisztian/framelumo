import { useEffect, useState } from 'react';
import { Eraser, Save } from 'lucide-react';
import { Button, Field, Notice, Spinner, Switch } from '@framelumo/ui';
import type { PdfMeta } from '../engine/meta';
import { runJob } from '../lib/jobs';
import { isAbortError } from '../lib/errors';
import { DocBar, SinglePdf } from '../components/files';
import { JobError, JobProgress, useJob } from '../components/job';
import { outName, pdfFile, ResultPanel } from '../components/Result';
import { ToolHero } from '../components/ToolLayout';
import type { PdfItem } from '../state/workspace';
import type { PageInfo } from '../pages';
import { sourceOf } from './common';

const FIELDS: { key: keyof PdfMeta; label: string; hint?: string; long?: boolean }[] = [
  { key: 'title', label: 'Title', hint: 'Shown in the title bar of most PDF viewers and in search results.' },
  { key: 'author', label: 'Author' },
  { key: 'subject', label: 'Subject', long: true },
  { key: 'keywords', label: 'Keywords', hint: 'Separated by commas.' },
  { key: 'creator', label: 'Made with', hint: 'The app the document was written in.' },
  { key: 'producer', label: 'PDF made by', hint: 'The app that made the PDF file.' },
];

const local = (iso: string) => (iso ? iso.slice(0, 16) : '');
function fromLocal(v: string): string {
  if (!v) return '';
  const d = new Date(v);
  return isNaN(d.getTime()) ? '' : d.toISOString();
}
/** ISO date as the value of a datetime-local input (local time). */
function toInput(iso: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  return local(new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString());
}

export default function Metadata({ page }: { page: PageInfo }) {
  return (
    <SinglePdf page={page} hero={<ToolHero page={page} />}>
      {(item) => <MetaEditor key={item.id} page={page} item={item} />}
    </SinglePdf>
  );
}

function MetaEditor({ page, item }: { page: PageInfo; item: PdfItem }) {
  const [meta, setMeta] = useState<PdfMeta | null>(null);
  const [original, setOriginal] = useState<PdfMeta | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const [wipe, setWipe] = useState(false);
  const job = useJob<File>();

  useEffect(() => {
    const c = new AbortController();
    void (async () => {
      try {
        const r = await runJob({ op: 'meta-read', source: await sourceOf(item) }, { signal: c.signal });
        setMeta(r.meta!);
        setOriginal(r.meta!);
      } catch (e) {
        if (!isAbortError(e)) setReadError((e as Error).message);
      }
    })();
    return () => c.abort();
  }, [item]);

  if (readError) return <Notice tone="error" title="The details couldn't be read">{readError}</Notice>;
  if (!meta || !original) {
    return (
      <div className="pd-loading">
        <Spinner label="Reading the details" />
      </div>
    );
  }

  const set = (key: keyof PdfMeta, v: string) => setMeta({ ...meta, [key]: v });
  const changed = wipe || (Object.keys(meta) as (keyof PdfMeta)[]).some((k) => meta[k] !== original[k]);

  const save = () =>
    job.start('Saving', async ({ progress, signal }) => {
      // Only the details that changed are written (all of them after a wipe).
      const out: Partial<PdfMeta> = {};
      for (const k of Object.keys(meta) as (keyof PdfMeta)[]) if (wipe || meta[k] !== original[k]) out[k] = meta[k];
      const { pdfs } = await runJob({ op: 'meta-write', source: await sourceOf(item), meta: out, wipe }, { onProgress: progress, signal });
      return pdfFile(pdfs![0], outName(item.name, ''));
    });

  if (job.result) return <ResultPanel files={[job.result]} from={page.path} summary={wipe ? 'Hidden details removed.' : 'The new details are saved in the file.'} onBack={job.clear} />;

  return (
    <div className="pd-work">
      <DocBar item={item} disabled={job.running} />
      <div className="pd-options fl-panel fl-panel-pad">
        <div className="pd-options-grid">
          {FIELDS.map((f) => (
            <Field key={f.key} label={f.label} hint={f.hint}>
              {f.long ? (
                <textarea className="fl-input" aria-label={f.label} rows={2} value={meta[f.key]} onChange={(e) => set(f.key, e.target.value)} />
              ) : (
                <input className="fl-input" aria-label={f.label} value={meta[f.key]} onChange={(e) => set(f.key, e.target.value)} />
              )}
            </Field>
          ))}
          <Field label="Created">
            <input className="fl-input" aria-label="Created" type="datetime-local" value={toInput(meta.created)} onChange={(e) => set('created', fromLocal(e.target.value))} />
          </Field>
          <Field label="Last changed">
            <input className="fl-input" aria-label="Last changed" type="datetime-local" value={toInput(meta.modified)} onChange={(e) => set('modified', fromLocal(e.target.value))} />
          </Field>
        </div>
        <div className="fl-btn-row">
          <Button size="sm" variant="ghost" icon={<Eraser />} onClick={() => setMeta({ title: '', author: '', subject: '', keywords: '', creator: '', producer: '', created: '', modified: '' })}>
            Clear all
          </Button>
        </div>
        <Switch
          checked={wipe}
          onChange={setWipe}
          label="Also remove hidden details"
          hint="Deletes the XMP metadata, editing apps' private data and page thumbnails, which can hold names, dates and earlier versions of text."
        />
      </div>
      {job.error && <JobError message={job.error} />}
      {job.running ? (
        <JobProgress value={job.progress} label={job.label} onCancel={job.cancel} />
      ) : (
        <div className="pd-cta">
          <Button variant="primary" size="lg" icon={<Save />} disabled={!changed} onClick={() => void save()}>
            Save the PDF
          </Button>
          <span className="fl-dim">{changed ? '' : 'Change a detail first.'}</span>
        </div>
      )}
    </div>
  );
}
