import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AudioLines, AudioWaveform, Download, FileAudio, Film, Gauge, Lock, Mic, RotateCcw, Scissors, Sparkles, Volume2, Wand2, X } from 'lucide-react';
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
  Switch,
  Toaster,
  toast,
  useBeforeUnload,
  useFileDrop,
  useIncomingFiles,
  useObjectUrl,
  usePersistentState,
  SaveToLibraryButton,
  useWebMcpTools,
  type LibraryImport,
} from '@framelumo/ui';
import { downloadFile, filterMedia, formatBytes, formatDuration, MEDIA_ACCEPT, probe, READABLE_FORMATS_TEXT, type FormatId, type MediaInfo } from '@framelumo/media';
import { pageTitle } from '@framelumo/media/site';
import type { CleanRequest, CleanResponse, CleanStats } from './clean.worker';
import { DEFAULT_OPTIONS, defaultOutput, outputChoices, sanitizeOptions, TARGETS, type CleanOptions, type Denoise, type Target } from './options';

/** The tools for AI agents (WebMCP), loaded only in browsers that support it. */
const loadAgentTools = () => import('./webmcp');

const ACCENT: [string, string] = ['#34d399', '#60a5fa'];

type Phase =
  | { kind: 'idle' }
  | { kind: 'probing' }
  | { kind: 'ready' }
  | { kind: 'running'; stage: 'analyze' | 'render'; progress: number }
  | { kind: 'done'; file: File; stats: CleanStats; before: Float32Array; after: Float32Array }
  | { kind: 'error'; message: string };

export function App() {
  const [file, setFile] = useState<File | null>(null);
  const [info, setInfo] = useState<MediaInfo | null>(null);
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' });
  const [stored, setStored] = usePersistentState<CleanOptions>('framelumo.audio-cleaner.options', DEFAULT_OPTIONS);
  const options = useMemo(() => sanitizeOptions(stored), [stored]);
  const [output, setOutput] = useState<FormatId>('mp3');
  const worker = useRef<Worker | null>(null);

  const open = useCallback(async (f: File) => {
    worker.current?.terminate();
    worker.current = null;
    setFile(f);
    setInfo(null);
    setPhase({ kind: 'probing' });
    try {
      const i = await probe(f);
      if (!i.audio) throw new Error(`"${f.name}" has no sound to clean up.`);
      setInfo(i);
      setOutput(defaultOutput(!!i.video, f.name));
      setPhase({ kind: 'ready' });
    } catch (e) {
      setPhase({ kind: 'error', message: (e as Error).message });
    }
  }, []);

  const onFiles = useCallback((files: File[]) => void open(files[0]), [open]);
  const library: LibraryImport = { accept: ['audio', 'video'], onFiles };
  const running = phase.kind === 'running';
  const dragging = useFileDrop(onFiles, { accept: MEDIA_ACCEPT, multiple: false, disabled: running }, (bad) => toast(`${bad[0].name} isn’t audio or video.`, { tone: 'error' }));
  useIncomingFiles((r) => {
    const media = filterMedia(r.files, ['audio', 'video']);
    if (media.length) void open(media[0]);
  });
  useBeforeUnload(running, 'The sound is still being cleaned up.');
  useEffect(() => () => worker.current?.terminate(), []);

  useEffect(() => {
    const base = 'Audio Cleaner · Framelumo';
    document.title = phase.kind === 'running' ? `${Math.round(phase.progress * 100)}% · ${base}` : phase.kind === 'done' ? `✓ Done · ${base}` : pageTitle;
  }, [phase]);

  // The latest state, for AI tools that wait for a step to finish.
  const live = useRef({ phase, file, info });
  live.current = { phase, file, info };

  const start = (override?: { options: CleanOptions; output: FormatId }) => {
    const { file, info } = live.current;
    if (!file || !info) return;
    worker.current?.terminate();
    const w = new Worker(new URL('./clean.worker.ts', import.meta.url), { type: 'module' });
    worker.current = w;
    setPhase({ kind: 'running', stage: 'analyze', progress: 0 });
    w.onmessage = (e: MessageEvent<CleanResponse>) => {
      const m = e.data;
      if (m.type === 'progress') setPhase({ kind: 'running', stage: m.stage, progress: m.progress });
      else if (m.type === 'done') {
        setPhase({ kind: 'done', file: m.file, stats: m.stats, before: m.before, after: m.after });
        w.terminate();
        worker.current = null;
      } else {
        setPhase({ kind: 'error', message: m.message });
        w.terminate();
        worker.current = null;
      }
    };
    w.onerror = (e) => setPhase({ kind: 'error', message: e.message || 'The audio worker crashed.' });
    const req: CleanRequest = {
      file,
      info: {
        duration: info.duration,
        startTime: info.startTime,
        hasVideo: !!info.video,
        videoBitrate: info.video?.bitrate ?? null,
        channels: info.audio?.channels ?? 2,
      },
      options: override?.options ?? options,
      output: override?.output ?? output,
    };
    w.postMessage(req);
  };

  const cancel = () => {
    worker.current?.terminate();
    worker.current = null;
    setPhase({ kind: 'ready' });
  };

  const reset = () => {
    cancel();
    setFile(null);
    setInfo(null);
    setPhase({ kind: 'idle' });
  };

  useWebMcpTools(loadAgentTools, (m) =>
    m.cleanerTools({
      open,
      start,
      phase: () => live.current.phase,
      file: () => live.current.file,
      info: () => live.current.info,
      options,
      setOptions: setStored,
      output,
      setOutput,
    }),
  );

  const set = <K extends keyof CleanOptions>(k: K, v: CleanOptions[K]) => {
    setStored({ ...options, [k]: v });
    if (phase.kind === 'done') setPhase({ kind: 'ready' });
  };

  return (
    <AppShell title="Audio Cleaner" icon="./favicon.svg" accent={ACCENT} tool="audio-cleaner" library={running ? undefined : library}>
      <DropOverlay visible={dragging} label="Drop to open" />
      <BrowserSupport required={['audio-decode', 'wasm-simd']} optional={['storage']} />
      {!file ? (
        <Landing onFiles={onFiles} dragging={dragging} library={library} />
      ) : (
        <div className="ac-layout">
          <section className="ac-main">
            <FileCard file={file} info={info} onClose={reset} disabled={running} />
            {phase.kind === 'error' && (
              <Notice tone="error" title="Something went wrong">
                {phase.message}
              </Notice>
            )}
            {phase.kind === 'done' ? <Result file={file} info={info} phase={phase} /> : <Original file={file} info={info} />}
          </section>

          <aside className="ac-side">
            <div className="fl-panel fl-panel-pad">
              <Field label="Noise reduction" hint={options.denoise === 'off' ? 'Background noise is left as it is.' : 'AI trained on speech (RNNoise). Music and sound effects are reduced too.'}>
                <Segmented<Denoise>
                  label="Noise reduction"
                  value={options.denoise}
                  onChange={(v) => set('denoise', v)}
                  options={[
                    { value: 'off', label: 'Off' },
                    { value: 'light', label: 'Gentle' },
                    { value: 'full', label: 'Strong' },
                  ]}
                />
              </Field>
              <div className="fl-field">
                <Switch checked={options.rumble} onChange={(v) => set('rumble', v)} label="Remove rumble" hint="Cuts low hum, desk thumps and wind below 80 Hz." />
              </div>
              <div className="fl-field">
                <Switch checked={options.level} onChange={(v) => set('level', v)} label="Even out the volume" hint="Brings quiet passages up and loud ones down, e.g. two speakers." />
              </div>
              <Field label="Loudness" hint={TARGETS[options.target].hint}>
                <Choices<Target>
                  label="Loudness target"
                  columns={120}
                  value={options.target}
                  onChange={(v) => set('target', v)}
                  options={(Object.keys(TARGETS) as Target[]).map((t) => ({ value: t, label: TARGETS[t].label, description: TARGETS[t].lufs === null ? 'Peaks only' : `${TARGETS[t].lufs} LUFS` }))}
                />
              </Field>
              <div className="fl-field">
                <Switch
                  checked={options.shortenPauses}
                  onChange={(v) => set('shortenPauses', v)}
                  label="Shorten long pauses"
                  hint={info?.video ? 'Cuts the same moments from the video (it is re-encoded).' : 'Tightens up talks and voice notes.'}
                />
              </div>
              {options.shortenPauses && (
                <Field label="Longest pause" aside={`${options.maxPause.toFixed(1)} s`}>
                  <Range label="Longest pause in seconds" min={0.3} max={2} step={0.1} value={options.maxPause} onChange={(v) => set('maxPause', v)} />
                </Field>
              )}
              {info && (
                <Field label="Save as">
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

              <div className="ac-actions">
                {phase.kind === 'running' ? (
                  <>
                    <ProgressBar value={phase.progress} label="Progress" />
                    <div className="ac-status">
                      <span className="fl-dim fl-num">
                        {phase.stage === 'analyze' ? 'Removing noise and measuring…' : 'Leveling and saving…'} {Math.round(phase.progress * 100)}%
                      </span>
                      <Button size="sm" variant="ghost" onClick={cancel}>
                        Cancel
                      </Button>
                    </div>
                  </>
                ) : phase.kind === 'done' ? (
                  <>
                    <Button variant="primary" size="lg" block icon={<Download />} onClick={() => downloadFile(phase.file, phase.file.name)}>
                      Download {formatBytes(phase.file.size)}
                    </Button>
                    <SaveToLibraryButton block size="md" file={phase.file} from="audio-cleaner" />
                    <OpenInMenu file={phase.file} from="audio-cleaner" block save={false} />
                    <Button variant="ghost" block icon={<RotateCcw />} onClick={() => start()}>
                      Run again
                    </Button>
                  </>
                ) : (
                  <Button variant="primary" size="lg" block icon={<Wand2 />} disabled={phase.kind !== 'ready'} loading={phase.kind === 'probing'} onClick={() => start()}>
                    Clean up the sound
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

function FileCard({ file, info, onClose, disabled }: { file: File; info: MediaInfo | null; onClose: () => void; disabled: boolean }) {
  return (
    <div className="ac-file fl-panel">
      <div className="ac-file-icon">{info?.video ? <Film aria-hidden="true" /> : <FileAudio aria-hidden="true" />}</div>
      <div className="ac-file-body">
        <div className="ac-file-name" title={file.name}>
          {file.name}
        </div>
        <div className="fl-dim ac-file-meta">
          {info
            ? [formatDuration(info.duration), formatBytes(file.size), info.audio ? `${info.audio.channels === 1 ? 'mono' : 'stereo'} · ${Math.round(info.audio.sampleRate / 100) / 10} kHz` : null, info.video ? `${info.video.width}×${info.video.height} video` : null]
                .filter(Boolean)
                .join(' · ')
            : 'Reading file…'}
        </div>
      </div>
      <Button size="sm" variant="ghost" iconOnly icon={<X />} title="Close this file" onClick={onClose} disabled={disabled} />
    </div>
  );
}

function Player({ file, video }: { file: Blob; video: boolean }) {
  const url = useObjectUrl(file);
  if (!url) return null;
  return video ? <video className="ac-video" src={url} controls playsInline /> : <audio className="ac-audio" src={url} controls />;
}

function Original({ file, info }: { file: File; info: MediaInfo | null }) {
  return (
    <div className="ac-player fl-panel fl-panel-pad">
      <div className="fl-section-title">Original</div>
      <Player file={file} video={!!info?.video} />
      <p className="fl-hint">Choose the settings on the right, then clean up the sound. Your file stays on this device.</p>
    </div>
  );
}

const fmtLufs = (v: number) => (isFinite(v) ? `${v.toFixed(1)} LUFS` : 'silent');
const fmtDb = (v: number) => (isFinite(v) ? `${v.toFixed(1)} dB` : '–');

function Result({ file, info, phase }: { file: File; info: MediaInfo | null; phase: Extract<Phase, { kind: 'done' }> }) {
  const { stats } = phase;
  const [which, setWhich] = useState<'after' | 'before'>('after');
  const video = !!info?.video && phase.file.type.startsWith('video/');
  return (
    <div className="ac-result">
      <div className="ac-stats">
        <Stat icon={<Gauge />} label="Loudness" value={fmtLufs(stats.after.lufs)} was={fmtLufs(stats.before.lufs)} />
        <Stat icon={<Volume2 />} label="Peak" value={fmtDb(stats.after.peak)} was={fmtDb(stats.before.peak)} />
        {stats.noiseReduction !== null && <Stat icon={<Sparkles />} label="Background noise" value={stats.noiseReduction >= 40 ? '−40+ dB' : `−${stats.noiseReduction.toFixed(0)} dB`} />}
        {stats.pauses > 0 && <Stat icon={<Scissors />} label="Pauses shortened" value={`${stats.pauses}`} was={`${formatDuration(stats.removedSeconds)} removed`} />}
      </div>
      <div className="fl-panel fl-panel-pad">
        <Waveform before={phase.before} after={phase.after} />
      </div>
      <div className="ac-player fl-panel fl-panel-pad">
        <Segmented
          label="Listen to"
          value={which}
          onChange={setWhich}
          options={[
            { value: 'after', label: 'Cleaned' },
            { value: 'before', label: 'Original' },
          ]}
        />
        {which === 'after' ? <Player file={phase.file} video={video} /> : <Player file={file} video={!!info?.video} />}
      </div>
    </div>
  );
}

function Stat({ icon, label, value, was }: { icon: ReactNode; label: string; value: string; was?: string }) {
  return (
    <div className="ac-stat fl-panel">
      <span className="ac-stat-icon">{icon}</span>
      <div>
        <div className="ac-stat-label">{label}</div>
        <div className="ac-stat-value">{value}</div>
        {was && <div className="ac-stat-was">{label === 'Pauses shortened' ? was : `was ${was}`}</div>}
      </div>
    </div>
  );
}

/** Before/after levels: peak per column, on a square-root scale so quiet parts stay visible. */
function Waveform({ before, after }: { before: Float32Array; after: Float32Array }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = c.clientWidth;
    const h = c.clientHeight;
    c.width = Math.round(w * dpr);
    c.height = Math.round(h * dpr);
    const ctx = c.getContext('2d')!;
    ctx.scale(dpr, dpr);
    const styles = getComputedStyle(c);
    const draw = (data: Float32Array, top: number, height: number, color: string) => {
      ctx.fillStyle = color;
      const cols = Math.floor(w);
      const mid = top + height / 2;
      for (let x = 0; x < cols; x++) {
        const a = Math.floor((x / cols) * data.length);
        const b = Math.max(a + 1, Math.floor(((x + 1) / cols) * data.length));
        let peak = 0;
        for (let i = a; i < b && i < data.length; i++) if (data[i] > peak) peak = data[i];
        const v = Math.sqrt(Math.min(1, peak)) * (height / 2 - 2);
        ctx.fillRect(x, mid - v, 1, Math.max(1, v * 2));
      }
    };
    ctx.clearRect(0, 0, w, h);
    const half = h / 2 - 6;
    draw(before, 0, half, styles.getPropertyValue('--text-faint') || '#6f7588');
    draw(after, h / 2 + 6, half, styles.getPropertyValue('--accent') || '#34d399');
  }, [before, after]);
  return (
    <div className="ac-wave">
      <div className="ac-wave-labels">
        <span>Before</span>
        <span>After</span>
      </div>
      <canvas ref={ref} aria-label="Waveform before and after cleaning" role="img" />
    </div>
  );
}

function Landing({ onFiles, dragging, library }: { onFiles: (f: File[]) => void; dragging: boolean; library: LibraryImport }) {
  return (
    <div className="ac-landing">
      <div className="fl-hero">
        <h2>
          Studio-clean voice, <span className="fl-grad">without the studio</span>
        </h2>
        <p>Remove background noise and hum, even out the volume and hit podcast loudness in one click. Works on audio files and on the sound of your videos.</p>
      </div>
      <DropZone onFiles={onFiles} accept={MEDIA_ACCEPT} multiple={false} active={dragging} title="Drop a recording here" hint="or click to choose a file" formats={`Reads ${READABLE_FORMATS_TEXT}`} buttonLabel="Choose a file" icon={<AudioLines />} library={library} tool="audio-cleaner" />
      <ul className="fl-features">
        <li className="fl-feature">
          <Mic aria-hidden="true" />
          <div>
            <h3>AI noise removal</h3>
            <p>Fans, traffic, keyboard clatter and room hiss fade away while the voice stays natural.</p>
          </div>
        </li>
        <li className="fl-feature">
          <Gauge aria-hidden="true" />
          <div>
            <h3>Right loudness, every time</h3>
            <p>Measured to the broadcast standard (LUFS) and limited to -1 dBTP: ready for podcasts, YouTube or TV.</p>
          </div>
        </li>
        <li className="fl-feature">
          <AudioWaveform aria-hidden="true" />
          <div>
            <h3>Even volume</h3>
            <p>The leveler lifts the quiet guest and tames the loud laugh, so nobody reaches for the volume knob.</p>
          </div>
        </li>
        <li className="fl-feature">
          <Scissors aria-hidden="true" />
          <div>
            <h3>Tighter pacing</h3>
            <p>Shorten long pauses in talks, tutorials and voice notes. Videos are cut in the same places.</p>
          </div>
        </li>
        <li className="fl-feature">
          <Lock aria-hidden="true" />
          <div>
            <h3>Private</h3>
            <p>Everything runs on your device. Long recordings are processed on disk, not in memory.</p>
          </div>
        </li>
      </ul>
    </div>
  );
}
