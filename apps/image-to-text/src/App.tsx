import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  Camera,
  ChevronLeft,
  ChevronRight,
  ClipboardCopy,
  Copy,
  Cpu,
  Download,
  FilePlus2,
  FileSearch,
  FileText,
  Languages,
  Lock,
  MousePointerSquareDashed,
  ScanText,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import {
  AppShell,
  BrowserSupport,
  Button,
  DropOverlay,
  DropZone,
  Field,
  Notice,
  OpenInMenu,
  ProgressBar,
  Segmented,
  Select,
  Spinner,
  Switch,
  Toaster,
  pickFiles,
  toast,
  useBeforeUnload,
  useFileDrop,
  useHotkey,
  useIncomingFiles,
  usePersistentState,
  useWebMcpTools,
  type LazyFile,
  type LibraryImport,
} from '@framelumo/ui';
import { copyText, downloadFile } from '@framelumo/media/download';
import { formatBytes } from '@framelumo/media/format';
import { findGpu } from '@framelumo/media/gpu';
import { isModelCached } from '@framelumo/media/models';
import { filterMedia } from '@framelumo/media/tools';
import { pageText } from './engine/layout';
import { downloadMb, isLangId, isQuality, LANG_IDS, LANGS, langForLocale, modelFiles, type LangId, type Quality } from './engine/models';
import { arrange } from './engine/pipeline';
import { allText, combinedPdf, isDone, jobWords, searchablePdf, textFile, textOfJob, textOfPage, textZip } from './output';
import {
  addFiles,
  clearJobs,
  configure,
  passwordOf,
  readOwnTextPages,
  removeJob,
  retryJob,
  retryModel,
  select,
  showPage,
  stop,
  unlock,
  useStore,
  type Job,
  type ModelPhase,
  type PageState,
} from './store';
import { TextPanel } from './TextPanel';
import { Viewer } from './Viewer';

/** The tools for AI agents (WebMCP), loaded only in browsers that support it. */
const loadAgentTools = () => import('./webmcp');

const ACCENT: [string, string] = ['#34d399', '#38bdf8'];
const ACCEPT = 'image/*,.heic,.heif,.avif,.webp,.tif,.tiff,.pdf,application/pdf';

export interface Prefs {
  lang: LangId;
  quality: Quality;
  gpu: boolean;
  /** Keep the lines as they are on the page (off: lines of a paragraph are joined). */
  keepLines: boolean;
}

const isPrefs = (v: unknown): v is Prefs => {
  const p = v as Prefs;
  return !!p && typeof p === 'object' && isLangId(p.lang) && isQuality(p.quality) && typeof p.gpu === 'boolean' && typeof p.keepLines === 'boolean';
};

/** Shorter than `covers`, for under the menu. */
const LANG_HINTS: Record<LangId, string> = {
  auto: 'Over 40 languages written in Latin letters, plus Chinese and Japanese.',
  cyrillic: 'Russian, Ukrainian, Belarusian, Bulgarian, Serbian, Kazakh and more, plus English.',
  greek: 'Greek, plus English.',
  korean: 'Korean, plus English.',
  arabic: 'Arabic, Persian, Urdu, Kurdish and Pashto, read right to left, plus English.',
  devanagari: 'Hindi, Marathi, Nepali and Sanskrit, plus English.',
  thai: 'Thai, plus English.',
  tamil: 'Tamil, plus English.',
  telugu: 'Telugu, plus English.',
};

const QUALITY_LABEL: Record<Quality, string> = { standard: 'Fast', best: 'Best' };

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
const PASTE_KEYS = isMac ? '⌘V' : 'Ctrl+V';

function useTouch(): boolean {
  const [touch, setTouch] = useState(() => typeof matchMedia !== 'undefined' && matchMedia('(pointer: coarse)').matches);
  useEffect(() => {
    if (typeof matchMedia === 'undefined') return;
    const m = matchMedia('(pointer: coarse)');
    const on = () => setTouch(m.matches);
    m.addEventListener('change', on);
    return () => m.removeEventListener('change', on);
  }, []);
  return touch;
}

/** Takes a photo with the camera (phones and tablets), or picks one. */
function takePhoto(): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'image/*';
    input.setAttribute('capture', 'environment');
    input.addEventListener('change', () => resolve([...(input.files ?? [])]), { once: true });
    input.addEventListener('cancel', () => resolve([]), { once: true });
    input.click();
  });
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

async function copy(text: string, what: string) {
  if (!text.trim()) {
    toast('There is no text to copy yet.');
    return;
  }
  if (await copyText(text)) toast(`${what} copied: ${plural((text.match(/\S+/g) ?? []).length, 'word')}.`, { tone: 'success' });
  else toast('The text couldn’t be copied. Select it and press Ctrl+C instead.', { tone: 'error' });
}

export function App() {
  const { jobs, selected, page: pageIndex, model } = useStore();
  const [prefs, setPrefs] = usePersistentState<Prefs>(
    'framelumo.ocr.prefs',
    { lang: langForLocale(typeof navigator !== 'undefined' ? navigator.language : undefined), quality: 'standard', gpu: true, keepLines: false },
    isPrefs,
  );
  const [hasGpu, setHasGpu] = useState<boolean | null>(null);
  const [cached, setCached] = useState<Record<Quality, boolean>>({ standard: false, best: false });

  // Before anything is read: the settings the pages are read with.
  useEffect(() => configure(prefs.lang, prefs.quality, prefs.gpu), [prefs.lang, prefs.quality, prefs.gpu]);
  useEffect(() => {
    let alive = true;
    void findGpu().then((g) => alive && setHasGpu(!!g));
    return () => {
      alive = false;
    };
  }, []);
  useEffect(() => {
    let alive = true;
    const has = async (q: Quality) => (await Promise.all(modelFiles(prefs.lang, q).map((f) => isModelCached(f.url)))).every(Boolean);
    void Promise.all([has('standard'), has('best')]).then(([standard, best]) => alive && setCached({ standard, best }));
    return () => {
      alive = false;
    };
  }, [prefs.lang, model.phase]);

  const onFiles = useCallback((files: File[]) => void addFiles(files), []);
  const library: LibraryImport = { accept: ['image', 'pdf'], onFiles, multiple: true };
  const dragging = useFileDrop(onFiles, { accept: ACCEPT }, (bad) => toast(`${bad[0].name} isn’t a picture or a PDF.`, { tone: 'error' }));
  useIncomingFiles((r) => {
    const files = filterMedia(r.files, ['image', 'pdf']);
    if (files.length) onFiles(files);
  });

  const busy = jobs.some((j) => j.pages.some((p) => p.status === 'queued' || p.status === 'running') && !j.password && !j.error);
  useBeforeUnload(busy, 'Text is still being read.');

  useWebMcpTools(loadAgentTools, (m) => m.ocrTools({ prefs, setPrefs: (p) => setPrefs((prev) => ({ ...prev, ...p })) }));

  const set = (p: Partial<Prefs>) => setPrefs((prev) => ({ ...prev, ...p }));
  const job = jobs.find((j) => j.id === selected) ?? null;

  return (
    <AppShell title="Image to Text" icon="./favicon.svg" accent={ACCENT} tool="image-to-text" library={library}>
      <DropOverlay visible={dragging} label="Drop to read the text" />
      <BrowserSupport required={['wasm-simd', 'offscreen-canvas']} optional={['webgpu']} />
      {jobs.length === 0 ? (
        <Landing onFiles={onFiles} dragging={dragging} library={library} lang={prefs.lang} onLang={(lang) => set({ lang })} />
      ) : (
        <div className="ocr-work">
          <ModelStatus phase={model} prefs={prefs} cached={cached[prefs.quality]} />
          <FileStrip jobs={jobs} selected={selected} busy={busy} onFiles={onFiles} />
          <Settings prefs={prefs} set={set} cached={cached} hasGpu={hasGpu} model={model} />
          {job ? (
            <JobView key={job.id} job={job} pageIndex={Math.min(pageIndex, job.pages.length - 1)} prefs={prefs} set={set} />
          ) : (
            <div className="fl-empty">Choose a file</div>
          )}
          {jobs.length > 1 && <BatchActions jobs={jobs} keepLines={prefs.keepLines} />}
        </div>
      )}
      <Toaster />
    </AppShell>
  );
}

// ---------------------------------------------------------------------------
// Models
// ---------------------------------------------------------------------------

function ModelStatus({ phase, prefs, cached }: { phase: ModelPhase; prefs: Prefs; cached: boolean }) {
  const mb = downloadMb(prefs.lang, prefs.quality);
  if (phase.phase === 'downloading')
    return (
      <div className="ocr-model" role="status">
        <div className="ocr-model-row">
          <Sparkles aria-hidden="true" />
          <span>
            Downloading the text reader ({formatBytes(phase.total || mb * 1e6)}). This happens once; after that it works offline.
          </span>
        </div>
        <ProgressBar value={phase.total ? Math.min(1, phase.loaded / phase.total) : null} label="Download" />
      </div>
    );
  if (phase.phase === 'loading')
    return (
      <div className="ocr-model" role="status">
        <div className="ocr-model-row">
          <Spinner /> <span>{cached ? 'Starting the text reader…' : `Getting the text reader ready (${mb} MB, downloaded once)…`}</span>
        </div>
      </div>
    );
  if (phase.phase === 'error')
    return (
      <div className="ocr-model-error">
        <Notice
          tone="error"
          title="The text reader couldn’t start"
          action={
            <Button size="sm" variant="secondary" onClick={retryModel}>
              Try again
            </Button>
          }
        >
          {phase.message}
        </Notice>
      </div>
    );
  return null;
}

// ---------------------------------------------------------------------------
// Files
// ---------------------------------------------------------------------------

function jobStatus(j: Job): 'done' | 'running' | 'queued' | 'error' | 'locked' {
  if (j.error) return 'error';
  if (j.password) return 'locked';
  if (j.pages.some((p) => p.status === 'running')) return 'running';
  if (j.pages.some((p) => p.status === 'queued')) return 'queued';
  if (j.pages.some((p) => p.status === 'error')) return 'error';
  return 'done';
}

function FileStrip({ jobs, selected, busy, onFiles }: { jobs: Job[]; selected: string | null; busy: boolean; onFiles: (f: File[]) => void }) {
  return (
    <div className="ocr-files">
      <ul className="ocr-strip" aria-label="Files">
        {jobs.map((j) => {
          const status = jobStatus(j);
          const read = j.pages.filter((p) => p.status === 'done').length;
          return (
            <li key={j.id} className={`ocr-file is-${status}${j.id === selected ? ' is-selected' : ''}`}>
              <button type="button" className="ocr-file-main" onClick={() => select(j.id)} title={j.file.name} aria-pressed={j.id === selected}>
                <span className="ocr-file-thumb">{j.url ? <img src={j.url} alt="" loading="lazy" /> : <FileText aria-hidden="true" />}</span>
                <span className="ocr-file-text">
                  <span className="ocr-file-name">{j.file.name}</span>
                  <span className="ocr-file-sub">
                    {status === 'running' || status === 'queued' ? (
                      j.kind === 'pdf' && j.pages.length > 1 ? (
                        `${read} of ${j.pages.length} pages`
                      ) : status === 'running' ? (
                        'Reading…'
                      ) : (
                        'Waiting…'
                      )
                    ) : status === 'locked' ? (
                      'Needs its password'
                    ) : status === 'error' ? (
                      j.error ? 'Couldn’t be opened' : 'Not fully read'
                    ) : (
                      `${plural(jobWords(j), 'word')}${j.kind === 'pdf' ? ` · ${plural(j.pages.length, 'page')}` : ''}`
                    )}
                  </span>
                </span>
                {status === 'running' && <Spinner />}
                {status === 'error' && <AlertTriangle className="ocr-file-warn" aria-label="Problem" />}
                {status === 'locked' && <Lock className="ocr-file-warn" aria-label="Protected" />}
              </button>
              <button type="button" className="ocr-file-x" title={`Remove ${j.file.name}`} aria-label={`Remove ${j.file.name}`} onClick={() => removeJob(j.id)}>
                <X aria-hidden="true" />
              </button>
            </li>
          );
        })}
      </ul>
      <div className="fl-btn-row ocr-files-actions">
        {busy && (
          <Button size="sm" variant="ghost" onClick={stop}>
            Stop
          </Button>
        )}
        <Button size="sm" variant="secondary" icon={<FilePlus2 />} onClick={async () => onFiles(await pickFiles(ACCEPT))}>
          Add files
        </Button>
        <Button size="sm" variant="ghost" icon={<Trash2 />} onClick={clearJobs}>
          Clear
        </Button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// One file
// ---------------------------------------------------------------------------

function JobView({ job, pageIndex, prefs, set }: { job: Job; pageIndex: number; prefs: Prefs; set: (p: Partial<Prefs>) => void }) {
  const page = job.pages[pageIndex] ?? job.pages[0];
  const [active, setActive] = useState<ReadonlySet<number>>(new Set());
  const [focus, setFocus] = useState<number[] | null>(null);
  const [picked, setPicked] = useState<number[]>([]);
  const pages = job.pages.length;

  // A new page, or the page read again: nothing is picked.
  useEffect(() => {
    setActive(new Set());
    setFocus(null);
    setPicked([]);
  }, [job.id, page.index, page.result]);

  useHotkey('ArrowLeft', () => pageIndex > 0 && showPage(pageIndex - 1), { enabled: pages > 1 });
  useHotkey('ArrowRight', () => pageIndex < pages - 1 && showPage(pageIndex + 1), { enabled: pages > 1 });

  const onPick = (lines: number[], box: boolean) => {
    setActive(new Set(lines));
    if (box) {
      setPicked(lines);
      return;
    }
    setPicked([]);
    if (lines.length) setFocus([...lines]);
  };

  const copyPicked = () => {
    const r = page.result;
    if (!r || !picked.length) return;
    const rtl = page.source === 'ocr' && !!page.settings && !!LANGS[page.settings.lang].rtl;
    const sub = arrange(
      picked.map((i) => r.lines[i]),
      rtl,
    );
    void copy(pageText(sub, prefs.keepLines).text, picked.length === 1 ? 'Line' : 'Lines');
  };

  if (job.password) return <PasswordPrompt job={job} />;

  return (
    <>
      {job.error && (
        <Notice
          tone="error"
          title="This file couldn’t be opened"
          action={
            <Button size="sm" variant="secondary" onClick={() => retryJob(job.id)}>
              Try again
            </Button>
          }
        >
          {job.error}
        </Notice>
      )}
      {!job.error && (
        <div className="ocr-panes">
          <section className="ocr-pane-page" aria-label="Page">
            <Viewer job={job} page={page} active={active} onPick={onPick} picked={picked.length} onCopyPicked={copyPicked} />
            {pages > 1 && <Pager job={job} index={pageIndex} />}
          </section>
          <section className="ocr-pane-text" aria-label="Text">
            <JobActions job={job} page={page} keepLines={prefs.keepLines} />
            <PageNotices job={job} page={page} />
            <TextPanel job={job} page={page} keepLines={prefs.keepLines} onKeepLines={(keepLines) => set({ keepLines })} focus={focus} onSelectLines={(l) => setActive(new Set(l))} />
          </section>
        </div>
      )}
    </>
  );
}

function PageNotices({ job, page }: { job: Job; page: PageState }) {
  if (page.status === 'error')
    return (
      <Notice
        tone={page.error === 'Stopped.' ? 'info' : 'error'}
        title={page.error === 'Stopped.' ? 'Stopped' : 'This page couldn’t be read'}
        action={
          <Button size="sm" variant="secondary" onClick={() => retryJob(job.id)}>
            {page.error === 'Stopped.' ? 'Read it' : 'Try again'}
          </Button>
        }
      >
        {page.error === 'Stopped.' ? 'Reading was stopped before this page.' : page.error}
      </Notice>
    );
  if (page.status === 'done' && page.source === 'pdf') {
    const own = job.pages.filter((p) => p.source === 'pdf').length;
    return (
      <div className="ocr-own-text">
        <span>
          <FileSearch aria-hidden="true" />
          {own > 1 && own === job.pages.length
            ? 'This PDF has text of its own, so it’s used as it is.'
            : own > 1
              ? `This page and ${own - 1} more have text of their own, so it’s used as it is.`
              : 'This page has text of its own, so it’s used as it is.'}
        </span>
        <Button size="sm" variant="ghost" onClick={() => readOwnTextPages(job.id)}>
          Read from the {own > 1 ? 'pictures' : 'picture'} instead
        </Button>
      </div>
    );
  }
  return null;
}

function Pager({ job, index }: { job: Job; index: number }) {
  const n = job.pages.length;
  const read = job.pages.filter((p) => p.status === 'done').length;
  return (
    <div className="ocr-pager">
      <Button size="sm" variant="ghost" iconOnly icon={<ChevronLeft />} aria-label="Previous page" disabled={index === 0} onClick={() => showPage(index - 1)} />
      <label className="ocr-pager-label">
        Page
        <select className="fl-select ocr-pager-select" value={index} onChange={(e) => showPage(Number(e.target.value))} aria-label="Page">
          {job.pages.map((p) => (
            <option key={p.index} value={p.index}>
              {p.index + 1}
              {p.status === 'done' ? '' : p.status === 'running' ? ' (reading)' : p.status === 'error' ? ' (not read)' : ''}
            </option>
          ))}
        </select>
        of {n}
      </label>
      <Button size="sm" variant="ghost" iconOnly icon={<ChevronRight />} aria-label="Next page" disabled={index >= n - 1} onClick={() => showPage(index + 1)} />
      <span className="fl-dim ocr-pager-read">{read < n ? `${read} of ${n} read` : 'All pages read'}</span>
    </div>
  );
}

function PasswordPrompt({ job }: { job: Job }) {
  const [pw, setPw] = useState('');
  return (
    <form
      className="fl-panel fl-panel-pad ocr-password"
      onSubmit={(e) => {
        e.preventDefault();
        if (pw) unlock(job.id, pw);
      }}
    >
      <Lock aria-hidden="true" />
      <h2>{job.file.name} is protected</h2>
      <p className="fl-dim">{job.password === 'wrong' ? 'That password is not right. Try again.' : 'Enter its password to read it. The password stays on this device.'}</p>
      <div className="ocr-password-row">
        <input className="fl-input" type="password" value={pw} onChange={(e) => setPw(e.target.value)} placeholder="Password" aria-label="Password" autoFocus autoComplete="off" />
        <Button type="submit" variant="primary" disabled={!pw}>
          Open
        </Button>
      </div>
    </form>
  );
}

function JobActions({ job, page, keepLines }: { job: Job; page: PageState; keepLines: boolean }) {
  const [making, setMaking] = useState(false);
  const done = isDone(job);
  const some = job.pages.some((p) => p.status === 'done');
  const multi = job.pages.length > 1;
  const ocrPages = job.pages.some((p) => p.status === 'done' && p.source === 'ocr');

  const pdfFile = useMemo<LazyFile | null>(
    () => (done ? { name: `${job.file.name.replace(/\.[^.]+$/, '')}${job.kind === 'pdf' ? ' (searchable)' : ''}.pdf`, type: 'application/pdf', load: () => searchablePdf(job) } : null),
    [job, done],
  );

  const savePdf = async () => {
    setMaking(true);
    try {
      const f = await searchablePdf(job);
      downloadFile(f, f.name);
    } catch (e) {
      toast((e as Error).message, { tone: 'error' });
    } finally {
      setMaking(false);
    }
  };

  return (
    <div className="ocr-actions">
      <Button variant="primary" icon={<ClipboardCopy />} disabled={!some} onClick={() => void copy(multi ? textOfJob(job, keepLines) : textOfPage(page, keepLines), 'Text')}>
        {multi ? `Copy all ${job.pages.length} pages` : 'Copy text'}
      </Button>
      {multi && (
        <Button variant="secondary" icon={<Copy />} disabled={page.status !== 'done'} onClick={() => void copy(textOfPage(page, keepLines), `Page ${page.index + 1}`)}>
          Copy this page
        </Button>
      )}
      <Button
        variant="secondary"
        icon={<Download />}
        disabled={!some}
        title="Download the text as a .txt file"
        onClick={() => {
          const f = textFile(job, keepLines);
          downloadFile(f, f.name);
        }}
      >
        .txt
      </Button>
      <Button
        variant="secondary"
        icon={<FileSearch />}
        disabled={!done || (job.kind === 'pdf' && !ocrPages)}
        loading={making}
        title={job.kind === 'pdf' && done && !ocrPages ? 'This PDF is already searchable: its pages have text of their own.' : 'The picture as a PDF you can search and copy text from'}
        onClick={() => void savePdf()}
      >
        Searchable PDF
      </Button>
      {pdfFile && (job.kind === 'image' || ocrPages) && <OpenInMenu from="image-to-text" file={pdfFile} label="Open in…" />}
      {job.kind === 'pdf' && passwordOf(job.id) && ocrPages && <p className="ocr-note fl-dim">The searchable copy is saved without the password.</p>}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Settings and batches
// ---------------------------------------------------------------------------

function Settings({ prefs, set, cached, hasGpu, model }: { prefs: Prefs; set: (p: Partial<Prefs>) => void; cached: Record<Quality, boolean>; hasGpu: boolean | null; model: ModelPhase }) {
  return (
    <div className="fl-panel fl-panel-pad ocr-settings">
      <Field label="Language" hint={LANG_HINTS[prefs.lang]} htmlFor="ocr-lang">
        <Select<LangId> id="ocr-lang" value={prefs.lang} onChange={(lang) => set({ lang })} options={LANG_IDS.map((id) => ({ value: id, label: LANGS[id].label }))} />
      </Field>
      <Field
        label="Accuracy"
        hint={
          prefs.quality === 'best'
            ? `Finds small, faint and tightly packed text better (tables, receipts, photos); slower${hasGpu === false ? ' without a graphics card' : ''}.${cached.best ? '' : ` ${downloadMb(prefs.lang, 'best')} MB download.`}`
            : `Quick and accurate for screenshots and clear pages.${cached.standard ? '' : ` ${downloadMb(prefs.lang, 'standard')} MB download.`}`
        }
      >
        <Segmented<Quality>
          label="Accuracy"
          value={prefs.quality}
          onChange={(quality) => set({ quality })}
          options={(['standard', 'best'] as Quality[]).map((q) => ({ value: q, label: QUALITY_LABEL[q] }))}
        />
      </Field>
      <div className="fl-field ocr-gpu">
        <Switch
          checked={prefs.gpu && hasGpu !== false}
          onChange={(gpu) => set({ gpu })}
          label="Use the graphics card"
          disabled={hasGpu === false}
          hint={
            model.phase === 'ready'
              ? `Running on the ${model.device === 'webgpu' ? 'graphics card (WebGPU)' : 'processor (WebAssembly)'}.`
              : hasGpu === false
                ? 'Not available in this browser: the processor is used.'
                : 'Faster when WebGPU is available.'
          }
        />
      </div>
    </div>
  );
}

function BatchActions({ jobs, keepLines }: { jobs: Job[]; keepLines: boolean }) {
  const [busy, setBusy] = useState<'zip' | 'pdf' | null>(null);
  const done = jobs.filter(isDone);
  const all = done.length === jobs.length;
  const run = async (what: 'zip' | 'pdf') => {
    setBusy(what);
    try {
      if (what === 'zip') downloadFile(await textZip(done, keepLines), `text-${done.length}-files.zip`);
      else {
        const f = await combinedPdf(done);
        downloadFile(f, f.name);
      }
    } catch (e) {
      toast((e as Error).message, { tone: 'error' });
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="fl-panel fl-panel-pad ocr-batch">
      <div className="ocr-batch-head">
        <strong>All files</strong>
        <span className="fl-dim">{all ? plural(jobs.length, 'file') : `${done.length} of ${jobs.length} files read`}</span>
      </div>
      <div className="fl-btn-row">
        <Button variant="secondary" icon={<ClipboardCopy />} disabled={!done.length} onClick={() => void copy(allText(done, keepLines), 'All text')}>
          Copy all text
        </Button>
        <Button variant="secondary" icon={<Archive />} disabled={!done.length} loading={busy === 'zip'} onClick={() => void run('zip')}>
          Text files (ZIP)
        </Button>
        <Button variant="secondary" icon={<FileSearch />} disabled={!done.length} loading={busy === 'pdf'} onClick={() => void run('pdf')}>
          One searchable PDF
        </Button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Landing
// ---------------------------------------------------------------------------

function Landing({ onFiles, dragging, library, lang, onLang }: { onFiles: (f: File[]) => void; dragging: boolean; library: LibraryImport; lang: LangId; onLang: (l: LangId) => void }) {
  const touch = useTouch();
  return (
    <div className="ocr-landing">
      <div className="fl-hero">
        <h2>
          Copy the text out of any picture, <span className="fl-grad">right on your device</span>
        </h2>
        <p>Screenshots, photos of documents, scans and PDFs: get the text in seconds, ready to paste, or turn scans into searchable PDFs. Nothing is uploaded.</p>
      </div>
      <DropZone
        onFiles={onFiles}
        accept={ACCEPT}
        active={dragging}
        title="Drop pictures or PDFs here"
        hint={touch ? 'or tap to choose' : `or click to choose. Paste a screenshot with ${PASTE_KEYS}`}
        formats="JPG, PNG, WebP, AVIF, PDF (HEIC and TIFF in Safari)"
        buttonLabel="Choose files"
        icon={<ScanText />}
        library={library}
        tool="image-to-text"
      />
      <div className="ocr-landing-row">
        <label className="ocr-landing-lang">
          <Languages aria-hidden="true" />
          <span>Text in</span>
          <Select<LangId> label="Language of the text" value={lang} onChange={onLang} options={LANG_IDS.map((id) => ({ value: id, label: LANGS[id].label }))} />
        </label>
        {touch && (
          <Button variant="secondary" icon={<Camera />} onClick={async () => onFiles(await takePhoto())}>
            Take a photo
          </Button>
        )}
      </div>
      <ul className="fl-features">
        <li className="fl-feature">
          <ScanText aria-hidden="true" />
          <div>
            <h3>Accurate, in reading order</h3>
            <p>PaddleOCR’s AI finds every line, turns sideways and upside-down pages around, and keeps columns, paragraphs and tables in order.</p>
          </div>
        </li>
        <li className="fl-feature">
          <MousePointerSquareDashed aria-hidden="true" />
          <div>
            <h3>Copy just the part you need</h3>
            <p>Click a line or drag a box over the picture to copy only that. Unsure words are marked so you can check them.</p>
          </div>
        </li>
        <li className="fl-feature">
          <FileSearch aria-hidden="true" />
          <div>
            <h3>Searchable PDFs</h3>
            <p>Turn scans and photos into PDFs you can search and copy from. The pages look exactly as before.</p>
          </div>
        </li>
        <li className="fl-feature">
          <Languages aria-hidden="true" />
          <div>
            <h3>60+ languages</h3>
            <p>English and most European languages, Chinese, Japanese, Korean, Russian, Arabic, Hindi, Thai and more.</p>
          </div>
        </li>
        <li className="fl-feature">
          <Cpu aria-hidden="true" />
          <div>
            <h3>Fast, also offline</h3>
            <p>Runs on your graphics card when the browser allows it. After the first download it works without internet.</p>
          </div>
        </li>
        <li className="fl-feature">
          <Lock aria-hidden="true" />
          <div>
            <h3>Private and free</h3>
            <p>Your files never leave your device. No sign-up, no limits, no watermark.</p>
          </div>
        </li>
      </ul>
    </div>
  );
}
