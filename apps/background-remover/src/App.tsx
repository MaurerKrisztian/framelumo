import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Archive, Cpu, Crop, Download, Eraser, Eye, FilePlus2, ImagePlus, Layers, Lock, Sparkles, Trash2, Wand2, X, Zap } from 'lucide-react';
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
  Range,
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
  SaveToLibraryButton,
  useWebMcpTools,
  type LazyFile,
  type LibraryImport,
} from '@framelumo/ui';
import { downloadFile } from '@framelumo/media/download';
import { formatBytes, stripExtension } from '@framelumo/media/format';
import { filterMedia } from '@framelumo/media/tools';
import { createZip } from '@framelumo/media/zip';
import { compose, coverage, DEFAULT_LOOK, encodeCanvas, sanitizeLook, type Backdrop, type Look, type OutFormat } from './compose';
import { isModelCached, isModelId, MODELS, type ModelId } from './models';
import { addFiles, clearJobs, configure, removeJob, retryJob, retryModel, select, useStore, type Job } from './store';

/** The tools for AI agents (WebMCP), loaded only in browsers that support it. */
const loadAgentTools = () => import('./webmcp');

const ACCENT: [string, string] = ['#c084fc', '#f472b6'];
const ACCEPT = 'image/*,.heic,.heif,.avif,.webp';
const SWATCHES = ['#ffffff', '#000000', '#f3f4f6', '#fde68a', '#bfdbfe', '#fbcfe8', '#bbf7d0', '#1e293b'];

interface Prefs {
  model: ModelId;
  gpu: boolean;
}

/** Renders a job's result at full resolution as a file. */
async function exportJob(job: Job, look: Look, background: ImageBitmap | null): Promise<File> {
  if (!job.bitmap || !job.mask) throw new Error('This image isn’t ready yet.');
  const blob = await encodeCanvas(compose(job.bitmap, job.mask, look, background, 1), look.format);
  const ext = blob.type === 'image/webp' ? 'webp' : blob.type === 'image/jpeg' ? 'jpg' : 'png';
  return new File([blob], `${stripExtension(job.file.name)}-no-bg.${ext}`, { type: blob.type, lastModified: Date.now() });
}

export function App() {
  const { jobs, selected, model } = useStore();
  const [prefs, setPrefs] = usePersistentState<Prefs>('framelumo.bg.prefs', { model: 'general', gpu: true });
  const [storedLook, setLook] = usePersistentState<Look>('framelumo.bg.look', DEFAULT_LOOK);
  const look = useMemo(() => sanitizeLook(storedLook), [storedLook]);
  const modelId: ModelId = isModelId(prefs.model) ? prefs.model : 'general';
  const [background, setBackground] = useState<ImageBitmap | null>(null);
  // The latest look and background, for exports started by AI tools.
  const backgroundRef = useRef<ImageBitmap | null>(null);
  backgroundRef.current = background;
  const lookRef = useRef(look);
  lookRef.current = look;
  const [cached, setCached] = useState<Record<ModelId, boolean>>({ people: false, general: false, detail: false });
  const [zipping, setZipping] = useState(false);

  useEffect(() => configure(modelId, prefs.gpu), [modelId, prefs.gpu]);
  useEffect(() => {
    void Promise.all((Object.keys(MODELS) as ModelId[]).map(async (id) => [id, await isModelCached(id)] as const)).then((list) => setCached(Object.fromEntries(list) as Record<ModelId, boolean>));
  }, [model.phase]);

  const onFiles = useCallback((files: File[]) => addFiles(files), []);
  const library: LibraryImport = { accept: ['image'], onFiles, multiple: true };
  const dragging = useFileDrop(onFiles, { accept: ACCEPT }, (bad) => toast(`${bad[0].name} isn’t an image.`, { tone: 'error' }));
  useIncomingFiles((r) => {
    const images = filterMedia(r.files, ['image']);
    if (images.length) onFiles(images);
  });

  const busy = jobs.some((j) => j.status === 'queued' || j.status === 'running');
  useBeforeUnload(busy, 'Backgrounds are still being removed.');

  const job = jobs.find((j) => j.id === selected) ?? null;
  const done = jobs.filter((j) => j.status === 'done' && j.mask && j.bitmap);
  const setL = <K extends keyof Look>(k: K, v: Look[K]) => setLook({ ...look, [k]: v });

  const chooseBackground = async () => {
    const [file] = await pickFiles('image/*', false);
    if (!file) return;
    try {
      const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
      background?.close();
      setBackground(bmp);
      setLook({ ...look, backdrop: 'image', format: look.format === 'png' ? 'jpeg' : look.format });
    } catch {
      toast('That image could not be opened.', { tone: 'error' });
    }
  };

  useWebMcpTools(loadAgentTools, (m) =>
    m.bgTools({
      look,
      setLook,
      model: modelId,
      setModel: (model) => setPrefs({ ...prefs, model }),
      setBackground: async (file) => {
        const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
        background?.close();
        setBackground(bmp);
        backgroundRef.current = bmp;
      },
      exportJob: (j) => exportJob(j, lookRef.current, backgroundRef.current),
    }),
  );

  const downloadOne = async (j: Job) => {
    try {
      const f = await exportJob(j, look, background);
      downloadFile(f, f.name);
    } catch (e) {
      toast((e as Error).message, { tone: 'error' });
    }
  };

  const downloadAll = async () => {
    setZipping(true);
    try {
      const files: File[] = [];
      for (const j of done) files.push(await exportJob(j, look, background));
      if (files.length === 1) downloadFile(files[0], files[0].name);
      else downloadFile(await createZip(files.map((f) => ({ name: f.name, blob: f }))), `no-background-${files.length}.zip`);
    } catch (e) {
      toast((e as Error).message, { tone: 'error' });
    } finally {
      setZipping(false);
    }
  };

  // The selected result, rendered at full resolution only when it is saved or sent.
  const resultFile = useMemo<LazyFile | null>(
    () =>
      job && job.status === 'done'
        ? { name: `${stripExtension(job.file.name)}-no-bg.${look.format === 'jpeg' ? 'jpg' : look.format}`, type: `image/${look.format}`, load: () => exportJob(job, look, background) }
        : null,
    [job, look, background],
  );

  const info = MODELS[modelId];
  const sizeMb = prefs.gpu && model.phase === 'ready' && model.device === 'webgpu' ? info.gpu.f16Mb : info.cpu.mb;

  return (
    <AppShell title="Background Remover" icon="./favicon.svg" accent={ACCENT} tool="background-remover" library={library}>
      <DropOverlay visible={dragging} label="Drop to add images" />
      <BrowserSupport required={['wasm-simd', 'offscreen-canvas']} optional={['webgpu']} />

      {jobs.length === 0 ? (
        <Landing onFiles={onFiles} dragging={dragging} library={library} />
      ) : (
        <div className="bg-layout">
          <section className="bg-stage" aria-label="Preview">
            <ModelStatus phase={model} sizeMb={sizeMb} cached={cached[modelId]} />
            {job ? <Preview job={job} look={look} background={background} /> : <div className="bg-empty fl-empty">Select an image</div>}
            <div className="bg-strip-head">
              <span className="fl-dim">
                {jobs.length} image{jobs.length === 1 ? '' : 's'}
                {busy && ' · working…'}
              </span>
              <div className="fl-btn-row">
                <Button size="sm" variant="secondary" icon={<FilePlus2 />} onClick={async () => onFiles(await pickFiles(ACCEPT))}>
                  Add images
                </Button>
                <Button size="sm" variant="ghost" icon={<Trash2 />} onClick={clearJobs}>
                  Clear
                </Button>
              </div>
            </div>
            <ul className="bg-strip">
              {jobs.map((j) => (
                <li key={j.id} className={`bg-thumb is-${j.status}${j.id === selected ? ' is-selected' : ''}`}>
                  <button type="button" onClick={() => select(j.id)} title={j.file.name} aria-pressed={j.id === selected}>
                    <img src={j.url} alt="" loading="lazy" />
                    {j.status === 'running' && (
                      <span className="bg-thumb-badge">
                        <Spinner />
                      </span>
                    )}
                    {j.status === 'error' && (
                      <span className="bg-thumb-badge is-error">
                        <AlertTriangle aria-hidden="true" />
                      </span>
                    )}
                  </button>
                  <button type="button" className="bg-thumb-x" title={`Remove ${j.file.name}`} aria-label={`Remove ${j.file.name}`} onClick={() => removeJob(j.id)}>
                    <X aria-hidden="true" />
                  </button>
                </li>
              ))}
            </ul>
          </section>

          <aside className="bg-side">
            <div className="fl-panel fl-panel-pad">
              <Field label="AI model" hint={info.heavy && !(model.phase === 'ready' && model.device === 'webgpu') ? 'Without a graphics card this model can take a minute per image.' : info.hint}>
                <Choices
                  label="AI model"
                  columns={100}
                  value={modelId}
                  onChange={(m) => setPrefs({ ...prefs, model: m })}
                  options={(Object.keys(MODELS) as ModelId[]).map((id) => ({
                    value: id,
                    label: MODELS[id].label,
                    description: cached[id] ? 'Downloaded' : `${prefs.gpu ? MODELS[id].gpu.f16Mb : MODELS[id].cpu.mb} MB`,
                  }))}
                />
              </Field>
              <div className="fl-field">
                <Switch checked={prefs.gpu} onChange={(gpu) => setPrefs({ ...prefs, gpu })} label="Use the graphics card" hint={model.phase === 'ready' ? `Running on the ${model.device === 'webgpu' ? 'GPU (WebGPU)' : 'CPU (WebAssembly)'}` : 'Much faster when WebGPU is available'} />
              </div>

              <hr className="fl-divider" />

              <Field label="Background">
                <Segmented<Backdrop>
                  label="Background"
                  value={look.backdrop}
                  onChange={(v) => (v === 'image' && !background ? void chooseBackground() : setL('backdrop', v))}
                  options={[
                    { value: 'transparent', label: 'None' },
                    { value: 'color', label: 'Colour' },
                    { value: 'blur', label: 'Blur' },
                    { value: 'image', label: 'Photo' },
                  ]}
                />
              </Field>
              {(look.backdrop === 'color' || (look.backdrop === 'transparent' && look.format === 'jpeg')) && (
                <div className="bg-swatches" role="group" aria-label="Background colour">
                  {SWATCHES.map((c) => (
                    <button key={c} type="button" className={`bg-swatch${look.color === c ? ' is-on' : ''}`} style={{ background: c }} title={c} aria-label={c} onClick={() => setLook({ ...look, color: c, backdrop: 'color' })} />
                  ))}
                  <label className="bg-swatch bg-swatch-pick" title="Pick a colour">
                    <input type="color" value={look.color} onChange={(e) => setLook({ ...look, color: e.target.value, backdrop: 'color' })} aria-label="Pick a colour" />
                  </label>
                </div>
              )}
              {look.backdrop === 'blur' && (
                <Field label="Blur" aside={look.blur}>
                  <Range label="Background blur" min={1} max={10} value={look.blur} onChange={(v) => setL('blur', v)} />
                </Field>
              )}
              {look.backdrop === 'image' && (
                <Button size="sm" variant="secondary" icon={<ImagePlus />} onClick={() => void chooseBackground()}>
                  {background ? 'Change background photo' : 'Choose a background photo'}
                </Button>
              )}

              <Field label="Edge softness" aside={look.feather === 0 ? 'Sharp' : look.feather}>
                <Range label="Edge softness" min={0} max={10} step={0.5} value={look.feather} onChange={(v) => setL('feather', v)} />
              </Field>
              <div className="fl-field">
                <Switch checked={look.crop >= 0} onChange={(v) => setL('crop', v ? 8 : -1)} label="Crop to the subject" hint="Trims the empty space around it, e.g. for product photos." />
              </div>
              {look.crop >= 0 && (
                <Field label="Padding" aside={`${look.crop}%`}>
                  <Range label="Padding around the subject" min={0} max={40} value={look.crop} onChange={(v) => setL('crop', v)} />
                </Field>
              )}
              <Field label="Save as" hint={look.format === 'jpeg' ? 'JPG has no transparency: the background colour is used.' : look.format === 'png' ? 'Lossless with transparency.' : 'Smaller than PNG, keeps transparency.'}>
                <Segmented<OutFormat>
                  label="File format"
                  value={look.format}
                  onChange={(v) => setL('format', v)}
                  options={[
                    { value: 'png', label: 'PNG' },
                    { value: 'webp', label: 'WebP' },
                    { value: 'jpeg', label: 'JPG' },
                  ]}
                />
              </Field>

              <div className="bg-actions">
                <Button variant="primary" size="lg" block icon={<Download />} disabled={!job || job.status !== 'done'} onClick={() => job && void downloadOne(job)}>
                  Download
                </Button>
                {done.length > 1 && (
                  <Button variant="secondary" block icon={<Archive />} loading={zipping} onClick={() => void downloadAll()}>
                    Download all ({done.length}) as ZIP
                  </Button>
                )}
                {resultFile && (
                  <>
                    <SaveToLibraryButton block size="md" from="background-remover" file={resultFile} />
                    <OpenInMenu block save={false} from="background-remover" file={resultFile} />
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

function ModelStatus({ phase, sizeMb, cached }: { phase: ReturnType<typeof useStore>['model']; sizeMb: number; cached: boolean }) {
  if (phase.phase === 'downloading') {
    const frac = phase.total > 0 ? phase.loaded / phase.total : null;
    return (
      <div className="bg-model">
        <div className="bg-model-row">
          <Sparkles aria-hidden="true" />
          <span>
            Downloading the AI model ({formatBytes(phase.total || sizeMb * 1e6)}). This happens once; after that it works offline.
          </span>
        </div>
        <ProgressBar value={frac} label="Model download" />
      </div>
    );
  }
  if (phase.phase === 'loading')
    return (
      <div className="bg-model">
        <div className="bg-model-row">
          <Spinner /> <span>{cached ? 'Starting the AI model…' : `Preparing the AI model (${sizeMb} MB download)…`}</span>
        </div>
      </div>
    );
  if (phase.phase === 'error')
    return (
      <div style={{ marginBottom: 12 }}>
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

function Preview({ job, look, background }: { job: Job; look: Look; background: ImageBitmap | null }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [original, setOriginal] = useState(false);
  const ready = job.status === 'done' || (job.mask && job.bitmap);

  useEffect(() => {
    if (!ready || !job.bitmap || !job.mask || !ref.current) return;
    const scale = Math.min(1, 1400 / Math.max(job.bitmap.width, job.bitmap.height));
    const out = compose(job.bitmap, job.mask, look, background, scale);
    const c = ref.current;
    c.width = out.width;
    c.height = out.height;
    c.getContext('2d')!.drawImage(out, 0, 0);
  }, [ready, job.bitmap, job.mask, look, background]);

  const empty = job.mask ? coverage(job.mask) < 0.002 : false;

  return (
    <div className="bg-preview-wrap">
      <div className={`bg-preview${look.backdrop === 'transparent' && look.format !== 'jpeg' ? ' is-transparent' : ''}`}>
        {ready && <canvas ref={ref} aria-label={`${job.file.name} without background`} />}
        {(!ready || original) && <img className={ready ? 'bg-original' : undefined} src={job.url} alt={job.file.name} />}
        {job.status === 'running' && (
          <div className="bg-working">
            <Spinner /> Finding the subject…
          </div>
        )}
        {job.status === 'queued' && !job.mask && <div className="bg-working">Waiting…</div>}
      </div>
      <div className="bg-preview-bar">
        <span className="fl-dim bg-preview-name" title={job.file.name}>
          {job.file.name}
          {job.bitmap && ` · ${job.bitmap.width}×${job.bitmap.height}`}
          {job.ms > 0 && ` · ${(job.ms / 1000).toFixed(1)} s`}
        </span>
        {ready && (
          <Button
            size="sm"
            variant="ghost"
            icon={<Eye />}
            onPointerDown={() => setOriginal(true)}
            onPointerUp={() => setOriginal(false)}
            onPointerLeave={() => setOriginal(false)}
            onKeyDown={(e) => e.key === ' ' && setOriginal(true)}
            onKeyUp={() => setOriginal(false)}
            title="Hold to see the original"
          >
            Hold for original
          </Button>
        )}
      </div>
      {job.status === 'error' && (
        <Notice
          tone="error"
          title="This image couldn’t be processed"
          action={
            <Button size="sm" variant="secondary" onClick={() => retryJob(job.id)}>
              Try again
            </Button>
          }
        >
          {job.error}
        </Notice>
      )}
      {empty && job.status === 'done' && (
        <Notice tone="warn" title="No subject found">
          Try the “Everything” or “Fine detail” model: the “People” model only looks for people.
        </Notice>
      )}
    </div>
  );
}

function Landing({ onFiles, dragging, library }: { onFiles: (f: File[]) => void; dragging: boolean; library: LibraryImport }) {
  return (
    <div className="bg-landing">
      <div className="fl-hero">
        <h2>
          Remove the background, <span className="fl-grad">right on your device</span>
        </h2>
        <p>Cut out people, products, pets and cars in seconds. Download a transparent PNG, or put the subject on a colour, a blur or a new photo.</p>
      </div>
      <DropZone onFiles={onFiles} accept={ACCEPT} active={dragging} title="Drop images here" hint="or click to choose. You can also paste a screenshot" formats="JPG, PNG, WebP, AVIF (HEIC in Safari)" buttonLabel="Choose images" icon={<Eraser />} library={library} tool="background-remover" />
      <ul className="fl-features">
        <li className="fl-feature">
          <Wand2 aria-hidden="true" />
          <div>
            <h3>One click</h3>
            <p>The AI finds the subject on its own. Choose “Fine detail” for hair and fur.</p>
          </div>
        </li>
        <li className="fl-feature">
          <Crop aria-hidden="true" />
          <div>
            <h3>Ready for shops</h3>
            <p>White background, crop to the product with padding, JPG or PNG. Great for Etsy, eBay and Amazon listings.</p>
          </div>
        </li>
        <li className="fl-feature">
          <Layers aria-hidden="true" />
          <div>
            <h3>Batch</h3>
            <p>Drop a whole set of photos and download them all as a ZIP with the same look.</p>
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
            <p>Photos never leave your device. Only the AI model is downloaded, once.</p>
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
