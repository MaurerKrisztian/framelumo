import { useEffect, useRef, useState, type ReactNode } from 'react';
import { FileText, KeyRound, Lock, Plus, X } from 'lucide-react';
import { Button, DropZone, Notice, Select, Spinner, pickFiles } from '@framelumo/ui';
import { formatBytes } from '@framelumo/media/format';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import { thumbnail } from '../lib/pdfjs';
import { linkTo } from '../router';
import { useActivePdf, useWorkspace, workspace, type PdfItem, type WorkItem } from '../state/workspace';
import { ACCEPT_ALL, LIBRARY, openFiles } from './ToolLayout';
import type { PageInfo } from '../pages';

export const PDF_ACCEPT = 'application/pdf,.pdf';
export const IMAGE_ACCEPT = 'image/*,.heic,.heif';

/** The big "drop a PDF here" area shown before a file is open. */
export function FileGate({ page, title, multiple = false, accept, hint, formats }: { page: PageInfo; title?: ReactNode; multiple?: boolean; accept?: string; hint?: ReactNode; formats?: ReactNode }) {
  const images = page.accepts.includes('image');
  const pdfs = page.accepts.includes('pdf');
  return (
    <DropZone
      onFiles={(f) => void openFiles(f)}
      accept={accept ?? (images && pdfs ? ACCEPT_ALL : images ? IMAGE_ACCEPT : PDF_ACCEPT)}
      multiple={multiple}
      title={title ?? (pdfs ? (multiple ? 'Drop PDFs here' : 'Drop a PDF here') : 'Drop pictures here')}
      hint={hint ?? 'or click to choose. Nothing is uploaded'}
      formats={formats ?? (images && pdfs ? 'PDF, JPG, PNG, WebP, HEIC and more' : images ? 'JPG, PNG, WebP, GIF, BMP, HEIC (where the browser reads it)' : 'PDF files, password-protected ones too')}
      buttonLabel={pdfs ? (multiple ? 'Choose PDFs' : 'Choose a PDF') : 'Choose pictures'}
      library={{ ...LIBRARY, multiple }}
      tool={`pdf/${page.path}`}
    />
  );
}

/** Asks for the password of a protected PDF. */
export function PasswordPrompt({ item }: { item: PdfItem }) {
  const [pw, setPw] = useState('');
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (item.wrongPassword) {
      setBusy(false);
      input.current?.select();
    }
  }, [item.wrongPassword, item.status]);
  return (
    <form
      className="pd-password fl-panel fl-panel-pad"
      onSubmit={(e) => {
        e.preventDefault();
        if (!pw) return;
        setBusy(true);
        void workspace.unlock(item.id, pw).finally(() => setBusy(false));
      }}
    >
      <div className="pd-password-icon">
        <Lock aria-hidden="true" />
      </div>
      <div className="pd-password-body">
        <strong>“{item.name}” is protected with a password</strong>
        <p className="fl-dim">Type it to open the file. It stays on this device.</p>
        <div className="pd-password-row">
          <input
            ref={input}
            className="fl-input"
            type="password"
            autoComplete="off"
            autoFocus
            aria-label="Password"
            placeholder="Password"
            value={pw}
            aria-invalid={item.wrongPassword || undefined}
            onChange={(e) => setPw(e.target.value)}
          />
          <Button type="submit" variant="primary" icon={<KeyRound />} loading={busy}>
            Open
          </Button>
        </div>
        {item.wrongPassword && <p className="pd-error">That password is not right. Try again.</p>}
      </div>
    </form>
  );
}

/** A page picture that is drawn when it scrolls into view. */
export function PageThumb({ pdf, index, width = 160, rotate = 0, alt = '' }: { pdf: PDFDocumentProxy; index: number; width?: number; rotate?: number; alt?: string }) {
  const [url, setUrl] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let alive = true;
    setUrl(null);
    const el = ref.current;
    if (!el) return;
    // Asked for while near the screen; a page scrolled past before its turn is dropped from the
    // line, so jumping through a long PDF draws the pages in view first.
    let wanted: AbortController | null = null;
    const io = new IntersectionObserver(
      (entries) => {
        const near = entries[entries.length - 1].isIntersecting;
        if (near && !wanted) {
          const w = (wanted = new AbortController());
          thumbnail(pdf, index, width, { signal: w.signal }).then(
            (u) => {
              if (!alive) return;
              io.disconnect();
              setUrl(u);
            },
            () => {
              if (wanted === w) wanted = null;
            },
          );
        } else if (!near && wanted) {
          wanted.abort();
          wanted = null;
        }
      },
      { rootMargin: '400px' },
    );
    io.observe(el);
    return () => {
      alive = false;
      io.disconnect();
      wanted?.abort();
    };
  }, [pdf, index, width]);
  return (
    <div className="pd-thumb-img" ref={ref}>
      {url ? <img src={url} alt={alt} decoding="async" style={rotate ? { transform: `rotate(${rotate}deg)` } : undefined} draggable={false} /> : <Spinner />}
    </div>
  );
}

/** The open PDF of a single-file tool: name, details, switch between open files, open another. */
export function DocBar({ item, disabled, extra }: { item: PdfItem; disabled?: boolean; extra?: ReactNode }) {
  const items = useWorkspace().filter((x): x is PdfItem => x.kind === 'pdf');
  return (
    <div className="pd-docbar fl-panel">
      <FileText aria-hidden="true" className="pd-docbar-icon" />
      <div className="pd-docbar-body">
        {items.length > 1 ? (
          <Select<string> label="Open file" value={item.id} onChange={(id) => workspace.setActive(id)} disabled={disabled} options={items.map((x) => ({ value: x.id, label: x.name }))} />
        ) : (
          <div className="pd-docbar-name" title={item.name}>
            {item.name}
          </div>
        )}
        <div className="fl-dim pd-docbar-meta">
          {[item.status === 'ready' ? `${item.pages} ${item.pages === 1 ? 'page' : 'pages'}` : item.status === 'opening' ? 'Opening…' : null, formatBytes(item.file.size), item.protected ? 'protected' : null].filter(Boolean).join(' · ')}
        </div>
      </div>
      {extra}
      <Button
        size="sm"
        variant="ghost"
        icon={<Plus />}
        disabled={disabled}
        onClick={() =>
          void pickFiles(PDF_ACCEPT, false).then((f) => {
            if (f.length) openFiles(f);
          })
        }
      >
        Open another
      </Button>
      <Button size="sm" variant="ghost" iconOnly icon={<X />} title="Close this file" disabled={disabled} onClick={() => workspace.remove(item.id)} />
    </div>
  );
}

/**
 * Everything a single-PDF tool shows before its own UI: the drop zone, opening, password and error
 * states. Renders `children(item)` once a PDF is open and ready.
 */
export function SinglePdf({ page, children, hero }: { page: PageInfo; children: (item: PdfItem) => ReactNode; hero?: ReactNode }) {
  const items = useWorkspace();
  const active = useActivePdf();
  if (!active) {
    const pictures = items.filter((x) => x.kind === 'image');
    return (
      <>
        {hero}
        {pictures.length > 0 && (
          <Notice title={`${page.title} works on PDFs`} action={<a {...linkTo('image-to-pdf')}>Make a PDF from your {pictures.length === 1 ? 'picture' : `${pictures.length} pictures`}</a>}>
            You have {pictures.length === 1 ? 'a picture' : 'pictures'} open. Turn {pictures.length === 1 ? 'it' : 'them'} into a PDF first, or open a PDF.
          </Notice>
        )}
        <FileGate page={page} />
      </>
    );
  }
  if (active.status === 'opening') {
    return (
      <div className="pd-loading">
        <Spinner label="Opening the PDF" />
        <span className="fl-dim">Opening “{active.name}”…</span>
      </div>
    );
  }
  if (active.status === 'locked') return <PasswordPrompt item={active} />;
  if (active.status === 'error') {
    return (
      <>
        <Notice tone="error" title={`“${active.name}” can't be opened`} action={<Button size="sm" onClick={() => workspace.remove(active.id)}>Choose another file</Button>}>
          {active.error}
        </Notice>
      </>
    );
  }
  return <>{children(active)}</>;
}

/** A small card for a file in a list (merge, pictures). */
export function FileCardInfo({ item }: { item: WorkItem }) {
  return (
    <span className="pd-card-info">
      <span className="pd-card-name" title={item.name}>
        {item.name}
      </span>
      <span className="fl-dim pd-card-meta">
        {item.kind === 'pdf'
          ? item.status === 'ready'
            ? `${item.pages} ${item.pages === 1 ? 'page' : 'pages'} · ${formatBytes(item.file.size)}`
            : item.status === 'locked'
              ? 'Needs its password'
              : item.status === 'error'
                ? "Can't be opened"
                : 'Opening…'
          : `${item.width && item.height ? `${item.width}×${item.height} · ` : ''}${formatBytes(item.file.size)}`}
      </span>
    </span>
  );
}
