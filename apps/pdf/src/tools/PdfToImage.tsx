import { useEffect, useState } from 'react';
import { Images } from 'lucide-react';
import { Button, Field, Notice, Range, Segmented, Switch } from '@framelumo/ui';
import { stripExtension } from '@framelumo/media/format';
import { mapAtOnce } from '../engine/parallel';
import { parseRanges } from '../engine/ranges';
import { runJob } from '../lib/jobs';
import { encodeCanvas } from '../lib/encode';
import { renderPage } from '../lib/pdfjs';
import { DocBar, SinglePdf } from '../components/files';
import { JobError, JobProgress, useJob } from '../components/job';
import { ResultPanel } from '../components/Result';
import { ToolHero } from '../components/ToolLayout';
import type { PdfItem } from '../state/workspace';
import type { PageInfo } from '../pages';
import { plural, sourceOf } from './common';

type Mode = 'pages' | 'photos';
type Format = 'jpeg' | 'png' | 'webp';
const EXT: Record<Format, string> = { jpeg: 'jpg', png: 'png', webp: 'webp' };

/** Can this browser save canvases as WebP? (Safari can't.) */
let webp: Promise<boolean> | null = null;
function canWebp(): Promise<boolean> {
  webp ??= new Promise((resolve) => {
    const c = document.createElement('canvas');
    c.width = c.height = 1;
    c.toBlob((b) => resolve(b?.type === 'image/webp'), 'image/webp');
  });
  return webp;
}

/** The largest canvas every browser can draw (Safari's limit is about 16.7 million pixels). */
const MAX_PIXELS = 16_000_000;

/** How many pages to draw at once: fewer when each is a big picture (memory). */
export function lanesFor(size: { width: number; height: number } | undefined, dpi: number): number {
  const px = (size ? size.width * size.height : 612 * 792) * (dpi / 72) ** 2;
  return px > 12e6 ? 1 : px > 5e6 ? 2 : 3;
}

export default function PdfToImage({ page }: { page: PageInfo }) {
  return (
    <SinglePdf page={page} hero={<ToolHero page={page} />}>
      {(item) => <Converter key={item.id} page={page} item={item} />}
    </SinglePdf>
  );
}

function Converter({ page, item }: { page: PageInfo; item: PdfItem }) {
  const [mode, setMode] = useState<Mode>('pages');
  const [format, setFormat] = useState<Format>('jpeg');
  const [dpi, setDpi] = useState(150);
  const [quality, setQuality] = useState(90);
  const [range, setRange] = useState('');
  const [forms, setForms] = useState(true);
  const [hasWebp, setHasWebp] = useState(false);
  const [skipped, setSkipped] = useState(0);
  const job = useJob<File[]>();
  useEffect(() => void canWebp().then(setHasWebp), []);

  const picked = range.trim() ? parseRanges(range, item.pages) : Array.from({ length: item.pages }, (_, i) => i);
  const base = stripExtension(item.name);
  const width = String(item.pages).length;

  const convert = () =>
    job.start(mode === 'pages' ? 'Drawing the pages' : 'Finding the pictures', async ({ progress, signal }) => {
      const list = picked!;
      if (mode === 'photos') {
        const { images, skipped: s } = await runJob({ op: 'extract-images', source: await sourceOf(item), pages: range.trim() ? list : undefined, minSize: 24 }, { onProgress: progress, signal });
        setSkipped(s ?? 0);
        return (images ?? []).map((im) => new File([im.bytes as BlobPart], `${base}-${im.name}`, { type: im.type }));
      }
      let done = 0;
      // A few pages at a time: the next page is drawn while the last one is being saved.
      return mapAtOnce(
        list,
        lanesFor(item.sizes[list[0]], dpi),
        async (i) => {
          const size = item.sizes[i] ?? { width: 612, height: 792 };
          // Points are 1/72 inch; keep the picture within what browsers can draw.
          let scale = dpi / 72;
          const area = size.width * size.height * scale * scale;
          if (area > MAX_PIXELS) scale *= Math.sqrt(MAX_PIXELS / area);
          const { canvas } = await renderPage(item.pdf!, i, { scale, pixelRatio: 1, forms, signal });
          const type = `image/${format}`;
          const blob = await encodeCanvas(canvas, type, quality / 100);
          canvas.width = canvas.height = 0;
          progress(++done / list.length);
          return new File([blob], `${base}-page-${String(i + 1).padStart(width, '0')}.${EXT[format]}`, { type: blob.type || type });
        },
        signal,
      );
    });

  if (job.result) {
    if (!job.result.length) {
      return (
        <div className="pd-work">
          <Notice title="No pictures found" action={<Button size="sm" onClick={job.clear}>Back</Button>}>
            {skipped ? `${plural(skipped, 'picture')} in this PDF are stored in a way that can't be saved as a file. ` : 'This PDF has no photos or pictures inside (its pages may be text and drawings only). '}
            To get each page as a picture, choose “Pages as pictures”.
          </Notice>
        </div>
      );
    }
    return (
      <ResultPanel
        files={job.result}
        from={page.path}
        summary={mode === 'pages' ? `${plural(job.result.length, 'page')} as ${format === 'jpeg' ? 'JPG' : format.toUpperCase()} at ${dpi} dpi.` : `${plural(job.result.length, 'picture')} found${skipped ? `, ${skipped} couldn't be saved` : ''}.`}
        zipName={`${base}-${mode === 'pages' ? 'pages' : 'pictures'}`}
        onBack={job.clear}
      />
    );
  }

  return (
    <div className="pd-work">
      <DocBar item={item} disabled={job.running} />
      <div className="pd-options fl-panel fl-panel-pad">
        <Field label="What to save">
          <Segmented<Mode>
            label="What to save"
            value={mode}
            onChange={setMode}
            options={[
              { value: 'pages', label: 'Pages as pictures' },
              { value: 'photos', label: 'Pictures inside the PDF' },
            ]}
          />
        </Field>
        {mode === 'pages' ? (
          <div className="pd-options-grid">
            <Field label="Format">
              <Segmented<Format>
                label="Format"
                value={format}
                onChange={setFormat}
                options={[
                  { value: 'jpeg', label: 'JPG' },
                  { value: 'png', label: 'PNG' },
                  { value: 'webp', label: 'WebP', disabled: !hasWebp, title: hasWebp ? undefined : "This browser can't save WebP" },
                ]}
              />
            </Field>
            <Field label="Resolution" aside={<span className="fl-num fl-dim">{dpi} dpi</span>}>
              <Segmented<number>
                label="Resolution"
                value={dpi}
                onChange={setDpi}
                options={[
                  { value: 72, label: 'Screen', title: '72 dpi: small files' },
                  { value: 150, label: 'Good', title: '150 dpi: sharp on screens' },
                  { value: 300, label: 'Print', title: '300 dpi: for printing' },
                  { value: 600, label: 'Max', title: '600 dpi: very large files' },
                ]}
              />
            </Field>
            {format !== 'png' && (
              <Field label="Quality" aside={<span className="fl-num fl-dim">{quality}%</span>}>
                <Range value={quality} min={40} max={100} step={5} onChange={setQuality} label="Quality" />
              </Field>
            )}
          </div>
        ) : (
          <p className="fl-hint">Photos and pictures are saved as they are stored in the PDF: JPEGs exactly as they are (no quality lost), others as PNG.</p>
        )}
        <Field label="Pages" hint={`All ${plural(item.pages, 'page')} when left empty. Like “1-3, 5”.`}>
          <input className="fl-input" aria-label="Pages" value={range} placeholder={`1-${item.pages}`} aria-invalid={!!range.trim() && !picked} onChange={(e) => setRange(e.target.value)} />
        </Field>
        {mode === 'pages' && <Switch checked={forms} onChange={setForms} label="Show filled-in form fields" />}
      </div>

      {job.error && <JobError message={job.error} />}
      {job.running ? (
        <JobProgress value={job.progress} label={job.label} onCancel={job.cancel} />
      ) : (
        <div className="pd-cta">
          <Button variant="primary" size="lg" icon={<Images />} disabled={!picked || !picked.length} onClick={() => void convert()}>
            {mode === 'pages' ? `Save ${plural(picked?.length ?? 0, 'page')} as ${format === 'jpeg' ? 'JPG' : format.toUpperCase()}` : 'Find the pictures'}
          </Button>
        </div>
      )}
    </div>
  );
}
