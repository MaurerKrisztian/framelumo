import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Captions, Clapperboard, Crosshair, Download, Lock, RotateCcw, ScanFace, Smartphone, Sparkles } from 'lucide-react';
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
  Range,
  Segmented,
  Select,
  Switch,
  Toaster,
  toast,
  useBeforeUnload,
  useFileDrop,
  useIncomingFiles,
  useObjectUrl,
  usePersistentState,
  useWebMcpTools,
  SaveToLibraryButton,
  type LibraryImport,
} from '@framelumo/ui';
import { downloadFile, filterMedia, formatBytes, formatDuration, isAbortError, MEDIA_ACCEPT, probe, READABLE_FORMATS_TEXT, type MediaInfo } from '@framelumo/media';
import { captionAt, drawCaption, isModelSize, LANGUAGES, MODELS, STYLES, type Caption, type CaptionLook, type CaptionStyleId, type ModelSize } from '@framelumo/whisper';
import type { FaceSample } from './faces';
import { ASPECTS, planCrop, type AspectId, type Camera } from './path';
import { outputDims, OUTPUT_SIZES } from './sizes';
import type { CaptionProgress } from './render';
import type { ReframeLive } from './webmcp';

/** The tools for AI agents (WebMCP), loaded only in browsers that support it. */
const loadAgentTools = () => import('./webmcp');

const ACCENT: [string, string] = ['#818cf8', '#e879f9'];

interface Prefs {
  aspect: AspectId;
  camera: Camera;
  offset: number;
  size: string;
  captions: boolean;
  style: CaptionStyleId;
  model: ModelSize;
  language: string | null;
}

const DEFAULT_PREFS: Prefs = { aspect: '9:16', camera: 'steady', offset: 0.5, size: '1080', captions: false, style: 'bold', model: 'base', language: null };

function sanitize(p: Partial<Prefs>): Prefs {
  const d = DEFAULT_PREFS;
  return {
    aspect: p.aspect && p.aspect in ASPECTS ? p.aspect : d.aspect,
    camera: p.camera === 'follow' || p.camera === 'fixed' || p.camera === 'steady' ? p.camera : d.camera,
    offset: typeof p.offset === 'number' && p.offset >= 0 && p.offset <= 1 ? p.offset : d.offset,
    size: p.size && p.size in OUTPUT_SIZES ? p.size : d.size,
    captions: typeof p.captions === 'boolean' ? p.captions : d.captions,
    style: STYLES.some((s) => s.id === p.style) ? p.style! : d.style,
    model: isModelSize(p.model) ? p.model : d.model,
    language: typeof p.language === 'string' ? p.language : null,
  };
}

type Busy = { kind: 'faces'; fraction: number } | { kind: 'captions'; text: string; fraction: number | null } | { kind: 'export'; fraction: number } | null;

export function App() {
  const [file, setFile] = useState<File | null>(null);
  const [info, setInfo] = useState<MediaInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [faces, setFaces] = useState<FaceSample[] | null>(null);
  const [captions, setCaptions] = useState<Caption[] | null>(null);
  const [busy, setBusy] = useState<Busy>(null);
  const [result, setResult] = useState<File | null>(null);
  const [stored, setStored] = usePersistentState<Prefs>('framelumo.reframe.prefs', DEFAULT_PREFS);
  const prefs = useMemo(() => sanitize(stored), [stored]);
  const controller = useRef<AbortController | null>(null);

  const set = <K extends keyof Prefs>(k: K, v: Prefs[K]) => {
    setStored({ ...prefs, [k]: v });
    setResult(null);
  };

  const runFaces = useCallback(async (f: File, i: MediaInfo) => {
    const c = new AbortController();
    controller.current = c;
    setBusy({ kind: 'faces', fraction: 0 });
    try {
      // Face detection (MediaPipe) and rendering are loaded only when needed.
      const { analyzeFaces } = await import('./faces');
      setFaces(await analyzeFaces(f, i, { signal: c.signal, onProgress: (fraction) => setBusy({ kind: 'faces', fraction }) }));
    } catch (e) {
      if (!isAbortError(e)) {
        setFaces([]);
        toast(`Faces couldn’t be detected (${(e as Error).message}). The frame stays centred; you can move it by hand.`, { tone: 'error', duration: 9000 });
      }
    } finally {
      if (controller.current === c) setBusy(null);
    }
  }, []);

  const open = useCallback(
    async (files: File[]) => {
      const f = filterMedia(files, ['video'])[0];
      if (!f) return toast('Choose a video file.', { tone: 'error' });
      controller.current?.abort();
      setFile(f);
      setInfo(null);
      setFaces(null);
      setCaptions(null);
      setResult(null);
      setError(null);
      try {
        const i = await probe(f);
        if (!i.video) throw new Error(`"${f.name}" has no video in it.`);
        if (!i.video.canDecode) throw new Error('Your browser can’t decode this video. Try Chrome or Edge, or convert it to MP4 first.');
        setInfo(i);
        void runFaces(f, i);
      } catch (e) {
        setError((e as Error).message);
      }
    },
    [runFaces],
  );

  const library: LibraryImport = { accept: ['video'], onFiles: (f) => void open(f) };
  const dragging = useFileDrop((f) => void open(f), { accept: MEDIA_ACCEPT, multiple: false, disabled: !!busy });
  useIncomingFiles((r) => void open(r.files));
  useBeforeUnload(busy?.kind === 'export' || busy?.kind === 'captions', 'Work in progress will be lost.');

  const plan = useMemo(() => (info?.video ? planCrop(faces ?? [], info.video.width, info.video.height, prefs.aspect, faces?.length ? prefs.camera : 'fixed', prefs.offset) : null), [info, faces, prefs.aspect, prefs.camera, prefs.offset]);
  const out = plan ? outputDims(ASPECTS[prefs.aspect], OUTPUT_SIZES[prefs.size].short) : null;
  const look: CaptionLook = { style: prefs.style, size: 'large', position: prefs.aspect === '16:9' ? 'bottom' : 'middle' };

  const generateCaptions = async () => {
    if (!file || !info) return;
    const c = new AbortController();
    controller.current = c;
    setBusy({ kind: 'captions', text: 'Reading the sound…', fraction: 0 });
    try {
      const { makeCaptions } = await import('./render');
      const caps = await makeCaptions(file, info, { model: prefs.model, language: prefs.language }, {
        signal: c.signal,
        onProgress: (p: CaptionProgress) => {
          if (p.stage === 'audio') setBusy({ kind: 'captions', text: 'Reading the sound…', fraction: p.fraction });
          else if (p.stage === 'downloading') setBusy({ kind: 'captions', text: `Downloading the speech model (${formatBytes(p.total)}, once)…`, fraction: p.total ? p.loaded / p.total : null });
          else if (p.stage === 'loading') setBusy({ kind: 'captions', text: 'Starting the speech model…', fraction: null });
          else setBusy({ kind: 'captions', text: `Listening… (${p.device === 'webgpu' ? 'GPU' : 'CPU'})`, fraction: p.windows ? p.window / p.windows : null });
        },
      });
      setCaptions(caps);
      setResult(null);
      if (!caps.length) toast('No speech was found in this video.', { tone: 'info' });
    } catch (e) {
      if (!isAbortError(e)) toast((e as Error).message, { tone: 'error' });
    } finally {
      if (controller.current === c) setBusy(null);
    }
  };

  /** Renders the video. Returns the file, or why there is none (errors are also shown as a toast). */
  const exportVideo = async (): Promise<File | string> => {
    if (!file || !info || !plan || !out) return 'The video is not ready to export yet.';
    const c = new AbortController();
    controller.current = c;
    setBusy({ kind: 'export', fraction: 0 });
    try {
      const { renderReframe } = await import('./render');
      const made = await renderReframe(file, info, plan, out, prefs.captions ? captions : null, look, { signal: c.signal, onProgress: (fraction) => setBusy({ kind: 'export', fraction }) });
      setResult(made);
      return made;
    } catch (e) {
      if (isAbortError(e)) return 'The export was canceled.';
      toast((e as Error).message, { tone: 'error' });
      return (e as Error).message;
    } finally {
      if (controller.current === c) setBusy(null);
    }
  };

  // The latest state and actions, for AI tools that wait between steps.
  const live = useRef<ReframeLive | null>(null);
  live.current = { file, info, error, faces, captions, busy, result, prefs, out, generateCaptions, exportVideo };
  useWebMcpTools(loadAgentTools, (m) =>
    m.reframeTools({
      live: () => live.current!,
      open: async (files) => void (await open(files)),
      setPrefs: (p) => {
        setStored(p);
        setResult(null);
      },
    }),
  );

  const reset = () => {
    controller.current?.abort();
    setFile(null);
    setInfo(null);
    setFaces(null);
    setCaptions(null);
    setResult(null);
    setError(null);
  };

  const captionsWanted = prefs.captions && !captions;

  return (
    <AppShell title="Social Reframe" icon="./favicon.svg" accent={ACCENT} tool="social-reframe" library={busy ? undefined : library}>
      <DropOverlay visible={dragging} label="Drop to open" />
      <BrowserSupport required={['video-decode', 'video-encode', 'wasm-simd']} optional={['webgpu']} />
      {!file ? (
        <Landing onFiles={(f) => void open(f)} dragging={dragging} library={library} />
      ) : (
        <div className="rf-layout">
          <section className="rf-main">
            <div className="rf-file fl-panel">
              <div className="rf-file-body">
                <div className="rf-file-name" title={file.name}>
                  {file.name}
                </div>
                <div className="fl-dim rf-file-meta">{info ? `${formatDuration(info.duration)} · ${info.video!.width}×${info.video!.height} · ${formatBytes(file.size)}` : 'Reading file…'}</div>
              </div>
              <Button size="sm" variant="ghost" icon={<RotateCcw />} onClick={reset} disabled={busy?.kind === 'export'}>
                Another video
              </Button>
            </div>
            {error && <Notice tone="error">{error}</Notice>}
            {info && plan && out && <Stage file={file} info={info} plan={plan} out={out} captions={prefs.captions ? captions : null} look={look} />}
            {busy?.kind === 'faces' && (
              <div className="rf-status fl-panel fl-panel-pad">
                <div className="rf-status-row">
                  <ScanFace aria-hidden="true" /> Finding faces… {Math.round(busy.fraction * 100)}%
                </div>
                <ProgressBar value={busy.fraction} label="Face detection" />
              </div>
            )}
            {faces && plan && faces.length > 0 && plan.coverage < 0.3 && prefs.camera !== 'fixed' && (
              <Notice tone="warn" title="Few faces found">
                The frame follows faces when it can and stays put otherwise. Choose “Fixed” to place it by hand.
              </Notice>
            )}
            {result && <Result file={result} />}
          </section>

          <aside className="rf-side">
            <div className="fl-panel fl-panel-pad">
              <Field label="Shape" hint={ASPECTS[prefs.aspect].hint}>
                <Segmented<AspectId> label="Output shape" value={prefs.aspect} onChange={(v) => set('aspect', v)} options={(Object.keys(ASPECTS) as AspectId[]).map((a) => ({ value: a, label: ASPECTS[a].label }))} />
              </Field>
              <Field label="Camera" hint={prefs.camera === 'steady' ? 'Holds still and re-frames only when the person moves away, like a camera operator.' : prefs.camera === 'follow' ? 'Keeps the face centred all the time.' : 'The frame stays where you put it.'}>
                <Segmented<Camera>
                  label="Camera"
                  value={prefs.camera}
                  onChange={(v) => set('camera', v)}
                  options={[
                    { value: 'steady', label: 'Steady' },
                    { value: 'follow', label: 'Follow' },
                    { value: 'fixed', label: 'Fixed' },
                  ]}
                />
              </Field>
              {plan?.axis && (
                <Field label={prefs.camera === 'fixed' ? 'Position' : 'Face position in the frame'} aside={`${Math.round(prefs.offset * 100)}%`}>
                  <Range label="Frame position" min={0} max={1} step={0.01} value={prefs.offset} onChange={(v) => set('offset', v)} />
                </Field>
              )}
              <Field label="Quality" hint={out ? `${out.width}×${out.height}` : undefined}>
                <Segmented label="Output size" value={prefs.size} onChange={(v) => set('size', v)} options={Object.entries(OUTPUT_SIZES).map(([k, v]) => ({ value: k, label: v.label }))} />
              </Field>

              <hr className="fl-divider" />

              <div className="fl-field">
                <Switch checked={prefs.captions} onChange={(v) => set('captions', v)} label="Add captions" hint="Speech is turned into big, short captions with AI on your device." />
              </div>
              {prefs.captions && (
                <>
                  <Field label="Caption style">
                    <Segmented<CaptionStyleId> label="Caption style" value={prefs.style} onChange={(v) => set('style', v)} options={STYLES.map((s) => ({ value: s.id, label: s.name, title: s.hint }))} />
                  </Field>
                  <div className="rf-row">
                    <Field label="Language">
                      <Select
                        label="Spoken language"
                        value={prefs.language ?? ''}
                        onChange={(v) => set('language', v || null)}
                        options={LANGUAGES.map((l) => ({ value: l.code ?? '', label: l.name }))}
                      />
                    </Field>
                    <Field label="Accuracy">
                      <Select label="Speech model" value={prefs.model} onChange={(v) => set('model', v)} options={(Object.keys(MODELS) as ModelSize[]).map((m) => ({ value: m, label: `${MODELS[m].label} (${MODELS[m].mb} MB)` }))} />
                    </Field>
                  </div>
                  {captions ? (
                    <CaptionEditor captions={captions} onChange={(c) => (setCaptions(c), setResult(null))} onRedo={() => void generateCaptions()} disabled={!!busy} />
                  ) : busy?.kind === 'captions' ? (
                    <div className="rf-status-inline">
                      <span className="fl-dim">{busy.text}</span>
                      <ProgressBar value={busy.fraction} label="Captions" />
                      <Button size="sm" variant="ghost" onClick={() => controller.current?.abort()}>
                        Cancel
                      </Button>
                    </div>
                  ) : (
                    <Button variant="secondary" block icon={<Captions />} onClick={() => void generateCaptions()} disabled={!!busy || !info}>
                      Make captions
                    </Button>
                  )}
                </>
              )}

              <div className="rf-actions">
                {busy?.kind === 'export' ? (
                  <>
                    <ProgressBar value={busy.fraction} label="Export" />
                    <div className="rf-status-inline-row">
                      <span className="fl-dim fl-num">Rendering… {Math.round(busy.fraction * 100)}%</span>
                      <Button size="sm" variant="ghost" onClick={() => controller.current?.abort()}>
                        Cancel
                      </Button>
                    </div>
                  </>
                ) : (
                  <Button variant="primary" size="lg" block icon={<Clapperboard />} disabled={!plan || !!busy || captionsWanted} onClick={() => void exportVideo()}>
                    {captionsWanted ? 'Make the captions first' : `Export ${ASPECTS[prefs.aspect].label} video`}
                  </Button>
                )}
              </div>
            </div>
          </aside>
        </div>
      )}
      <Toaster />
    </AppShell>
  );
}

/** Source video with the crop window on top, and the result drawn live next to it. */
function Stage({ file, info, plan, out, captions, look }: { file: File; info: MediaInfo; plan: ReturnType<typeof planCrop>; out: { width: number; height: number }; captions: Caption[] | null; look: CaptionLook }) {
  const url = useObjectUrl(file);
  const video = useRef<HTMLVideoElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const sorted = useMemo(() => (captions ? [...captions].sort((a, b) => a.start - b.start) : []), [captions]);

  useEffect(() => {
    const v = video.current;
    const c = canvas.current;
    if (!v || !c) return;
    // Preview at a modest size; the export uses the full resolution.
    const scale = Math.min(1, 540 / Math.max(out.width, out.height));
    c.width = Math.round(out.width * scale);
    c.height = Math.round(out.height * scale);
    const ctx = c.getContext('2d')!;
    let raf = 0;
    const draw = () => {
      const t = v.currentTime;
      const crop = plan.at(t);
      const W = info.video!.width;
      const H = info.video!.height;
      if (box.current) {
        box.current.style.left = `${(crop.x / W) * 100}%`;
        box.current.style.top = `${(crop.y / H) * 100}%`;
        box.current.style.width = `${(crop.w / W) * 100}%`;
        box.current.style.height = `${(crop.h / H) * 100}%`;
      }
      if (v.readyState >= 2) {
        const kx = v.videoWidth / W;
        const ky = v.videoHeight / H;
        ctx.drawImage(v, crop.x * kx, crop.y * ky, crop.w * kx, crop.h * ky, 0, 0, c.width, c.height);
        if (sorted.length) {
          const i = captionAt(sorted, t + 0.001);
          if (i >= 0) drawCaption(ctx, sorted[i].text, c.width, c.height, look);
        }
      }
      raf = requestAnimationFrame(draw);
    };
    raf = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(raf);
  }, [plan, out, info, sorted, look]);

  return (
    <div className="rf-stage">
      <div className="rf-source fl-panel">
        <div className="rf-source-inner">
          {url && <video ref={video} src={url} controls playsInline preload="auto" />}
          <div ref={box} className="rf-crop" aria-hidden="true" />
        </div>
        <p className="fl-hint">
          <Crosshair aria-hidden="true" /> Play the video to watch the frame follow. The bright area is what ends up in the result.
        </p>
      </div>
      <div className="rf-preview fl-panel">
        <canvas ref={canvas} aria-label="Preview of the reframed video" />
        <span className="rf-preview-tag">
          <Smartphone aria-hidden="true" /> Preview
        </span>
      </div>
    </div>
  );
}

function CaptionEditor({ captions, onChange, onRedo, disabled }: { captions: Caption[]; onChange: (c: Caption[]) => void; onRedo: () => void; disabled: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="rf-caps">
      <div className="rf-caps-head">
        <span className="fl-dim">{captions.length} captions</span>
        <Button size="sm" variant="ghost" onClick={() => setOpen(!open)}>
          {open ? 'Hide' : 'Edit text'}
        </Button>
        <Button size="sm" variant="ghost" icon={<Sparkles />} onClick={onRedo} disabled={disabled}>
          Redo
        </Button>
      </div>
      {open && (
        <ol className="rf-caps-list">
          {captions.map((c, i) => (
            <li key={i}>
              <span className="fl-faint fl-num">{formatDuration(c.start)}</span>
              <input className="fl-input" value={c.text} aria-label={`Caption ${i + 1}`} onChange={(e) => onChange(captions.map((x, j) => (j === i ? { ...x, text: e.target.value } : x)))} />
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

function Result({ file }: { file: File }) {
  const url = useObjectUrl(file);
  return (
    <div className="rf-result fl-panel fl-panel-pad">
      <div className="fl-section-title">Your vertical video</div>
      <div className="rf-result-body">
        {url && <video src={url} controls playsInline />}
        <div className="rf-result-side">
          <p className="fl-dim">
            {file.name}
            <br />
            {formatBytes(file.size)}
          </p>
          <Button variant="primary" icon={<Download />} onClick={() => downloadFile(file, file.name)}>
            Download
          </Button>
          <SaveToLibraryButton size="md" file={file} from="social-reframe" />
          <OpenInMenu file={file} from="social-reframe" save={false} />
        </div>
      </div>
    </div>
  );
}

function Landing({ onFiles, dragging, library }: { onFiles: (f: File[]) => void; dragging: boolean; library: LibraryImport }) {
  return (
    <div className="rf-landing">
      <div className="fl-hero">
        <h2>
          Landscape in, <span className="fl-grad">vertical out</span>
        </h2>
        <p>Turn interviews, podcasts, tutorials and gameplay into clips for Shorts, Reels and TikTok. The frame follows faces on its own, and captions are one click away.</p>
      </div>
      <DropZone onFiles={onFiles} accept={MEDIA_ACCEPT} multiple={false} active={dragging} title="Drop a video here" hint="or click to choose a file" formats={`Reads ${READABLE_FORMATS_TEXT}`} buttonLabel="Choose a video" icon={<Smartphone />} library={library} tool="social-reframe" />
      <ul className="fl-features">
        <li className="fl-feature">
          <ScanFace aria-hidden="true" />
          <div>
            <h3>Follows faces</h3>
            <p>Face detection runs on your device and moves the frame like a camera operator: steady, re-framing only when needed.</p>
          </div>
        </li>
        <li className="fl-feature">
          <Captions aria-hidden="true" />
          <div>
            <h3>Captions that pop</h3>
            <p>Bold, short captions from on-device speech recognition, in 30+ languages. Fix any word before you export.</p>
          </div>
        </li>
        <li className="fl-feature">
          <Smartphone aria-hidden="true" />
          <div>
            <h3>Every shape</h3>
            <p>9:16 for Shorts, Reels and TikTok, 1:1 and 4:5 for feeds, or 16:9 from a vertical video.</p>
          </div>
        </li>
        <li className="fl-feature">
          <Lock aria-hidden="true" />
          <div>
            <h3>Private</h3>
            <p>Your video is never uploaded. Only the AI models are downloaded, once.</p>
          </div>
        </li>
      </ul>
    </div>
  );
}
