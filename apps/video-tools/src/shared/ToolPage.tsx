import { useRef, useState, type ReactNode } from 'react';
import { ArrowLeft, Download, RotateCcw } from 'lucide-react';
import {
  AppShell,
  BrowserSupport,
  Button,
  DropOverlay,
  DropZone,
  Notice,
  OpenInMenu,
  ProgressBar,
  Toaster,
  toast,
  useBeforeUnload,
  useFileDrop,
  useIncomingFiles,
  useObjectUrl,
  SaveToLibraryButton,
  type LibraryImport,
} from '@framelumo/ui';
import {
  downloadFile,
  filterMedia,
  formatBytes,
  formatDuration,
  isAbortError,
  MEDIA_ACCEPT,
  probe,
  READABLE_FORMATS_TEXT,
  type Capability,
  type MediaInfo,
  type MediaKind,
  type ToolSlug,
} from '@framelumo/media';
import { ACCENT, PAGE, PAGES, type PageId } from '../pages';

/** Layout of every quick tool: header, the tool, links to the other quick tools. */
export function ToolPage({ page, children, required = ['video-decode'], library }: { page: PageId; children: ReactNode; required?: Capability[]; library?: LibraryImport }) {
  return (
    <AppShell
      title={PAGE[page].title}
      icon={`../icons/${page}.svg`}
      accent={ACCENT}
      tool={`video-tools/${page}`}
      library={library}
      actions={
        <a className="fl-btn fl-btn-ghost fl-btn-sm vt-all" href="../">
          <ArrowLeft aria-hidden="true" />
          <span>Quick tools</span>
        </a>
      }
    >
      <BrowserSupport required={required} optional={['storage']} />
      {children}
      <MoreTools current={page} />
      <Toaster />
    </AppShell>
  );
}

function MoreTools({ current }: { current: PageId }) {
  return (
    <nav className="vt-more" aria-label="More quick tools">
      <div className="fl-section-title">More quick tools</div>
      <ul>
        {PAGES.filter((p) => p.path !== current).map((p) => (
          <li key={p.path}>
            <a href={`../${p.path}/`}>
              <img src={`../icons/${p.path}.svg`} alt="" width={28} height={28} />
              <span>
                <strong>{p.title}</strong>
                <span className="fl-dim">{p.description}</span>
              </span>
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}

export interface Hero {
  title: ReactNode;
  text: ReactNode;
}

export function HeroText({ title, text }: Hero) {
  return (
    <div className="fl-hero vt-hero">
      <h2>{title}</h2>
      <p>{text}</p>
    </div>
  );
}

/** One media file at a time: drop, paste, pick or receive from another tool; probed on open. */
export function useMediaFile(kinds: MediaKind[] = ['video']) {
  const [file, setFile] = useState<File | null>(null);
  const [info, setInfo] = useState<MediaInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const open = async (files: File[]) => {
    const f = filterMedia(files, kinds)[0];
    if (!f) {
      toast(`Choose a ${kinds.join(' or ')} file.`, { tone: 'error' });
      return;
    }
    setFile(f);
    setInfo(null);
    setError(null);
    try {
      const i = await probe(f);
      if (kinds.length === 1 && kinds[0] === 'video' && !i.video) throw new Error(`"${f.name}" has no video in it.`);
      setInfo(i);
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const dragging = useFileDrop((f) => void open(f), { accept: MEDIA_ACCEPT, multiple: false, disabled: busy });
  useIncomingFiles((r) => void open(r.files));
  useBeforeUnload(busy, 'The file is still being processed.');

  const reset = () => {
    setFile(null);
    setInfo(null);
    setError(null);
  };
  /** Opening files kept in My files. */
  const library: LibraryImport = { accept: kinds, onFiles: (f) => void open(f) };
  return { file, info, error, open, reset, dragging, busy, setBusy, library };
}

export function FilePicker({
  onFiles,
  dragging,
  title = 'Drop a video here',
  multiple = false,
  library,
  page,
}: {
  onFiles: (f: File[]) => void;
  dragging: boolean;
  title?: string;
  multiple?: boolean;
  library?: LibraryImport;
  page?: PageId;
}) {
  return (
    <>
      <DropOverlay visible={dragging} label="Drop to open" />
      <DropZone
        onFiles={onFiles}
        accept={MEDIA_ACCEPT}
        multiple={multiple}
        active={dragging}
        title={title}
        hint="or click to choose. Nothing is uploaded"
        formats={`Reads ${READABLE_FORMATS_TEXT}`}
        buttonLabel={multiple ? 'Choose videos' : 'Choose a video'}
        library={library}
        tool={page ? `video-tools/${page}` : undefined}
      />
    </>
  );
}

export function FileHeader({ file, info, onClose, disabled }: { file: File; info: MediaInfo | null; onClose: () => void; disabled?: boolean }) {
  return (
    <div className="vt-file fl-panel">
      <div className="vt-file-body">
        <div className="vt-file-name" title={file.name}>
          {file.name}
        </div>
        <div className="fl-dim vt-file-meta">
          {info
            ? [formatDuration(info.duration), formatBytes(file.size), info.video ? `${info.video.width}×${info.video.height}` : null, info.audio ? null : 'no sound'].filter(Boolean).join(' · ')
            : 'Reading file…'}
        </div>
      </div>
      <Button size="sm" variant="ghost" icon={<RotateCcw />} onClick={onClose} disabled={disabled}>
        Another file
      </Button>
    </div>
  );
}

/** Runs a job with progress and cancel, keeping the result. */
export function useJob() {
  const [progress, setProgress] = useState<number | null>(null);
  const [result, setResult] = useState<File | null>(null);
  const [error, setError] = useState<string | null>(null);
  const controller = useRef<AbortController | null>(null);

  /** Runs `job`; resolves with its file, or its error message (also shown on the page). */
  const start = async (job: (run: { onProgress: (p: number) => void; signal: AbortSignal }) => Promise<File>): Promise<{ file: File | null; error: string | null }> => {
    controller.current?.abort();
    const c = new AbortController();
    controller.current = c;
    setResult(null);
    setError(null);
    setProgress(0);
    try {
      const out = await job({ onProgress: (p) => setProgress(p), signal: c.signal });
      if (c.signal.aborted) return { file: null, error: 'Canceled.' };
      setResult(out);
      return { file: out, error: null };
    } catch (e) {
      if (isAbortError(e)) return { file: null, error: 'Canceled.' };
      setError((e as Error).message);
      return { file: null, error: (e as Error).message };
    } finally {
      if (controller.current === c) {
        controller.current = null;
        setProgress(null);
      }
    }
  };
  const cancel = () => controller.current?.abort();
  const clear = () => {
    cancel();
    setResult(null);
    setError(null);
  };
  return { start, cancel, clear, progress, running: progress !== null, result, error };
}

export function JobProgress({ value, label, onCancel }: { value: number; label: string; onCancel: () => void }) {
  return (
    <div className="vt-progress">
      <ProgressBar value={value} label={label} />
      <div className="vt-progress-row">
        <span className="fl-dim fl-num">
          {label} {Math.round(value * 100)}%
        </span>
        <Button size="sm" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </div>
  );
}

export function JobError({ message }: { message: string }) {
  return (
    <Notice tone="error" title="That didn’t work">
      {message}
    </Notice>
  );
}

/** The finished file: preview, download, and other tools to continue in. */
export function ResultPanel({ file, from, note }: { file: File; from: ToolSlug; note?: ReactNode }) {
  const url = useObjectUrl(file);
  const kind = file.type.split('/')[0];
  return (
    <div className="vt-result fl-panel fl-panel-pad">
      <div className="fl-section-title">Result</div>
      {url && kind === 'video' && <video src={url} controls playsInline className="vt-result-video" />}
      {url && kind === 'audio' && <audio src={url} controls className="vt-result-audio" />}
      <div className="vt-result-row">
        <span className="fl-dim">
          {file.name} · {formatBytes(file.size)}
        </span>
        <div className="fl-btn-row">
          <OpenInMenu file={file} from={from} variant="ghost" save={false} />
          <SaveToLibraryButton size="md" file={file} from={from} />
          <Button variant="primary" icon={<Download />} onClick={() => downloadFile(file, file.name)}>
            Download
          </Button>
        </div>
      </div>
      {note && <p className="fl-hint">{note}</p>}
    </div>
  );
}
