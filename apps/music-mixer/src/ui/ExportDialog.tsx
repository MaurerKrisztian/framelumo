import { useEffect, useMemo, useRef, useState } from 'react';
import { ClipboardCopy, Download, FileText, ListMusic, RotateCcw } from 'lucide-react';
import { Button, Choices, Dialog, Field, Notice, OpenInMenu, ProgressBar, SaveToLibraryButton, Segmented, Switch, toast, usePersistentState } from '@framelumo/ui';
import { copyText, downloadFile } from '@framelumo/media/download';
import { formatBytes, safeFilename } from '@framelumo/media/format';
import type { ExportProgress } from '../engine/export';
import { EXPORT_FORMATS, estimateBytes, isExportFormat, type ExportFormat, type WavDepth } from '../engine/formats';
import { mixSampleRate } from '../engine/plan';
import { canPickSaveFile, isQuotaError, pickSaveFile } from '../files';
import { mixer, useMixer } from '../store';
import { formatLength, formatTime } from './format';

interface Prefs {
  format: ExportFormat;
  bitrates: Partial<Record<ExportFormat, number>>;
  wavDepth: WavDepth;
  /** 0 = the songs' own. */
  sampleRate: number;
  artist: string;
  /** Write into a file the person picks, instead of downloading. */
  askWhere: boolean;
}

const DEFAULT_PREFS: Prefs = { format: 'mp3', bitrates: {}, wavDepth: 16, sampleRate: 0, artist: '', askWhere: false };

const isPrefs = (v: unknown): v is Prefs => !!v && typeof v === 'object' && isExportFormat((v as Prefs).format);

const ORDER: ExportFormat[] = ['mp3', 'm4a', 'wav', 'flac', 'ogg'];

const kHz = (r: number) => `${(r / 1000).toFixed(r % 1000 ? 1 : 0)} kHz`;

/** Keeps the screen on while a long export runs (a sleeping computer would pause it). */
function useWakeLock(active: boolean) {
  useEffect(() => {
    if (!active || !('wakeLock' in navigator)) return;
    let lock: WakeLockSentinel | null = null;
    let done = false;
    const take = () =>
      void navigator.wakeLock
        .request('screen')
        .then((l) => (done ? void l.release() : (lock = l)))
        .catch(() => {});
    take();
    // The lock is dropped when the tab is hidden; take it again when it's back.
    const onVisible = () => document.visibilityState === 'visible' && take();
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      done = true;
      document.removeEventListener('visibilitychange', onVisible);
      void lock?.release().catch(() => {});
    };
  }, [active]);
}

type Result = { file: File; tracklist: string; cue: string; picked: boolean };
type Failure = { message: string; quota: boolean };

export function ExportDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const project = useMixer((s) => s.project);
  const plan = useMixer((s) => s.plan);
  const analyses = useMixer((s) => s.analyses);
  const status = useMixer((s) => s.status);
  const [stored, setPrefs] = usePersistentState<Prefs>('framelumo.music-mixer.export', DEFAULT_PREFS, isPrefs);
  const prefs: Prefs = { ...DEFAULT_PREFS, ...stored };
  const [name, setName] = useState('');
  const [available, setAvailable] = useState<Record<ExportFormat, boolean> | null>(null);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<ExportProgress | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState<Failure | null>(null);
  const abort = useRef<AbortController | null>(null);
  useWakeLock(running);

  useEffect(() => {
    if (!open) return;
    setName(project?.name ?? 'Mix');
    setResult(null);
    setError(null);
    let alive = true;
    void import('../engine/export')
      .then((m) => m.availableFormats())
      .then((a) => alive && setAvailable(a))
      .catch(() => alive && setAvailable(null));
    return () => {
      alive = false;
    };
    // Only when it opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const format: ExportFormat = available && !available[prefs.format] ? 'wav' : prefs.format;
  const info = EXPORT_FORMATS[format];
  const bitrate = Math.min(prefs.bitrates[format] ?? info.defaultBitrate ?? 192_000, info.maxBitrate ?? Infinity);

  const tracks = project?.tracks ?? [];
  const waiting = tracks.filter((t) => status[t.id]?.kind !== 'ready' || !analyses[t.fileKey]);
  const analysing = waiting.filter((t) => ['loading', 'analysing'].includes(status[t.id]?.kind ?? 'loading'));
  const own = useMemo(() => mixSampleRate(tracks.map((t) => analyses[t.fileKey]?.sampleRate).filter((r): r is number => !!r)), [tracks, analyses]);
  const outRate = format === 'ogg' ? 48000 : prefs.sampleRate || own;
  const duration = plan?.duration ?? 0;
  const estimate = estimateBytes(format, duration, outRate, 2, bitrate, prefs.wavDepth);
  const base = safeFilename(name.trim() || project?.name || 'Mix', 'mix');
  const canPick = canPickSaveFile();
  const ask = canPick && prefs.askWhere;

  const close = () => {
    abort.current?.abort();
    onClose();
  };

  const run = async (pick = ask) => {
    let handle: FileSystemFileHandle | undefined;
    if (pick) {
      // First of all: the save dialog only opens while the click still counts.
      try {
        handle = (await pickSaveFile(`${base}.${info.ext}`, { description: `${info.label} audio`, mime: info.mime, ext: info.ext })) ?? undefined;
      } catch (e) {
        setError({ message: (e as Error).message || 'The save dialog didn’t open.', quota: false });
        return;
      }
      if (!handle) return;
    }
    const ctrl = new AbortController();
    abort.current = ctrl;
    setRunning(true);
    setProgress(null);
    setError(null);
    setResult(null);
    try {
      const r = await mixer.export(
        { format, bitrate, wavDepth: prefs.wavDepth, sampleRate: prefs.sampleRate, name: name.trim() || project?.name || 'Mix', artist: prefs.artist.trim() },
        { signal: ctrl.signal, onProgress: setProgress, handle },
      );
      setResult({ ...r, picked: !!handle });
      if (!handle) downloadFile(r.file, r.file.name);
    } catch (e) {
      if (ctrl.signal.aborted) toast('Export cancelled.');
      else setError({ message: (e as Error).message || 'The export failed.', quota: isQuotaError(e) });
    } finally {
      if (abort.current === ctrl) abort.current = null;
      setRunning(false);
    }
  };

  if (!project) return null;

  const formatOptions = ORDER.map((id) => {
    const f = EXPORT_FORMATS[id];
    const off = available ? !available[id] : false;
    return { value: id, label: f.label, description: off ? 'Not in this browser' : f.description, disabled: off };
  });

  const left = progress && progress.speed > 0 ? (duration - progress.seconds) / progress.speed : null;

  return (
    <Dialog
      open={open}
      onClose={close}
      title={result ? 'Your mix is ready' : 'Export the mix'}
      wide
      footer={
        result ? (
          <>
            <Button variant="ghost" icon={<RotateCcw />} onClick={() => setResult(null)}>
              Export again
            </Button>
            <Button variant="primary" onClick={onClose}>
              Done
            </Button>
          </>
        ) : running ? (
          <Button variant="ghost" onClick={() => abort.current?.abort()}>
            Cancel export
          </Button>
        ) : (
          <>
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button variant="primary" icon={<Download />} disabled={!plan?.placements.length} onClick={() => void run()}>
              Export {info.label}
              {ask ? '…' : ''}
            </Button>
          </>
        )
      }
    >
      {result ? (
        <div className="mx-export-done">
          <Notice tone="success" title="Saved">
            {result.file.name} · {formatBytes(result.file.size)} · {formatLength(duration)}. {result.picked ? 'It is where you chose to save it.' : 'It is in your downloads.'}
          </Notice>
          <div className="fl-btn-row">
            {!result.picked && (
              <Button variant="secondary" icon={<Download />} onClick={() => downloadFile(result.file, result.file.name)}>
                Download again
              </Button>
            )}
            <SaveToLibraryButton file={result.file} from="music-mixer" size="md" />
            <OpenInMenu file={result.file} from="music-mixer" save={false} />
          </div>
          <div className="mx-tracklist">
            <div className="mx-tracklist-head">
              <h3>
                <ListMusic aria-hidden="true" /> Tracklist
              </h3>
              <div className="fl-btn-row">
                <Button size="sm" variant="ghost" icon={<ClipboardCopy />} onClick={() => void copyText(result.tracklist).then((ok) => toast(ok ? 'Tracklist copied.' : 'Copying isn’t allowed here.', { tone: ok ? 'success' : 'error' }))}>
                  Copy
                </Button>
                <Button size="sm" variant="ghost" icon={<FileText />} onClick={() => downloadFile(new Blob([result.tracklist], { type: 'text/plain' }), `${base}.txt`)}>
                  .txt
                </Button>
                <Button size="sm" variant="ghost" icon={<FileText />} title="A CUE sheet: players and DJ software show the songs as chapters" onClick={() => downloadFile(new Blob([result.cue], { type: 'application/x-cue' }), `${base}.cue`)}>
                  .cue
                </Button>
              </div>
            </div>
            <pre className="fl-num">{result.tracklist}</pre>
            <p className="fl-hint">Paste it under your upload (YouTube turns the times into chapters), or keep the CUE sheet next to the file.</p>
          </div>
        </div>
      ) : running ? (
        <div className="mx-export-progress">
          <ProgressBar value={progress?.fraction ?? null} label="Exporting" />
          <p className="fl-num mx-export-line">
            <b>{progress ? `${Math.round(progress.fraction * 100)}%` : 'Starting…'}</b>
            {progress && (
              <span className="fl-dim">
                {' '}
                · {formatTime(progress.seconds, duration >= 3600)} of {formatTime(duration)} · {formatBytes(progress.bytes)}
                {progress.speed > 0 && ` · ${progress.speed >= 10 ? Math.round(progress.speed) : progress.speed.toFixed(1)}× real time`}
                {left !== null && left > 1 && ` · about ${formatLength(left)} left`}
              </span>
            )}
          </p>
          <p className="fl-hint">The mix is written straight to disk, so any length works. Keep this tab open; you can use other tabs meanwhile.</p>
        </div>
      ) : (
        <div className="mx-export">
          {error &&
            (error.quota ? (
              <Notice
                tone="error"
                title="The browser ran out of room for the file"
                action={
                  canPick && (
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => {
                        setPrefs({ ...prefs, askWhere: true });
                        void run(true);
                      }}
                    >
                      Choose where to save, and try again
                    </Button>
                  )
                }
              >
                {canPick
                  ? 'Private windows, or a nearly full disk, leave little room. Save it straight into a folder instead: then nothing is kept in the browser.'
                  : 'Private windows, or a nearly full disk, leave little room. Try a normal window, or MP3 (a much smaller file).'}
              </Notice>
            ) : (
              <Notice tone="error" title="The export stopped">
                {error.message}
              </Notice>
            ))}
          {waiting.length > 0 && (
            <Notice tone="warn">
              {analysing.length === waiting.length
                ? `${waiting.length} ${waiting.length === 1 ? 'song is' : 'songs are'} still being analysed and would be left out. Wait a moment for the full mix.`
                : `${waiting.length} ${waiting.length === 1 ? 'song isn’t' : 'songs aren’t'} ready (a file is missing or can’t be read) and will be left out.`}
            </Notice>
          )}
          <Field label="Format">
            <Choices<ExportFormat> label="Format" columns={150} value={format} onChange={(f) => setPrefs({ ...prefs, format: f })} options={formatOptions} />
          </Field>
          {info.bitrates && (
            <Field label="Quality" hint={bitrate >= 256_000 ? 'Best quality, bigger file.' : bitrate <= 96_000 ? 'Small file; fine for a preview.' : 'Great for music.'}>
              <Segmented<number>
                label="Bitrate"
                value={bitrate}
                onChange={(v) => setPrefs({ ...prefs, bitrates: { ...prefs.bitrates, [format]: v } })}
                options={info.bitrates.map((b) => ({ value: b, label: `${b / 1000}k` }))}
              />
            </Field>
          )}
          {format === 'wav' && (
            <Field label="Bit depth" hint={duration * outRate * 2 * (prefs.wavDepth / 8) > 4e9 ? 'Over 4 GB: written as RF64 (a WAV for big files).' : undefined}>
              <Segmented<WavDepth>
                label="Bit depth"
                value={prefs.wavDepth}
                onChange={(v) => setPrefs({ ...prefs, wavDepth: v })}
                options={[
                  { value: 16, label: '16-bit' },
                  { value: 24, label: '24-bit' },
                  { value: 32, label: '32-bit float' },
                ]}
              />
            </Field>
          )}
          {format !== 'ogg' && (
            <Field label="Sample rate">
              <Segmented<number>
                label="Sample rate"
                value={prefs.sampleRate === own ? 0 : prefs.sampleRate}
                onChange={(v) => setPrefs({ ...prefs, sampleRate: v })}
                options={[{ value: 0, label: `As the songs (${kHz(own)})` }, ...[44100, 48000].filter((r) => r !== own).map((r) => ({ value: r, label: kHz(r) }))]}
              />
            </Field>
          )}
          <div className="mx-two">
            <Field label="Name" htmlFor="mx-export-name" aside={<span className="fl-dim">.{info.ext}</span>}>
              <input id="mx-export-name" className="fl-input" value={name} maxLength={120} onChange={(e) => setName(e.target.value)} spellCheck={false} />
            </Field>
            <Field label="Artist" htmlFor="mx-export-artist" hint={info.tags ? undefined : 'WAV files don’t keep it.'}>
              <input id="mx-export-artist" className="fl-input" value={prefs.artist} maxLength={120} placeholder="Your DJ name (optional)" onChange={(e) => setPrefs({ ...prefs, artist: e.target.value })} />
            </Field>
          </div>
          {canPick && (
            <Switch
              checked={prefs.askWhere}
              onChange={(v) => setPrefs({ ...prefs, askWhere: v })}
              label="Choose where to save"
              hint="The mix is written straight into the file you pick, with no copy in the browser’s storage."
            />
          )}
          <p className="fl-hint fl-num mx-estimate">
            {formatLength(duration)} · {tracks.length - waiting.length} {tracks.length - waiting.length === 1 ? 'song' : 'songs'} · about {formatBytes(estimate)} · {kHz(outRate)} stereo
            {project.settings.limiter ? ' · limiter on' : ''}
          </p>
          <p className="fl-hint">A tracklist with times and a CUE sheet come with it.</p>
        </div>
      )}
    </Dialog>
  );
}
