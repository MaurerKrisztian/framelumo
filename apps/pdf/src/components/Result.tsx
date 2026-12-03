import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { ArrowRight, Check, Download, FileArchive, RotateCcw, Undo2 } from 'lucide-react';
import { Button, OpenInMenu, SaveToLibraryButton, Spinner, useObjectUrl } from '@framelumo/ui';
import { downloadFile } from '@framelumo/media/download';
import { formatBytes, stripExtension } from '@framelumo/media/format';
import { createZip } from '@framelumo/media/zip';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { canvasBlob, openPdf, renderPage } from '../lib/pdfjs';
import { toolIcon } from '../lib/paths';
import { PAGE, slugOf, type PageId } from '../pages';
import { navigate } from '../router';
import { workspace } from '../state/workspace';

/** Tools worth suggesting after each other, most useful first. */
const NEXT: PageId[] = ['compress-pdf', 'edit-pdf', 'sign-pdf', 'protect-pdf', 'merge-pdf', 'organize-pdf', 'add-page-numbers', 'watermark-pdf', 'split-pdf', 'pdf-to-image'];

/** Opens a result in another PDF tool, in place. */
export function continueWith(file: File, to: PageId) {
  workspace.add([file], { replace: true });
  navigate(to);
}

/** First page and page count of a PDF, for My files. */
async function pdfDetails(file: File): Promise<{ thumb?: Blob; pages?: number }> {
  const pdf = await openPdf(new Uint8Array(await file.arrayBuffer()));
  try {
    const { canvas } = await renderPage(pdf, 0, { width: 320, pixelRatio: 1 });
    return { thumb: await canvasBlob(canvas, 'image/jpeg', 0.8), pages: pdf.numPages };
  } finally {
    void pdf.loadingTask.destroy();
  }
}

function PdfPreview({ file, onPages }: { file: File; onPages?: (n: number) => void }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    let doc: PDFDocumentProxy | null = null;
    let made: string | null = null;
    void (async () => {
      try {
        doc = await openPdf(new Uint8Array(await file.arrayBuffer()));
        if (!alive) return;
        onPages?.(doc.numPages);
        const { canvas } = await renderPage(doc, 0, { width: 240 });
        made = URL.createObjectURL(await canvasBlob(canvas, 'image/jpeg', 0.85));
        if (alive) setUrl(made);
      } catch {
        // A protected result can't be previewed without its password; that's fine.
      }
    })();
    return () => {
      alive = false;
      if (made) URL.revokeObjectURL(made);
      void (doc as PDFDocumentProxy | null)?.loadingTask.destroy();
    };
  }, [file]);
  return <div className="pd-result-thumb">{url ? <img src={url} alt="First page of the result" /> : <Spinner />}</div>;
}

function ImagePreview({ file }: { file: File }) {
  const url = useObjectUrl(file);
  return <div className="pd-result-thumb">{url && <img src={url} alt="" />}</div>;
}

export interface ResultProps {
  files: File[];
  from: PageId;
  /** Shown under the title, e.g. "2.4 MB → 640 kB (−73%)". */
  summary?: ReactNode;
  /** Name of the ZIP when there are several files. */
  zipName?: string;
  /** Back to the tool's settings, keeping the open file. */
  onBack?: () => void;
  /** Hide "Continue with" (e.g. protected results). */
  noContinue?: boolean;
  children?: ReactNode;
}

/** The finished file(s): preview, download, keep, and the next step. */
export function ResultPanel({ files, from, summary, zipName = 'files', onBack, noContinue, children }: ResultProps) {
  const [pages, setPages] = useState<number | null>(null);
  const [zipping, setZipping] = useState(false);
  const single = files.length === 1 ? files[0] : null;
  const isPdf = single?.type === 'application/pdf';
  const total = useMemo(() => files.reduce((n, f) => n + f.size, 0), [files]);
  const next = NEXT.filter((id) => id !== from).slice(0, 6);

  const downloadAll = async () => {
    setZipping(true);
    try {
      const zip = await createZip(files.map((f) => ({ name: f.name, blob: f })));
      downloadFile(zip, `${zipName}.zip`);
    } finally {
      setZipping(false);
    }
  };

  return (
    <section className="pd-result fl-panel fl-panel-pad" aria-label="Result">
      <div className="pd-result-head">
        <Check aria-hidden="true" className="pd-result-check" />
        <div>
          <h3>{single ? 'Your file is ready' : `${files.length} files are ready`}</h3>
          {summary && <p className="fl-dim">{summary}</p>}
        </div>
      </div>

      {single ? (
        <div className="pd-result-body">
          {isPdf ? <PdfPreview file={single} onPages={setPages} /> : single.type.startsWith('image/') ? <ImagePreview file={single} /> : null}
          <div className="pd-result-main">
            <div className="pd-result-name" title={single.name}>
              {single.name}
            </div>
            <div className="fl-dim fl-num">
              {[formatBytes(single.size), isPdf && pages ? `${pages} ${pages === 1 ? 'page' : 'pages'}` : null].filter(Boolean).join(' · ')}
            </div>
            <div className="fl-btn-row pd-result-actions">
              <Button variant="primary" size="lg" icon={<Download />} onClick={() => downloadFile(single, single.name)}>
                Download
              </Button>
              <SaveToLibraryButton size="lg" file={single} from={slugOf(from)} details={isPdf ? () => pdfDetails(single) : undefined} />
              <OpenInMenu file={single} from={slugOf(from)} save={false} size="lg" variant="ghost" />
            </div>
          </div>
        </div>
      ) : (
        <>
          <ul className="pd-result-list">
            {files.map((f) => (
              <li key={f.name}>
                <span className="pd-result-list-name" title={f.name}>
                  {f.name}
                </span>
                <span className="fl-dim fl-num">{formatBytes(f.size)}</span>
                <Button size="sm" variant="ghost" iconOnly icon={<Download />} title={`Download ${f.name}`} onClick={() => downloadFile(f, f.name)} />
              </li>
            ))}
          </ul>
          <div className="fl-btn-row pd-result-actions">
            <Button variant="primary" size="lg" icon={<FileArchive />} loading={zipping} onClick={() => void downloadAll()}>
              Download all (ZIP, {formatBytes(total)})
            </Button>
          </div>
        </>
      )}

      {children}

      {single && isPdf && !noContinue && (
        <div className="pd-next">
          <div className="fl-section-title">Continue with</div>
          <div className="pd-next-list">
            {next.map((id) => (
              <button key={id} type="button" className="pd-chip" onClick={() => continueWith(single, id)}>
                <img src={toolIcon(id)} alt="" width={18} height={18} />
                {PAGE[id].short}
                <ArrowRight aria-hidden="true" />
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="pd-result-foot">
        {onBack && (
          <Button variant="ghost" icon={<Undo2 />} onClick={onBack}>
            Back to settings
          </Button>
        )}
        <Button variant="ghost" icon={<RotateCcw />} onClick={() => workspace.clear()}>
          Start over with another file
        </Button>
      </div>
    </section>
  );
}

/** A result file name: "report.pdf" → "report-compressed.pdf". */
export function outName(source: string, suffix: string, ext = 'pdf'): string {
  const base = stripExtension(source).replace(/[\\/:*?"<>|]+/g, '-').trim() || 'document';
  return `${base}${suffix ? `-${suffix}` : ''}.${ext}`;
}

/** A PDF made by the worker, as a File. */
export function pdfFile(bytes: Uint8Array, name: string): File {
  return new File([bytes as BlobPart], name, { type: 'application/pdf' });
}
