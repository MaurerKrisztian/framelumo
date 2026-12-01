import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Brush, Download, Eraser, Eye, ImagePlus, Lock, MousePointerClick, Redo2, Sparkles, Undo2, WandSparkles, Zap } from 'lucide-react';
import {
  AppShell,
  BrowserSupport,
  Button,
  DropOverlay,
  DropZone,
  Field,
  Kbd,
  Notice,
  OpenInMenu,
  ProgressBar,
  Range,
  SaveToLibraryButton,
  Segmented,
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
import { downloadFile } from '@framelumo/media/download';
import { formatBytes } from '@framelumo/media/format';
import { findGpu, gpuSettingHint } from '@framelumo/media/gpu';
import { isModelCached } from '@framelumo/media/models';
import { filterMedia } from '@framelumo/media/tools';
import { inpaint, loadInpainter, useModelPhase } from './client';
import { composite, cropAround, extend, prepare, type Rect } from './editor';
import { MODEL } from './model';

/** The tools for AI agents (WebMCP), loaded only in browsers that support it. */
const loadAgentTools = () => import('./webmcp');

const ACCENT: [string, string] = ['#a78bfa', '#34d399'];
const ACCEPT = 'image/*,.heic,.heif,.avif,.webp';
const PAINT = '#ff2d78';

interface Patch {
  rect: Rect;
  before: ImageBitmap;
  after: ImageBitmap;
}

interface Prefs {
  brush: number;
  gpu: boolean;
}

const isPrefs = (v: unknown): v is Prefs => !!v && typeof v === 'object' && typeof (v as Prefs).brush === 'number' && typeof (v as Prefs).gpu === 'boolean';

/** An area to erase given by an AI tool, in percent of the picture. */
export interface Area {
  x: number;
  y: number;
  width: number;
  height: number;
  shape?: 'rectangle' | 'ellipse';
}

export interface Picture {
  file: File;
  url: string;
  width: number;
  height: number;
}

export function App() {
  const [picture, setPicture] = useState<Picture | null>(null);
  const [prefs, setPrefs] = usePersistentState<Prefs>('framelumo.eraser.prefs', { brush: 40, gpu: true }, isPrefs);
  const [mode, setMode] = useState<'paint' | 'unpaint'>('paint');
  const [painted, setPainted] = useState(false);
  const [working, setWorking] = useState(false);
  const [history, setHistory] = useState<{ past: Patch[]; future: Patch[] }>({ past: [], future: [] });
  const [compare, setCompare] = useState(false);
  const [cursor, setCursor] = useState<{ x: number; y: number } | null>(null);
  const [lastMs, setLastMs] = useState<number | null>(null);
  const [hasGpu, setHasGpu] = useState<boolean | null>(null);
  const [cached, setCached] = useState(false);
  const phase = useModelPhase();

  const imageRef = useRef<HTMLCanvasElement>(null);
  const maskRef = useRef<HTMLCanvasElement>(null);
  const bbox = useRef<Rect | null>(null);
  const last = useRef<{ x: number; y: number } | null>(null);
  // The latest values, for the AI tools.
  const live = useRef({ picture, history, working });
  live.current = { picture, history, working };

  useEffect(() => {
    let alive = true;
    void findGpu().then((g) => alive && setHasGpu(!!g));
    void isModelCached(MODEL.url).then((c) => alive && setCached(c));
    return () => {
      alive = false;
    };
  }, [phase.phase]);

  const open = useCallback(
    async (file: File) => {
      let bmp: ImageBitmap;
      try {
        bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
      } catch {
        const heic = /hei[cf]/i.test(file.type) || /\.hei[cf]$/i.test(file.name);
        toast(heic ? 'This browser can’t open HEIC photos. Try Safari, or export them as JPG first.' : 'This image could not be opened.', { tone: 'error' });
        return;
      }
      history.past.concat(history.future).forEach((p) => {
        p.before.close();
        p.after.close();
      });
      setHistory({ past: [], future: [] });
      setPainted(false);
      bbox.current = null;
      if (picture) URL.revokeObjectURL(picture.url);
      const pic = { file, url: URL.createObjectURL(file), width: bmp.width, height: bmp.height };
      setPicture(pic);
      live.current.picture = pic;
      // Draw once the canvases exist (next frame).
      requestAnimationFrame(() => {
        const c = imageRef.current;
        const m = maskRef.current;
        if (!c || !m) return;
        c.width = m.width = bmp.width;
        c.height = m.height = bmp.height;
        c.getContext('2d')!.drawImage(bmp, 0, 0);
        bmp.close();
      });
      // Get the model ready while the user paints.
      void loadInpainter(prefs.gpu).catch(() => {});
    },
    [picture, history, prefs.gpu],
  );

  const onFiles = useCallback((files: File[]) => files[0] && void open(files[0]), [open]);
  const library: LibraryImport = { accept: ['image'], onFiles };
  const dragging = useFileDrop(onFiles, { accept: ACCEPT, multiple: false, disabled: working }, (bad) => toast(`${bad[0].name} isn’t an image.`, { tone: 'error' }));
  useIncomingFiles((r) => {
    const images = filterMedia(r.files, ['image']);
    if (images.length) void open(images[0]);
  });
  useBeforeUnload(working || history.past.length > 0, 'Your edits haven’t been saved.');

  // ------------------------------------------------------------------ painting

  const toImage = (clientX: number, clientY: number) => {
    const m = maskRef.current!;
    const r = m.getBoundingClientRect();
    const scale = m.width / r.width;
    return { x: (clientX - r.left) * scale, y: (clientY - r.top) * scale, scale };
  };

  const stroke = (from: { x: number; y: number }, to: { x: number; y: number }, radius: number) => {
    const ctx = maskRef.current!.getContext('2d')!;
    ctx.globalCompositeOperation = mode === 'paint' ? 'source-over' : 'destination-out';
    ctx.strokeStyle = PAINT;
    ctx.fillStyle = PAINT;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.lineWidth = radius * 2;
    ctx.beginPath();
    ctx.moveTo(from.x, from.y);
    ctx.lineTo(to.x, to.y);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(to.x, to.y, radius, 0, Math.PI * 2);
    ctx.fill();
    if (mode === 'paint') {
      bbox.current = extend(extend(bbox.current, from.x, from.y, radius), to.x, to.y, radius);
      setPainted(true);
    }
  };

  const clearPaint = () => {
    const m = maskRef.current;
    if (m) m.getContext('2d')!.clearRect(0, 0, m.width, m.height);
    bbox.current = null;
    setPainted(false);
  };

  /** Paints areas given in percent of the picture (for the AI tools). */
  const paintAreas = (areas: Area[]) => {
    const m = maskRef.current;
    if (!m) throw new Error('Open a picture first.');
    const ctx = m.getContext('2d')!;
    ctx.globalCompositeOperation = 'source-over';
    ctx.fillStyle = PAINT;
    for (const a of areas) {
      const x = (a.x / 100) * m.width;
      const y = (a.y / 100) * m.height;
      const w = (a.width / 100) * m.width;
      const h = (a.height / 100) * m.height;
      ctx.beginPath();
      if (a.shape === 'ellipse') ctx.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
      else ctx.rect(x, y, w, h);
      ctx.fill();
      bbox.current = extend(extend(bbox.current, x, y, 0), x + w, y + h, 0);
    }
    setPainted(true);
  };

  // ------------------------------------------------------------------ erasing

  const remove = async (): Promise<number> => {
    const c = imageRef.current;
    const m = maskRef.current;
    if (!c || !m || !bbox.current || working) return 0;
    setWorking(true);
    try {
      const crop = cropAround(bbox.current, c.width, c.height);
      const input = prepare(c, m, crop);
      if (!input.painted) {
        clearPaint();
        throw new Error('Paint over what you want to remove first.');
      }
      const r = await inpaint(input.image, input.mask, prefs.gpu);
      const ctx = c.getContext('2d')!;
      const before = await createImageBitmap(c, crop.x, crop.y, crop.w, crop.h);
      composite(ctx, r.image, m, crop);
      const after = await createImageBitmap(c, crop.x, crop.y, crop.w, crop.h);
      setHistory((h) => {
        h.future.forEach((p) => {
          p.before.close();
          p.after.close();
        });
        return { past: [...h.past, { rect: crop, before, after }].slice(-30), future: [] };
      });
      clearPaint();
      setLastMs(r.ms);
      return r.ms;
    } finally {
      setWorking(false);
    }
  };

  const run = () =>
    void remove().catch((e: Error) => {
      if (e.message) toast(e.message, { tone: 'error' });
    });

  const undo = () => {
    const c = imageRef.current;
    const p = history.past[history.past.length - 1];
    if (!c || !p || working) return;
    c.getContext('2d')!.drawImage(p.before, p.rect.x, p.rect.y);
    setHistory({ past: history.past.slice(0, -1), future: [p, ...history.future] });
  };

  const redo = () => {
    const c = imageRef.current;
    const p = history.future[0];
    if (!c || !p || working) return;
    c.getContext('2d')!.drawImage(p.after, p.rect.x, p.rect.y);
    setHistory({ past: [...history.past, p], future: history.future.slice(1) });
  };

  useHotkey('z', undo, { mod: true, shift: false });
  useHotkey('z', redo, { mod: true, shift: true });
  useHotkey('y', redo, { mod: true });
  useHotkey('Enter', () => painted && run());

  // ------------------------------------------------------------------ saving

  const format = picture ? (/png/i.test(picture.file.type) ? 'png' : /webp/i.test(picture.file.type) ? 'webp' : 'jpeg') : 'jpeg';
  const exportFile = async (): Promise<File> => {
    const c = imageRef.current;
    if (!c || !picture) throw new Error('Open a picture first.');
    const blob = await new Promise<Blob | null>((resolve) => c.toBlob(resolve, `image/${format}`, 0.92));
    if (!blob) throw new Error('The picture couldn’t be saved.');
    const base = picture.file.name.replace(/\.[^.]+$/, '') || 'image';
    return new File([blob], `${base}-edited.${format === 'jpeg' ? 'jpg' : format}`, { type: blob.type, lastModified: Date.now() });
  };
  const lazy = useMemo<LazyFile | null>(
    () => (picture ? { name: `${picture.file.name.replace(/\.[^.]+$/, '')}-edited.${format === 'jpeg' ? 'jpg' : format}`, type: `image/${format}`, load: exportFile } : null),
    [picture, history, format], // a new file after every edit
  );

  useWebMcpTools(loadAgentTools, (mcp) =>
    mcp.eraserTools({
      open: async (f) => {
        await open(f);
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      },
      state: () => ({ picture: live.current.picture, edits: live.current.history.past.length, undoable: live.current.history.past.length, redoable: live.current.history.future.length, working: live.current.working }),
      paintAreas,
      clearPaint,
      remove,
      undo,
      exportFile,
      preview: () => imageRef.current,
    }),
  );

  const gpuSetting = hasGpu === false ? gpuSettingHint() : null;
  const edits = history.past.length;

  return (
    <AppShell title="Object Remover" icon="./favicon.svg" accent={ACCENT} tool="object-remover" library={working ? undefined : library}>
      <DropOverlay visible={dragging} label="Drop to open" />
      <BrowserSupport required={['wasm-simd', 'offscreen-canvas']} optional={['webgpu']} />
      {!picture ? (
        <Landing onFiles={onFiles} dragging={dragging} library={library} />
      ) : (
        <div className="or-layout">
          <section className="or-main">
            <div className="or-toolbar fl-panel">
              <Segmented<'paint' | 'unpaint'>
                label="Brush"
                value={mode}
                onChange={setMode}
                options={[
                  { value: 'paint', label: <span className="or-tab"><Brush aria-hidden="true" /> Paint</span> },
                  { value: 'unpaint', label: <span className="or-tab"><Eraser aria-hidden="true" /> Unpaint</span> },
                ]}
              />
              <label className="or-size">
                <span className="fl-dim">Size</span>
                <Range label="Brush size" min={6} max={160} value={prefs.brush} onChange={(brush) => setPrefs({ ...prefs, brush })} />
              </label>
              <div className="fl-btn-row">
                <Button size="sm" variant="ghost" iconOnly icon={<Undo2 />} title="Undo (Ctrl+Z)" aria-label="Undo" disabled={!history.past.length || working} onClick={undo} />
                <Button size="sm" variant="ghost" iconOnly icon={<Redo2 />} title="Redo (Ctrl+Shift+Z)" aria-label="Redo" disabled={!history.future.length || working} onClick={redo} />
                <Button
                  size="sm"
                  variant="ghost"
                  icon={<Eye />}
                  title="Hold to see the original"
                  onPointerDown={() => setCompare(true)}
                  onPointerUp={() => setCompare(false)}
                  onPointerLeave={() => setCompare(false)}
                  onKeyDown={(e) => e.key === ' ' && setCompare(true)}
                  onKeyUp={() => setCompare(false)}
                >
                  Original
                </Button>
              </div>
            </div>

            <div className="or-stage-wrap">
              <div className={`or-stage${working ? ' is-working' : ''}`} onPointerLeave={() => setCursor(null)}>
                <canvas ref={imageRef} className="or-image" aria-label={`${picture.file.name}, being edited`} role="img" />
                <canvas
                  ref={maskRef}
                  className="or-mask"
                  aria-label="Paint over what to remove"
                  onPointerDown={(e) => {
                    if (working || e.button !== 0) return;
                    e.currentTarget.setPointerCapture(e.pointerId);
                    const p = toImage(e.clientX, e.clientY);
                    last.current = p;
                    stroke(p, p, (prefs.brush / 2) * p.scale);
                  }}
                  onPointerMove={(e) => {
                    const r = e.currentTarget.getBoundingClientRect();
                    setCursor({ x: e.clientX - r.left, y: e.clientY - r.top });
                    if (!last.current || !(e.buttons & 1)) return;
                    const p = toImage(e.clientX, e.clientY);
                    stroke(last.current, p, (prefs.brush / 2) * p.scale);
                    last.current = p;
                  }}
                  onPointerUp={() => (last.current = null)}
                  onPointerCancel={() => (last.current = null)}
                />
                {compare && <img className="or-original" src={picture.url} alt="The original picture" />}
                {cursor && !working && <span className={`or-cursor is-${mode}`} style={{ left: cursor.x, top: cursor.y, width: prefs.brush, height: prefs.brush }} aria-hidden="true" />}
                {working && (
                  <div className="or-working">
                    <Spinner /> {phase.phase === 'downloading' ? 'Downloading the AI model…' : phase.phase === 'loading' ? 'Starting the AI model…' : 'Removing…'}
                  </div>
                )}
              </div>
            </div>
            <p className="or-caption fl-dim">
              {picture.file.name} · {picture.width}×{picture.height}
              {edits > 0 && ` · ${edits} edit${edits === 1 ? '' : 's'}`}
            </p>
          </section>

          <aside className="or-side">
            <div className="fl-panel fl-panel-pad">
              <ol className="or-steps">
                <li className={painted ? 'is-done' : ''}>
                  <MousePointerClick aria-hidden="true" />
                  <span>Paint over what you want gone: a person, a sign, a cable, a blemish.</span>
                </li>
                <li>
                  <WandSparkles aria-hidden="true" />
                  <span>
                    Press Remove (or <Kbd>Enter</Kbd>). The AI fills the spot in to match what’s around it.
                  </span>
                </li>
              </ol>
              <div className="or-actions">
                <Button variant="primary" size="lg" block icon={<WandSparkles />} disabled={!painted || working} loading={working} onClick={run}>
                  Remove
                </Button>
                {painted && !working && (
                  <Button variant="ghost" block onClick={clearPaint}>
                    Clear the paint
                  </Button>
                )}
              </div>
              <ModelLine phase={phase} cached={cached} lastMs={lastMs} />
              <div className="fl-field or-gpu">
                <Switch
                  checked={prefs.gpu}
                  onChange={(gpu) => setPrefs({ ...prefs, gpu })}
                  label="Use the graphics card"
                  hint={phase.phase === 'ready' ? `Running on the ${phase.device === 'webgpu' ? 'graphics card (WebGPU)' : 'processor (WebAssembly)'}.${phase.device === 'wasm' && gpuSetting ? ` ${gpuSetting}` : ''}` : gpuSetting ?? 'A few times faster when WebGPU is available.'}
                />
              </div>
              <hr className="fl-divider" />
              <Field label="Save">
                <div className="or-save">
                  <Button variant="secondary" block icon={<Download />} disabled={working} onClick={() => void exportFile().then((f) => downloadFile(f, f.name), (e: Error) => toast(e.message, { tone: 'error' }))}>
                    Download {format === 'jpeg' ? 'JPG' : format.toUpperCase()}
                  </Button>
                  {lazy && (
                    <>
                      <SaveToLibraryButton block size="md" from="object-remover" file={lazy} />
                      <OpenInMenu block save={false} from="object-remover" file={lazy} />
                    </>
                  )}
                  <Button variant="ghost" block icon={<ImagePlus />} disabled={working} onClick={async () => onFiles(await pickFiles(ACCEPT, false))}>
                    Open another picture
                  </Button>
                </div>
              </Field>
            </div>
          </aside>
        </div>
      )}
      <Toaster />
    </AppShell>
  );
}

function ModelLine({ phase, cached, lastMs }: { phase: ReturnType<typeof useModelPhase>; cached: boolean; lastMs: number | null }) {
  if (phase.phase === 'downloading')
    return (
      <div className="or-model">
        <span>Downloading the AI model ({formatBytes(phase.total || MODEL.bytes)}), once…</span>
        <ProgressBar value={phase.total ? phase.loaded / phase.total : null} label="Model download" />
      </div>
    );
  if (phase.phase === 'error')
    return (
      <Notice tone="error" title="The AI model couldn’t start">
        {phase.message}
      </Notice>
    );
  return (
    <p className="or-model-line fl-dim">
      {phase.phase === 'ready'
        ? `AI ready${lastMs ? ` · last fill took ${(lastMs / 1000).toFixed(1)} s` : ''}`
        : phase.phase === 'loading'
          ? 'Starting the AI model…'
          : cached
            ? 'AI model downloaded: works offline'
            : `${formatBytes(MODEL.bytes)} AI model, downloaded on first use`}
      <span className="fl-faint">
        {' '}
        · {MODEL.name} ({MODEL.license})
      </span>
    </p>
  );
}

function Landing({ onFiles, dragging, library }: { onFiles: (f: File[]) => void; dragging: boolean; library: LibraryImport }) {
  return (
    <div className="or-landing">
      <div className="fl-hero">
        <h2>
          Erase anything from a photo, <span className="fl-grad">right on your device</span>
        </h2>
        <p>Paint over tourists, power lines, signs, stains or a stray thumb, and AI fills the spot in as if it was never there. Nothing is uploaded.</p>
      </div>
      <DropZone onFiles={onFiles} accept={ACCEPT} multiple={false} active={dragging} title="Drop a photo here" hint="or click to choose one. You can also paste a screenshot" formats="JPG, PNG, WebP, AVIF (HEIC in Safari)" buttonLabel="Choose a photo" icon={<WandSparkles />} library={library} tool="object-remover" />
      <ul className="fl-features">
        <li className="fl-feature">
          <Brush aria-hidden="true" />
          <div>
            <h3>Paint and remove</h3>
            <p>Brush over what you don’t want, press Remove. Undo, redo, and compare with the original any time.</p>
          </div>
        </li>
        <li className="fl-feature">
          <Sparkles aria-hidden="true" />
          <div>
            <h3>Fills in what belongs there</h3>
            <p>LaMa, a well-known inpainting model, continues walls, skies, grass and patterns across the gap.</p>
          </div>
        </li>
        <li className="fl-feature">
          <Zap aria-hidden="true" />
          <div>
            <h3>Full resolution</h3>
            <p>Only the area you paint is changed; the rest of the photo stays exactly as it was.</p>
          </div>
        </li>
        <li className="fl-feature">
          <Lock aria-hidden="true" />
          <div>
            <h3>Private and free</h3>
            <p>Your photos never leave your device. No sign-up, no watermark. Only the 37 MB model is downloaded, once.</p>
          </div>
        </li>
      </ul>
    </div>
  );
}
