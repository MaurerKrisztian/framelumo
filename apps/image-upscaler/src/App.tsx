import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Archive, Cpu, Download, FilePlus2, Images, Lock, Maximize2, ScanSearch, Sparkles, Trash2, X, Zap } from 'lucide-react';
import {
  AppShell,
  BrowserSupport,
  Button,
  Choices,
  DropOverlay,
  DropZone,
  Field,
  Notice,
  OpenInMenu,
  ProgressBar,
  SaveToLibraryButton,
  Segmented,
  Spinner,
  Switch,
  Toaster,
  pickFiles,
  toast,
  useBeforeUnload,
  useFileDrop,
  useIncomingFiles,
  usePersistentState,
  useWebMcpTools,
  type LazyFile,
  type LibraryImport,
} from '@framelumo/ui';
import { downloadFile } from '@framelumo/media/download';
import { formatBytes } from '@framelumo/media/format';
import { findGpu, gpuSettingHint } from '@framelumo/media/gpu';
import { isModelCached } from '@framelumo/media/models';
import { filterMedia } from '@framelumo/media/tools';
import { createZip } from '@framelumo/media/zip';
import { isModelId, MAX_OUTPUT_PIXELS, MODELS, type ModelId, type Scale } from './models';
import { addFiles, clearJobs, configure, exportJob, formatFor, isOutFormat, removeJob, retryJob, retryModel, select, stop, useStore, type Job, type OutFormat } from './store';

/** The tools for AI agents (WebMCP), loaded only in browsers that support it. */
const loadAgentTools = () => import('./webmcp');

const ACCENT: [string, string] = ['#38bdf8', '#c084fc'];
const ACCEPT = 'image/*,.heic,.heif,.avif,.webp';

interface Prefs {
  model: ModelId;
  scale: Scale;
  gpu: boolean;
  /** Null: like the original. */
  format: OutFormat | null;
}

const isPrefs = (v: unknown): v is Prefs => {
  const p = v as Prefs;
  return !!p && typeof p === 'object' && isModelId(p.model) && (p.scale === 2 || p.scale === 4) && typeof p.gpu === 'boolean' && (p.format === null || isOutFormat(p.format));
};

export function App() {
  const { jobs, selected, model } = useStore();
  const [prefs, setPrefs] = usePersistentState<Prefs>('framelumo.upscaler.prefs', { model: 'fast', scale: 4, gpu: true, format: null }, isPrefs);
  const [hasGpu, setHasGpu] = useState<boolean | null>(null);
  const [cached, setCached] = useState<Record<ModelId, boolean>>({ fast: false, photo: false });
  const [zipping, setZipping] = useState(false);

  useEffect(() => {
    let alive = true;
    void findGpu().then((g) => alive && setHasGpu(!!g));
    return () => {
      alive = false;
    };
  }, []);
  useEffect(() => {
    void Promise.all((Object.keys(MODELS) as ModelId[]).map(async (id) => [id, await isModelCached(MODELS[id].url)] as const)).then((l) => setCached(Object.fromEntries(l) as Record<ModelId, boolean>));
  }, [model.phase]);
  useEffect(() => configure(prefs.model, prefs.scale, prefs.gpu), [prefs.model, prefs.scale, prefs.gpu]);

  const onFiles = useCallback((files: File[]) => void addFiles(files), []);
  const library: LibraryImport = { accept: ['image'], onFiles, multiple: true };
  const dragging = useFileDrop(onFiles, { accept: ACCEPT }, (bad) => toast(`${bad[0].name} isn’t an image.`, { tone: 'error' }));
  useIncomingFiles((r) => {
    const images = filterMedia(r.files, ['image']);
    if (images.length) onFiles(images);
  });

  const busy = jobs.some((j) => j.status === 'queued' || j.status === 'running');
  useBeforeUnload(busy, 'Pictures are still being upscaled.');

  const job = jobs.find((j) => j.id === selected) ?? null;
  const done = jobs.filter((j) => j.status === 'done' && j.result);
  const formatOf = (j: Job) => prefs.format ?? formatFor(j.file);

  useWebMcpTools(loadAgentTools, (m) =>
    m.upscalerTools({
      prefs,
      setPrefs: (p) => setPrefs({ ...prefs, ...p }),
      exportJob: (j) => exportJob(j, formatOf(j)),
    }),
  );

  const downloadOne = async (j: Job) => {
    try {
      const f = await exportJob(j, formatOf(j));
      downloadFile(f, f.name);
    } catch (e) {
      toast((e as Error).message, { tone: 'error' });
    }
  };

  const downloadAll = async () => {
    setZipping(true);
    try {
      const files: File[] = [];
      for (const j of done) files.push(await exportJob(j, formatOf(j)));
      if (files.length === 1) downloadFile(files[0], files[0].name);
      else downloadFile(await createZip(files.map((f) => ({ name: f.name, blob: f }))), `upscaled-${files.length}.zip`);
    } catch (e) {
      toast((e as Error).message, { tone: 'error' });
    } finally {
      setZipping(false);
    }
  };

  const resultFile = useMemo<LazyFile | null>(() => {
    if (!job?.result) return null;
    const fmt = formatOf(job);
    return { name: `${job.file.name.replace(/\.[^.]+$/, '')}-${job.result.scale}x.${fmt === 'jpeg' ? 'jpg' : fmt}`, type: `image/${fmt}`, load: () => exportJob(job, fmt) };
  }, [job, prefs.format]); // formatOf depends on prefs.format

  const info = MODELS[prefs.model];
  const slow = info.heavy && hasGpu === false;
  const gpuSetting = hasGpu === false ? gpuSettingHint() : null;
  const tooBig = job && job.width * job.height * prefs.scale * prefs.scale > MAX_OUTPUT_PIXELS;

  return (
    <AppShell title="Image Upscaler" icon="./favicon.svg" accent={ACCENT} tool="image-upscaler" library={library}>
      <DropOverlay visible={dragging} label="Drop to add images" />
      <BrowserSupport required={['wasm-simd', 'offscreen-canvas']} optional={['webgpu']} />
      {jobs.length === 0 ? (
        <Landing onFiles={onFiles} dragging={dragging} library={library} />
      ) : (
        <div className="up-layout">
          <section className="up-stage" aria-label="Preview">
            <ModelStatus phase={model} mb={info.mb} cached={cached[prefs.model]} />
            {job ? <Preview job={job} /> : <div className="fl-empty up-empty">Select an image</div>}
            <div className="up-strip-head">
              <span className="fl-dim">
                {jobs.length} image{jobs.length === 1 ? '' : 's'}
                {busy && ' · working…'}
              </span>
              <div className="fl-btn-row">
                {busy && (
                  <Button size="sm" variant="ghost" onClick={stop}>
                    Stop
                  </Button>
                )}
                <Button size="sm" variant="secondary" icon={<FilePlus2 />} onClick={async () => onFiles(await pickFiles(ACCEPT))}>
                  Add images
                </Button>
                <Button size="sm" variant="ghost" icon={<Trash2 />} onClick={clearJobs}>
                  Clear
                </Button>
              </div>
            </div>
            <ul className="up-strip">
              {jobs.map((j) => (
                <li key={j.id} className={`up-thumb is-${j.status}${j.id === selected ? ' is-selected' : ''}`}>
                  <button type="button" onClick={() => select(j.id)} title={j.file.name} aria-pressed={j.id === selected}>
                    <img src={j.result?.url ?? j.url} alt="" loading="lazy" />
                    {j.status === 'running' && (
                      <span className="up-thumb-badge">
                        <Spinner />
                      </span>
                    )}
                    {j.status === 'error' && (
                      <span className="up-thumb-badge is-error">
                        <AlertTriangle aria-hidden="true" />
                      </span>
                    )}
                  </button>
                  <button type="button" className="up-thumb-x" title={`Remove ${j.file.name}`} aria-label={`Remove ${j.file.name}`} onClick={() => removeJob(j.id)}>
                    <X aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
          </section>

          <aside className="up-side">
            <div className="fl-panel fl-panel-pad">
              <Field label="AI model" hint={slow ? `Without a graphics card this model takes minutes per picture. “${MODELS.fast.label}” is much quicker.` : info.hint}>
                <Choices<ModelId>
                  label="AI model"
                  columns={140}
                  value={prefs.model}
                  onChange={(m) => setPrefs({ ...prefs, model: m })}
                  options={(Object.keys(MODELS) as ModelId[]).map((id) => ({ value: id, label: MODELS[id].label, description: cached[id] ? 'Downloaded' : `${MODELS[id].mb} MB` }))}
                />
              </Field>
              <Field label="Make it" hint={job ? `${job.width}×${job.height} → ${job.width * prefs.scale}×${job.height * prefs.scale} pixels` : undefined}>
                <Segmented<Scale>
                  label="Scale"
                  value={prefs.scale}
                  onChange={(scale) => setPrefs({ ...prefs, scale })}
                  options={[
                    { value: 2, label: '2× bigger' },
                    { value: 4, label: '4× bigger' },
                  ]}
                />
              </Field>
              {tooBig && <p className="up-warn">That is more pixels than the browser can hold: choose 2×, or a smaller picture.</p>}
              <Field label="Save as">
                <Segmented<OutFormat | 'same'>
                  label="File format"
                  value={prefs.format ?? 'same'}
                  onChange={(v) => setPrefs({ ...prefs, format: v === 'same' ? null : v })}
                  options={[
                    { value: 'same', label: 'Same' },
                    { value: 'png', label: 'PNG' },
                    { value: 'jpeg', label: 'JPG' },
                    { value: 'webp', label: 'WebP' },
                  ]}
                />
              </Field>
              <div className="fl-field">
                <Switch
                  checked={prefs.gpu}
                  onChange={(gpu) => setPrefs({ ...prefs, gpu })}
                  label="Use the graphics card"
                  hint={model.phase === 'ready' ? `Running on the ${model.device === 'webgpu' ? 'graphics card (WebGPU)' : 'processor (WebAssembly)'}.${model.device === 'wasm' && gpuSetting ? ` ${gpuSetting}` : ''}` : gpuSetting ?? 'Much faster when WebGPU is available.'}
                />
              </div>

              <div className="up-actions">
                <Button variant="primary" size="lg" block icon={<Download />} disabled={!job?.result || job.status !== 'done'} onClick={() => job && void downloadOne(job)}>
                  Download
                </Button>
                {done.length > 1 && (
                  <Button variant="secondary" block icon={<Archive />} loading={zipping} onClick={() => void downloadAll()}>
                    Download all ({done.length}) as ZIP
                  </Button>
                )}
                {resultFile && job?.status === 'done' && (
                  <>
                    <SaveToLibraryButton block size="md" from="image-upscaler" file={resultFile} />
                    <OpenInMenu block save={false} from="image-upscaler" file={resultFile} />
                  </>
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

function ModelStatus({ phase, mb, cached }: { phase: ReturnType<typeof useStore>['model']; mb: number; cached: boolean }) {
  if (phase.phase === 'downloading')
    return (
      <div className="up-model">
        <div className="up-model-row">
          <Sparkles aria-hidden="true" />
          <span>Downloading the AI model ({formatBytes(phase.total || mb * 1e6)}). This happens once; after that it works offline.</span>
        </div>
        <ProgressBar value={phase.total ? phase.loaded / phase.total : null} label="Model download" />
      </div>
    );
  if (phase.phase === 'loading')
    return (
      <div className="up-model">
        <div className="up-model-row">
          <Spinner /> <span>{cached ? 'Starting the AI model…' : `Preparing the AI model (${mb} MB download)…`}</span>
        </div>
      </div>
    );
  if (phase.phase === 'error')
    return (
      <div className="up-model-error">
        <Notice
          tone="error"
          title="The AI model couldn’t start"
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

/** The result over the original, with a divider to compare them, at fit or at 100%. */
function Preview({ job }: { job: Job }) {
  const [split, setSplit] = useState(50);
  const [zoom, setZoom] = useState<'fit' | 'full'>('fit');
  const box = useRef<HTMLDivElement>(null);
  const r = job.result;
  const ready = job.status === 'done' && r;
  const w = r?.width ?? job.width;
  const h = r?.height ?? job.height;

  const drag = (clientX: number) => {
    const rect = box.current?.getBoundingClientRect();
    if (!rect) return;
    setSplit(Math.max(0, Math.min(100, ((clientX - rect.left) / rect.width) * 100)));
  };

  return (
    <div className="up-preview-wrap">
      <div className={`up-viewport is-${zoom}`}>
        <div
          ref={box}
          className="up-compare"
          style={
            zoom === 'full'
              ? { width: w / (window.devicePixelRatio || 1), aspectRatio: `${w} / ${h}` }
              : // As wide as fits, no taller than the viewport: the height follows from the aspect ratio.
                { aspectRatio: `${w || 4} / ${h || 3}`, width: `min(100%, calc((70vh - 26px) * ${(w || 4) / (h || 3)}))` }
          }
          onPointerDown={(e) => {
            if (!ready) return;
            (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
            drag(e.clientX);
          }}
          onPointerMove={(e) => e.buttons === 1 && ready && drag(e.clientX)}
        >
          {ready ? (
            <>
              <img className="up-after" src={r.url} alt={`${job.file.name}, upscaled`} draggable={false} />
              <img className="up-before" src={job.url} alt={`${job.file.name}, original`} draggable={false} style={{ clipPath: `inset(0 ${100 - split}% 0 0)` }} />
              <div className="up-divider" style={{ left: `${split}%` }} aria-hidden="true">
                <span />
              </div>
              <span className="up-label up-label-left">Original</span>
              <span className="up-label up-label-right">AI {r.scale}×</span>
            </>
          ) : (
            <img className="up-after" src={job.url} alt={job.file.name} draggable={false} />
          )}
          {job.status === 'running' && (
            <div className="up-working">
              <Spinner /> {job.progress ? `Upscaling… ${Math.round((job.progress.done / job.progress.total) * 100)}%` : 'Upscaling…'}
            </div>
          )}
          {job.status === 'queued' && <div className="up-working">Waiting…</div>}
        </div>
      </div>
      {ready && (
        <input className="fl-range up-split" type="range" min={0} max={100} value={split} onChange={(e) => setSplit(Number(e.target.value))} aria-label="Compare the original and the upscaled picture" />
      )}
      <div className="up-preview-bar">
        <span className="fl-dim up-preview-name" title={job.file.name}>
          {job.file.name} · {job.width}×{job.height}
          {r && ` → ${r.width}×${r.height} · ${(r.ms / 1000).toFixed(1)} s`}
        </span>
        {ready && (
          <Segmented<'fit' | 'full'>
            label="Zoom"
            value={zoom}
            onChange={setZoom}
            options={[
              { value: 'fit', label: 'Fit' },
              { value: 'full', label: <span className="up-zoom-label"><ScanSearch aria-hidden="true" /> 100%</span> },
            ]}
          />
        )}
      </div>
      {job.status === 'running' && job.progress && <ProgressBar value={job.progress.done / job.progress.total} label="Upscaling" />}
      {job.status === 'error' && (
        <Notice
          tone="error"
          title="This image couldn’t be upscaled"
          action={
            <Button size="sm" variant="secondary" onClick={() => retryJob(job.id)}>
              Try again
            </Button>
          }
        >
          {job.error}
        </Notice>
      )}
    </div>
  );
}

function Landing({ onFiles, dragging, library }: { onFiles: (f: File[]) => void; dragging: boolean; library: LibraryImport }) {
  return (
    <div className="up-landing">
      <div className="fl-hero">
        <h2>
          Make small pictures big and sharp, <span className="fl-grad">right on your device</span>
        </h2>
        <p>Upscale photos, screenshots, logos and drawings 2× or 4× with AI that adds real detail instead of blur. Nothing is uploaded.</p>
      </div>
      <DropZone onFiles={onFiles} accept={ACCEPT} active={dragging} title="Drop images here" hint="or click to choose. You can also paste a screenshot" formats="JPG, PNG, WebP, AVIF (HEIC in Safari)" buttonLabel="Choose images" icon={<Maximize2 />} library={library} tool="image-upscaler" />
      <ul className="fl-features">
        <li className="fl-feature">
          <Sparkles aria-hidden="true" />
          <div>
            <h3>Real detail, not blur</h3>
            <p>Real-ESRGAN redraws edges and textures, and cleans up JPEG blocks and noise on the way.</p>
          </div>
        </li>
        <li className="fl-feature">
          <ScanSearch aria-hidden="true" />
          <div>
            <h3>Compare before and after</h3>
            <p>Drag the divider over the picture, at fit or at 100%, to see exactly what changed.</p>
          </div>
        </li>
        <li className="fl-feature">
          <Images aria-hidden="true" />
          <div>
            <h3>Batch</h3>
            <p>Drop a whole set and download them all as a ZIP. Transparent PNGs stay transparent.</p>
          </div>
        </li>
        <li className="fl-feature">
          <Cpu aria-hidden="true" />
          <div>
            <h3>Fast on your GPU</h3>
            <p>Uses WebGPU when your browser has it, and your processor otherwise.</p>
          </div>
        </li>
        <li className="fl-feature">
          <Lock aria-hidden="true" />
          <div>
            <h3>Private</h3>
            <p>Your pictures never leave your device. Only the AI model is downloaded, once.</p>
          </div>
        </li>
        <li className="fl-feature">
          <Zap aria-hidden="true" />
          <div>
            <h3>Free, no watermark</h3>
            <p>Full resolution, no sign-up, no credits.</p>
          </div>
        </li>
      </ul>
    </div>
  );
}
