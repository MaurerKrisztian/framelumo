import { useCallback, useEffect, useRef, useState } from 'react';
import { Archive, AudioLines, Cpu, Download, Drum, FileAudio, Film, Guitar, Lock, MicVocal, Music, Piano, RotateCcw, Sparkles, Square, Wand2, X } from 'lucide-react';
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
  Switch,
  Toaster,
  toast,
  useBeforeUnload,
  useFileDrop,
  useIncomingFiles,
  useObjectUrl,
  usePersistentState,
  useWebMcpTools,
  type LibraryImport,
} from '@framelumo/ui';
import { downloadFile, filterMedia, formatBytes, formatDuration, MEDIA_ACCEPT, probe, READABLE_FORMATS_TEXT, type FormatId, type MediaInfo } from '@framelumo/media';
import { findGpu, gpuSettingHint } from '@framelumo/media/gpu';
import { isModelCached } from '@framelumo/media/models';
import { createZip } from '@framelumo/media/zip';
import { pageTitle } from '@framelumo/media/site';
import { pieceCount, SAMPLE_RATE } from './demucs';
import { isMode, MODEL, OUTPUTS, type Device, type Mode, type OutputId } from './model';
import type { SeparateRequest, SeparateResponse } from './separate.worker';
import { outputChoices, videoFormatFor, type Phase, type Step } from './options';

interface Prefs {
  mode: Mode;
  gpu: boolean;
}

const isPrefs = (v: unknown): v is Prefs => !!v && typeof v === 'object' && isMode((v as Prefs).mode) && typeof (v as Prefs).gpu === 'boolean';

/** The tools for AI agents (WebMCP), loaded only in browsers that support it. */
const loadAgentTools = () => import('./webmcp');

const ACCENT: [string, string] = ['#f472b6', '#818cf8'];

const OUTPUT_ICONS: Record<OutputId, typeof MicVocal> = { vocals: MicVocal, instrumental: Music, drums: Drum, bass: Guitar, other: Piano };

/** Seconds per 7.8 s piece, roughly: for the estimate before starting. */
const SECONDS_PER_PIECE: Record<Device, number> = { webgpu: 1.5, wasm: 14 };

export function App() {
  const [file, setFile] = useState<File | null>(null);
  const [info, setInfo] = useState<MediaInfo | null>(null);
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const [prefs, setPrefs] = usePersistentState<Prefs>('framelumo.vocals.prefs', { mode: 'two', gpu: true }, isPrefs);
  const [output, setOutput] = useState<FormatId>('mp3');
  const [device, setDevice] = useState<Device | null>(null);
  const [hasGpu, setHasGpu] = useState<boolean | null>(null);
  const [cached, setCached] = useState(false);
  const worker = useRef<Worker | null>(null);

  useEffect(() => {
    let alive = true;
    void findGpu().then((g) => alive && setHasGpu(!!g));
    void isModelCached(MODEL.url).then((c) => alive && setCached(c));
    return () => {
      alive = false;
    };
  }, []);
  useEffect(() => () => worker.current?.terminate(), []);

  // The latest state, for the AI tools and for `start` right after `open` (before React re-renders).
  const live = useRef<{ phase: Phase; file: File | null; info: MediaInfo | null }>({ phase, file, info });
  live.current = { phase, file, info };

  const open = useCallback(async (f: File) => {
    const set = (p: Phase, i: MediaInfo | null) => {
      setPhase(p);
      setInfo(i);
      live.current = { phase: p, file: f, info: i };
    };
    setFile(f);
    set({ kind: 'probing' }, null);
    try {
      const i = await probe(f);
      if (!i.audio) throw new Error(`"${f.name}" has no sound to separate.`);
      setOutput(i.video ? videoFormatFor(f.name) : /\.wav$/i.test(f.name) ? 'wav' : 'mp3');
      set({ kind: 'ready' }, i);
    } catch (e) {
      set({ kind: 'error', message: (e as Error).message }, null);
    }
  }, []);

  const running = phase.kind === 'running';
  const onFiles = useCallback((files: File[]) => void open(files[0]), [open]);
  const library: LibraryImport = { accept: ['audio', 'video'], onFiles };
  const dragging = useFileDrop(onFiles, { accept: MEDIA_ACCEPT, multiple: false, disabled: running }, (bad) => toast(`${bad[0].name} isn’t audio or video.`, { tone: 'error' }));
  useIncomingFiles((r) => {
    const media = filterMedia(r.files, ['audio', 'video']);
    if (media.length) void open(media[0]);
  });
  useBeforeUnload(running, 'The vocals are still being separated.');

  useEffect(() => {
    const base = 'Vocal Remover · Framelumo';
    document.title = phase.kind === 'running' && phase.step === 'separate' && phase.progress !== null ? `${Math.round(phase.progress * 100)}% · ${base}` : phase.kind === 'done' ? `✓ Done · ${base}` : pageTitle;
  }, [phase]);

  const start = (override?: { mode?: Mode; output?: FormatId }) => {
    const { file, info } = live.current;
    if (!file || !info) return;
    let w = worker.current;
    if (!w) {
      w = new Worker(new URL('./separate.worker.ts', import.meta.url), { type: 'module' });
      worker.current = w;
    }
    setPhase({ kind: 'running', step: 'loading', progress: null });
    w.onmessage = (e: MessageEvent<SeparateResponse>) => {
      const m = e.data;
      if (m.type === 'download') setPhase({ kind: 'running', step: 'download', progress: m.total ? m.loaded / m.total : null, loaded: m.loaded, total: m.total });
      else if (m.type === 'loading') setPhase({ kind: 'running', step: 'loading', progress: null });
      else if (m.type === 'ready') {
        setDevice(m.device);
        setCached(true);
      } else if (m.type === 'progress') setPhase({ kind: 'running', step: m.stage, progress: m.progress, piece: m.piece, pieces: m.pieces, secondsLeft: m.secondsLeft });
      else if (m.type === 'done') setPhase({ kind: 'done', outputs: m.outputs, ms: m.ms, device: m.device });
      else setPhase({ kind: 'error', message: m.message });
    };
    w.onerror = (e) => {
      setPhase({ kind: 'error', message: e.message || 'The separation stopped: the device may be out of memory.' });
      worker.current?.terminate();
      worker.current = null;
    };
    const req: SeparateRequest = {
      file,
      info: { duration: info.duration, startTime: info.startTime, hasVideo: !!info.video, videoBitrate: info.video?.bitrate ?? null },
      mode: override?.mode ?? prefs.mode,
      output: override?.output ?? output,
      preferGpu: prefs.gpu,
    };
    w.postMessage(req);
  };

  const cancel = () => {
    worker.current?.terminate();
    worker.current = null;
    setPhase({ kind: 'ready' });
  };

  const reset = () => {
    if (running) cancel();
    setFile(null);
    setInfo(null);
    setPhase({ kind: 'idle' });
  };

  useWebMcpTools(loadAgentTools, (m) =>
    m.vocalsTools({
      open,
      start,
      phase: () => live.current.phase,
      file: () => live.current.file,
      info: () => live.current.info,
      mode: prefs.mode,
      setMode: (mode) => setPrefs({ ...prefs, mode }),
      setOutput,
    }),
  );

  const pieces = info ? pieceCount(Math.round(info.duration * SAMPLE_RATE)) : 0;
  const likelyDevice: Device = prefs.gpu && hasGpu ? 'webgpu' : 'wasm';
  const estimate = pieces * SECONDS_PER_PIECE[device && prefs.gpu === (device === 'webgpu') ? device : likelyDevice];
  const gpuSetting = hasGpu === false ? gpuSettingHint() : null;

  return (
    <AppShell title="Vocal Remover" icon="./favicon.svg" accent={ACCENT} tool="vocal-remover" library={running ? undefined : library}>
      <DropOverlay visible={dragging} label="Drop to open" />
      <BrowserSupport required={['audio-decode', 'wasm-simd']} optional={['webgpu', 'storage']} />
      {!file ? (
        <Landing onFiles={onFiles} dragging={dragging} library={library} />
      ) : (
        <div className="vr-layout">
          <section className="vr-main">
            <FileCard file={file} info={info} onClose={reset} disabled={running} />
            {phase.kind === 'error' && (
              <Notice tone="error" title="Something went wrong">
                {phase.message}
              </Notice>
            )}
            {phase.kind === 'done' ? <Results phase={phase} source={file} /> : <Original file={file} info={info} />}
          </section>

          <aside className="vr-side">
            <div className="fl-panel fl-panel-pad">
              <Field label="Separate into">
                <Choices<Mode>
                  label="Separate into"
                  columns={140}
                  value={prefs.mode}
                  onChange={(mode) => {
                    setPrefs({ ...prefs, mode });
                    if (phase.kind === 'done') setPhase({ kind: 'ready' });
                  }}
                  options={[
                    { value: 'two', label: 'Vocals + music', description: 'Karaoke and a cappella' },
                    { value: 'four', label: 'Four stems', description: 'Vocals, drums, bass, other' },
                  ]}
                />
              </Field>
              {info && (
                <Field label="Save as" hint={output === 'wav' ? 'Lossless, larger files.' : info.video && !['mp3', 'm4a', 'wav'].includes(output) ? 'The picture is copied as it is; only the sound changes.' : undefined}>
                  <Segmented<FormatId>
                    label="Output format"
                    value={output}
                    onChange={(v) => {
                      setOutput(v);
                      if (phase.kind === 'done') setPhase({ kind: 'ready' });
                    }}
                    options={outputChoices(!!info.video, file.name)}
                  />
                </Field>
              )}
              <div className="fl-field">
                <Switch
                  checked={prefs.gpu}
                  onChange={(gpu) => setPrefs({ ...prefs, gpu })}
                  label="Use the graphics card"
                  hint={
                    device
                      ? `Running on the ${device === 'webgpu' ? 'graphics card (WebGPU)' : 'processor (WebAssembly)'}.${device === 'wasm' && gpuSetting ? ` ${gpuSetting}` : ''}`
                      : hasGpu === false
                        ? `No graphics card is available to the browser, so this runs on the processor: slower, but it works.${gpuSetting ? ` ${gpuSetting}` : ''}`
                        : 'About ten times faster than the processor.'
                  }
                />
              </div>

              <div className="vr-actions">
                {phase.kind === 'running' ? (
                  <RunningStatus phase={phase} onCancel={cancel} />
                ) : (
                  <>
                    <Button variant="primary" size="lg" block icon={phase.kind === 'done' ? <RotateCcw /> : <Wand2 />} disabled={phase.kind !== 'ready' && phase.kind !== 'done' && phase.kind !== 'error'} loading={phase.kind === 'probing'} onClick={() => start()}>
                      {phase.kind === 'done' ? 'Separate again' : prefs.mode === 'two' ? 'Separate vocals' : 'Split into stems'}
                    </Button>
                    {info && phase.kind !== 'done' && (
                      <p className="vr-note fl-dim">
                        {formatDuration(info.duration)} of sound: about {formatDuration(Math.max(5, estimate))} on {likelyDevice === 'webgpu' ? 'your graphics card' : 'your processor'}
                        {cached ? '.' : `, plus a one-time ${formatBytes(MODEL.bytes)} model download.`}
                      </p>
                    )}
                  </>
                )}
              </div>
            </div>
            <ul className="vr-points">
              <li>
                <Lock aria-hidden="true" /> Your music never leaves this device.
              </li>
              <li>
                <Cpu aria-hidden="true" /> {MODEL.name} ({MODEL.license}), {cached ? 'downloaded: works offline' : `a ${formatBytes(MODEL.bytes)} download the first time`}.
              </li>
            </ul>
          </aside>
        </div>
      )}
      <Toaster />
    </AppShell>
  );
}

const STEP_LABEL: Record<Step, string> = {
  download: 'Downloading the AI model (once)…',
  loading: 'Starting the AI model…',
  decode: 'Reading the sound…',
  separate: 'Separating…',
  encode: 'Saving…',
};

function RunningStatus({ phase, onCancel }: { phase: Extract<Phase, { kind: 'running' }>; onCancel: () => void }) {
  let detail = '';
  if (phase.step === 'download' && phase.total) detail = `${formatBytes(phase.loaded ?? 0)} of ${formatBytes(phase.total)}`;
  else if (phase.step === 'separate' && phase.pieces) detail = `part ${phase.piece} of ${phase.pieces}${phase.secondsLeft ? ` · about ${formatDuration(Math.max(1, phase.secondsLeft))} left` : ''}`;
  else if (phase.progress !== null) detail = `${Math.round(phase.progress * 100)}%`;
  return (
    <>
      <ProgressBar value={phase.progress} label="Progress" />
      <div className="vr-status">
        <span className="fl-dim fl-num vr-status-label">
          {STEP_LABEL[phase.step]} {detail}
        </span>
        <Button size="sm" variant="ghost" icon={<Square />} onClick={onCancel}>
          Stop
        </Button>
      </div>
    </>
  );
}

function FileCard({ file, info, onClose, disabled }: { file: File; info: MediaInfo | null; onClose: () => void; disabled: boolean }) {
  return (
    <div className="vr-file fl-panel">
      <div className="vr-file-icon">{info?.video ? <Film aria-hidden="true" /> : <FileAudio aria-hidden="true" />}</div>
      <div className="vr-file-body">
        <div className="vr-file-name" title={file.name}>
          {file.name}
        </div>
        <div className="fl-dim vr-file-meta">
          {info ? [formatDuration(info.duration), formatBytes(file.size), info.audio ? `${info.audio.channels === 1 ? 'mono' : 'stereo'}` : null, info.video ? `${info.video.width}×${info.video.height} video` : null].filter(Boolean).join(' · ') : 'Reading file…'}
        </div>
      </div>
      <Button size="sm" variant="ghost" iconOnly icon={<X />} title="Close this file" onClick={onClose} disabled={disabled} />
    </div>
  );
}

function Player({ file }: { file: File }) {
  const url = useObjectUrl(file);
  if (!url) return null;
  return file.type.startsWith('video/') ? <video className="vr-video" src={url} controls playsInline preload="metadata" /> : <audio className="vr-audio" src={url} controls preload="metadata" />;
}

function Original({ file, info }: { file: File; info: MediaInfo | null }) {
  return (
    <div className="vr-player fl-panel fl-panel-pad">
      <div className="fl-section-title">Original</div>
      {info && <Player file={file} />}
      <p className="fl-hint">Choose what to separate on the right. The AI works best on music: singing over instruments, or a voice over background music.</p>
    </div>
  );
}

function Results({ phase, source }: { phase: Extract<Phase, { kind: 'done' }>; source: File }) {
  const [zipping, setZipping] = useState(false);
  const all = async () => {
    setZipping(true);
    try {
      const zip = await createZip(phase.outputs.map((o) => ({ name: o.file.name, blob: o.file })));
      downloadFile(zip, `${source.name.replace(/\.[^.]+$/, '')}-stems.zip`);
    } finally {
      setZipping(false);
    }
  };
  const defs = [...OUTPUTS.two, ...OUTPUTS.four];
  return (
    <div className="vr-results">
      <div className="vr-results-head">
        <div className="fl-section-title">
          Done in {formatDuration(Math.max(1, phase.ms / 1000))} on the {phase.device === 'webgpu' ? 'graphics card' : 'processor'}
        </div>
        {phase.outputs.length > 1 && (
          <Button size="sm" variant="secondary" icon={<Archive />} loading={zipping} onClick={() => void all()}>
            Download all as ZIP
          </Button>
        )}
      </div>
      {phase.outputs.map((o) => {
        const def = defs.find((d) => d.id === o.id)!;
        const Icon = OUTPUT_ICONS[o.id];
        return (
          <div key={o.id} className="fl-panel vr-result">
            <div className="vr-result-head">
              <span className={`vr-result-icon is-${o.id}`}>
                <Icon aria-hidden="true" />
              </span>
              <div className="vr-result-body">
                <div className="vr-result-title">{def.label}</div>
                <div className="fl-dim vr-result-meta">
                  {def.hint} · {formatBytes(o.file.size)}
                </div>
              </div>
            </div>
            <Player file={o.file} />
            <div className="vr-result-actions">
              <Button size="sm" variant="primary" icon={<Download />} onClick={() => downloadFile(o.file, o.file.name)}>
                Download
              </Button>
              <SaveToLibraryButton file={o.file} from="vocal-remover" />
              <OpenInMenu file={o.file} from="vocal-remover" size="sm" save={false} />
            </div>
          </div>
        );
      })}
    </div>
  );
}

function Landing({ onFiles, dragging, library }: { onFiles: (f: File[]) => void; dragging: boolean; library: LibraryImport }) {
  return (
    <div className="vr-landing">
      <div className="fl-hero">
        <h2>
          Take the vocals out of any song, <span className="fl-grad">right on your device</span>
        </h2>
        <p>Make a karaoke track or an a cappella, split a song into drums, bass, vocals and the rest, or lift the music out from under a voice in a video. The AI runs in your browser.</p>
      </div>
      <DropZone onFiles={onFiles} accept={MEDIA_ACCEPT} multiple={false} active={dragging} title="Drop a song or a video here" hint="or click to choose a file" formats={`Reads ${READABLE_FORMATS_TEXT}`} buttonLabel="Choose a file" icon={<AudioLines />} library={library} tool="vocal-remover" />
      <ul className="fl-features">
        <li className="fl-feature">
          <Music aria-hidden="true" />
          <div>
            <h3>Karaoke in a click</h3>
            <p>The instrumental without the singer, and the vocals on their own, from any song.</p>
          </div>
        </li>
        <li className="fl-feature">
          <Drum aria-hidden="true" />
          <div>
            <h3>Four stems</h3>
            <p>Drums, bass, vocals and everything else as separate files, for remixes, practice and sampling.</p>
          </div>
        </li>
        <li className="fl-feature">
          <Film aria-hidden="true" />
          <div>
            <h3>Videos too</h3>
            <p>Remove the background music from a vlog or interview, or the voice from a clip. The picture is copied untouched.</p>
          </div>
        </li>
        <li className="fl-feature">
          <Sparkles aria-hidden="true" />
          <div>
            <h3>Studio-grade AI</h3>
            <p>HT-Demucs by Meta AI, one of the best open separation models, running on your graphics card or processor.</p>
          </div>
        </li>
        <li className="fl-feature">
          <Lock aria-hidden="true" />
          <div>
            <h3>Private and free</h3>
            <p>No upload, no account, no limit on song length. Only the AI model is downloaded, once.</p>
          </div>
        </li>
      </ul>
    </div>
  );
}
