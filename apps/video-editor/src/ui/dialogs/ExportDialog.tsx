import { Check, CheckCircle2, Cpu, Download, FileAudio, FileVideo, FolderPlus, Image as ImageIcon, Loader2, RotateCcw, Zap } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { QualityLevel, VideoCodec } from 'mediabunny';
import { formatBytes, formatDuration, formatTime } from '../../core/time';
import { projectDuration } from '../../core/timeline';
import { buildAudioSegments } from '../../core/scene';
import { ExportCanceled, planLossless, runExport, type ExportProgress, type ExportResult } from '../../export/exporter';
import { encodableVideoCodecs, FORMAT_MAP, FORMATS, VIDEO_CODEC_LABEL, type ExportFormat } from '../../export/formats';
import { engine } from '../../playback/engine';
import { downloadBlob } from '../../state/actions';
import { useEditor } from '../../state/store';
import { cls, Modal, Segmented, Toggle } from '../common/controls';
import { ToolIcon, useHandoffSupported } from '@framelumo/ui';
import { fileKind, handoffActions, saveToLibrary, sendToTool } from '@framelumo/media';

const QUALITY: { value: QualityLevel; label: string; bpp: number }[] = [
  { value: 'low', label: 'Small', bpp: 0.045 },
  { value: 'medium', label: 'Balanced', bpp: 0.075 },
  { value: 'high', label: 'High', bpp: 0.11 },
  { value: 'very-high', label: 'Best', bpp: 0.17 },
];

const RES = [2160, 1440, 1080, 720, 480, 360];

function even(n: number) {
  return Math.max(2, Math.round(n / 2) * 2);
}

const LS_KEY = 'quickcut.export';
interface Saved {
  format?: ExportFormat;
  quality?: QualityLevel;
  hardware?: 'no-preference' | 'prefer-hardware' | 'prefer-software';
}
function loadSaved(): Saved {
  try {
    return JSON.parse(localStorage.getItem(LS_KEY) || '{}') as Saved;
  } catch {
    return {};
  }
}

export function ExportDialog() {
  const project = useEditor((s) => s.project);
  const range = useEditor((s) => s.range);
  const set = useEditor((s) => s.set);
  const saved = useMemo(loadSaved, []);
  const duration = projectDuration(project);
  const hasVisual = Object.values(project.clips).some((c) => c.type !== 'audio');
  const hasAudio = buildAudioSegments(project).length > 0;

  const [format, setFormat] = useState<ExportFormat>(() => saved.format ?? (hasVisual ? 'mp4' : 'mp3'));
  const fmt = FORMAT_MAP[format];
  const [res, setRes] = useState<number | 'project'>('project');
  const [fps, setFps] = useState(project.fps);
  const [quality, setQuality] = useState<QualityLevel>(saved.quality ?? 'high');
  const [bitrateMbps, setBitrateMbps] = useState<number | null>(null);
  const [codec, setCodec] = useState<VideoCodec | null>(null);
  const [codecs, setCodecs] = useState<VideoCodec[] | null>(null);
  const [includeAudio, setIncludeAudio] = useState(true);
  const [audioKbps, setAudioKbps] = useState(192);
  const [useRange, setUseRange] = useState(!!range);
  const [hardware, setHardware] = useState<'no-preference' | 'prefer-hardware' | 'prefer-software'>(saved.hardware ?? 'no-preference');
  const [lossless, setLossless] = useState(false);
  const [gifWidth, setGifWidth] = useState(480);
  const [gifFps, setGifFps] = useState(15);
  const [filename, setFilename] = useState(project.name || 'export');
  const [phase, setPhase] = useState<'setup' | 'running' | 'done' | 'error'>('setup');
  const [progress, setProgress] = useState<ExportProgress | null>(null);
  const [result, setResult] = useState<(ExportResult & { url: string }) | null>(null);
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const exportRange = useRange && range ? range : { start: 0, end: duration };
  const ratio = project.width / project.height;
  const dims = useMemo(() => {
    if (fmt.kind === 'gif') return { w: even(gifWidth), h: even(gifWidth / ratio) };
    if (res === 'project') return { w: project.width, h: project.height };
    return ratio >= 1 ? { w: even(res * ratio), h: res } : { w: res, h: even(res / ratio) };
  }, [res, ratio, project.width, project.height, fmt.kind, gifWidth]);

  const plan = useMemo(() => planLossless(project, exportRange), [project, exportRange.start, exportRange.end]);
  const losslessOn = lossless && plan.ok && fmt.kind === 'video' && (plan.formats ?? []).includes(format);

  useEffect(() => {
    let cancelled = false;
    setCodecs(null);
    if (fmt.kind !== 'video') return;
    void encodableVideoCodecs(fmt, dims.w, dims.h).then((list) => {
      if (cancelled) return;
      setCodecs(list);
      setCodec((c) => (c && list.includes(c) ? c : (list[0] ?? null)));
    });
    return () => {
      cancelled = true;
    };
  }, [format, dims.w, dims.h]);

  useEffect(() => () => abortRef.current?.abort(), []);
  useEffect(() => () => void (result && URL.revokeObjectURL(result.url)), [result]);

  const est = useMemo(() => {
    const d = exportRange.end - exportRange.start;
    if (fmt.kind === 'audio') return ((format === 'wav' ? 48000 * 2 * 16 : audioKbps * 1000) * d) / 8;
    if (fmt.kind === 'gif') return dims.w * dims.h * gifFps * d * 0.35;
    if (losslessOn) {
      const a = plan.assetId ? project.assets[plan.assetId] : null;
      return a ? (a.size / Math.max(1, a.duration)) * d : 0;
    }
    const q = QUALITY.find((x) => x.value === quality)!;
    const eff = codec === 'avc' || codec === 'vp8' ? 1 : 0.65;
    const vbps = bitrateMbps ? bitrateMbps * 1e6 : q.bpp * eff * dims.w * dims.h * fps;
    return ((vbps + (includeAudio && hasAudio ? audioKbps * 1000 : 0)) * d) / 8;
  }, [exportRange, fmt.kind, format, audioKbps, dims, gifFps, losslessOn, plan, project.assets, quality, codec, bitrateMbps, fps, includeAudio, hasAudio]);

  const start = async () => {
    try {
      localStorage.setItem(LS_KEY, JSON.stringify({ format, quality, hardware }));
    } catch {
      /* ignore */
    }
    if (engine.isPlaying) engine.pause();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    setPhase('running');
    setProgress({ progress: 0, stage: 'Preparing' });
    setError(null);
    try {
      const r = await runExport(
        useEditor.getState().project,
        {
          format,
          width: dims.w,
          height: dims.h,
          fps: fmt.kind === 'gif' ? gifFps : fps,
          videoCodec: codec,
          audioCodec: null,
          quality,
          videoBitrate: bitrateMbps ? bitrateMbps * 1e6 : null,
          audioBitrate: audioKbps * 1000,
          range: exportRange,
          includeAudio,
          hardware,
          lossless: losslessOn,
          gifLoop: true,
          filename,
        },
        setProgress,
        ctrl.signal,
      );
      const url = URL.createObjectURL(r.blob);
      setResult({ ...r, url });
      setPhase('done');
      void downloadBlob(r.blob, r.filename);
    } catch (e) {
      if (e instanceof ExportCanceled || ctrl.signal.aborted) {
        setPhase('setup');
        return;
      }
      console.error(e);
      setError((e as Error)?.message ?? String(e));
      setPhase('error');
    } finally {
      abortRef.current = null;
    }
  };

  const close = () => {
    if (phase === 'running' && !window.confirm('Cancel the export?')) return;
    abortRef.current?.abort();
    set({ exportOpen: false });
  };

  const canExport = duration > 0 && (fmt.kind !== 'video' || losslessOn || !!codec) && (fmt.kind !== 'audio' || hasAudio) && (fmt.kind === 'audio' || hasVisual || fmt.kind === 'video');

  return (
    <Modal
      title="Export"
      onClose={close}
      width={760}
      icon={<Download size={18} />}
      footer={
        phase === 'setup' ? (
          <>
            <span className="hint">
              ≈ {formatBytes(est)} · {formatDuration(exportRange.end - exportRange.start)}
              {fmt.kind !== 'audio' && ` · ${dims.w}×${dims.h}`}
            </span>
            <span style={{ flex: 1 }} />
            <button type="button" className="btn ghost" onClick={close}>
              Cancel
            </button>
            <button type="button" className="btn primary" disabled={!canExport} onClick={() => void start()}>
              {losslessOn ? <Zap size={15} /> : <Download size={15} />} Export {fmt.label}
            </button>
          </>
        ) : phase === 'running' ? (
          <>
            <span className="hint">Keep this tab open while exporting for the best speed.</span>
            <span style={{ flex: 1 }} />
            <button type="button" className="btn danger" onClick={() => abortRef.current?.abort()}>
              Cancel export
            </button>
          </>
        ) : (
          <>
            <span style={{ flex: 1 }} />
            <button type="button" className="btn" onClick={() => setPhase('setup')}>
              <RotateCcw size={14} /> Export again
            </button>
            {result && (
              <button type="button" className="btn primary" onClick={() => void downloadBlob(result.blob, result.filename)}>
                <Download size={15} /> Download again
              </button>
            )}
          </>
        )
      }
    >
      {phase === 'setup' && (
        <>
          <div className="format-grid">
            {FORMATS.map((f) => {
              const disabled = (f.kind === 'audio' && !hasAudio) || (f.kind !== 'audio' && !hasVisual && f.kind === 'gif');
              const Icon = f.kind === 'audio' ? FileAudio : f.kind === 'gif' ? ImageIcon : FileVideo;
              return (
                <button key={f.id} type="button" className={cls('format-card', format === f.id && 'on')} disabled={disabled} style={disabled ? { opacity: 0.4 } : undefined} onClick={() => setFormat(f.id)}>
                  <b>
                    <Icon size={15} /> {f.label}
                  </b>
                  <span>{f.description}</span>
                </button>
              );
            })}
          </div>

          {fmt.kind === 'video' && plan.ok && (plan.formats ?? []).includes(format) && (
            <div className={cls('callout', lossless && 'good')}>
              <Zap size={18} color="#fbbf24" style={{ flexShrink: 0, marginTop: 1 }} />
              <div style={{ flex: 1 }}>
                <b>Fast lossless export</b> — copies the original video and audio without re-encoding. Exports in seconds with zero quality loss.
                Cuts snap to the nearest key frame, so they can be a fraction of a second off.
              </div>
              <Toggle value={lossless} onChange={setLossless} title="Fast lossless export" />
            </div>
          )}
          {fmt.kind === 'video' && !plan.ok && plan.reason && Object.keys(project.clips).length > 0 && (
            <div className="hint">
              <Zap size={12} style={{ verticalAlign: -2 }} /> Lossless export unavailable: {plan.reason}
            </div>
          )}

          <div className="form-grid">
            <label htmlFor="exp-name">File name</label>
            <div className="row">
              <input id="exp-name" className="input grow" value={filename} onChange={(e) => setFilename(e.target.value)} onKeyDown={(e) => e.stopPropagation()} />
              <span className="hint">.{fmt.ext}</span>
            </div>

            {range && (
              <>
                <label>Range</label>
                <Segmented<'all' | 'range'>
                  value={useRange ? 'range' : 'all'}
                  onChange={(v) => setUseRange(v === 'range')}
                  options={[
                    { value: 'all', label: `Whole timeline (${formatDuration(duration)})` },
                    { value: 'range', label: `In/out ${formatTime(range.start)}–${formatTime(range.end)}` },
                  ]}
                />
              </>
            )}

            {fmt.kind === 'video' && !losslessOn && (
              <>
                <label>Resolution</label>
                <select className="select" value={res} onChange={(e) => setRes(e.target.value === 'project' ? 'project' : Number(e.target.value))}>
                  <option value="project">
                    Project ({project.width}×{project.height})
                  </option>
                  {RES.map((r) => {
                    const w = ratio >= 1 ? even(r * ratio) : r;
                    const h = ratio >= 1 ? r : even(r / ratio);
                    return (
                      <option key={r} value={r}>
                        {r === 2160 ? '4K' : `${r}p`} ({w}×{h})
                      </option>
                    );
                  })}
                </select>

                <label>Frame rate</label>
                <select className="select" value={fps} onChange={(e) => setFps(Number(e.target.value))}>
                  {[...new Set([project.fps, 24, 25, 30, 50, 60])].sort((a, b) => a - b).map((f) => (
                    <option key={f} value={f}>
                      {f} fps{f === project.fps ? ' (project)' : ''}
                    </option>
                  ))}
                </select>

                <label>Quality</label>
                <div className="row">
                  <div className="grow">
                    <Segmented<QualityLevel>
                      value={quality}
                      onChange={(q) => {
                        setQuality(q);
                        setBitrateMbps(null);
                      }}
                      options={QUALITY.map((q) => ({ value: q.value, label: q.label }))}
                    />
                  </div>
                  <input
                    className="input"
                    style={{ width: 92 }}
                    type="number"
                    min={0.2}
                    max={200}
                    step={0.5}
                    placeholder="Mbps"
                    title="Custom bitrate in Mbit/s (optional)"
                    value={bitrateMbps ?? ''}
                    onChange={(e) => setBitrateMbps(e.target.value ? Number(e.target.value) : null)}
                    onKeyDown={(e) => e.stopPropagation()}
                  />
                </div>

                <label>Video codec</label>
                <select className="select" value={codec ?? ''} onChange={(e) => setCodec(e.target.value as VideoCodec)} disabled={!codecs?.length}>
                  {codecs === null && <option>Detecting…</option>}
                  {codecs?.length === 0 && <option>No encoder available in this browser</option>}
                  {codecs?.map((c) => (
                    <option key={c} value={c}>
                      {VIDEO_CODEC_LABEL[c] ?? c}
                    </option>
                  ))}
                </select>

                <label>Acceleration</label>
                <select className="select" value={hardware} onChange={(e) => setHardware(e.target.value as typeof hardware)}>
                  <option value="no-preference">Automatic (recommended)</option>
                  <option value="prefer-hardware">Prefer GPU / hardware encoder</option>
                  <option value="prefer-software">Prefer software (most compatible)</option>
                </select>
              </>
            )}

            {fmt.kind === 'gif' && (
              <>
                <label>Width</label>
                <Segmented<number> value={gifWidth} onChange={setGifWidth} options={[320, 480, 640, 800].map((w) => ({ value: w, label: `${w}px` }))} />
                <label>Frame rate</label>
                <Segmented<number> value={gifFps} onChange={setGifFps} options={[10, 15, 20, 25].map((f) => ({ value: f, label: `${f} fps` }))} />
              </>
            )}

            {fmt.kind !== 'gif' && hasAudio && !losslessOn && (
              <>
                <label>Audio</label>
                <div className="row">
                  {fmt.kind === 'video' && <Toggle value={includeAudio} onChange={setIncludeAudio} title="Include audio" />}
                  {format !== 'wav' && (
                    <select className="select grow" value={audioKbps} onChange={(e) => setAudioKbps(Number(e.target.value))} disabled={fmt.kind === 'video' && !includeAudio}>
                      {[96, 128, 160, 192, 256, 320].map((k) => (
                        <option key={k} value={k}>
                          {k} kbps{k === 192 ? ' (recommended)' : ''}
                        </option>
                      ))}
                    </select>
                  )}
                  {format === 'wav' && <span className="hint">16-bit PCM, 48 kHz stereo</span>}
                </div>
              </>
            )}
          </div>
          {fmt.kind === 'video' && !losslessOn && (
            <div className="hint">
              <Cpu size={12} style={{ verticalAlign: -2 }} />{' '}
              {engine.backend === 'canvas2d'
                ? 'WebGL2 is unavailable here, so frames are composited with Canvas 2D; encoding still uses the browser’s video encoder (hardware where available).'
                : 'Rendering runs on your GPU (WebGL2) and the browser’s hardware video encoder where available.'}
            </div>
          )}
        </>
      )}

      {phase === 'running' && progress && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12, padding: '18px 4px' }}>
          <div className="row">
            <Loader2 size={18} className="spin" />
            <b style={{ flex: 1 }}>{progress.stage}…</b>
            <span style={{ fontFamily: 'var(--mono)' }}>{Math.round(progress.progress * 100)}%</span>
          </div>
          <div className="progress">
            <div style={{ width: `${Math.round(progress.progress * 100)}%` }} />
          </div>
          <div className="hint">
            {progress.fps ? `${progress.fps.toFixed(0)} frames/s` : ''}
            {progress.eta !== undefined && isFinite(progress.eta) ? ` · about ${formatDuration(Math.max(1, progress.eta))} left` : ''}
          </div>
        </div>
      )}

      {phase === 'done' && result && (
        <div className="export-result" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div className="callout good">
            <CheckCircle2 size={18} color="var(--success)" style={{ flexShrink: 0 }} />
            <div>
              <b>Done in {result.elapsed < 10 ? result.elapsed.toFixed(1) : Math.round(result.elapsed)}s.</b> {result.filename} ({formatBytes(result.blob.size)}) was downloaded.
            </div>
          </div>
          {fmt.kind === 'video' && <video src={result.url} controls playsInline />}
          {fmt.kind === 'audio' && <audio src={result.url} controls />}
          {fmt.kind === 'gif' && <img src={result.url} alt="Exported GIF" style={{ objectFit: 'contain' }} />}
          {fmt.kind !== 'gif' && <NextSteps blob={result.blob} filename={result.filename} />}
        </div>
      )}

      {phase === 'error' && (
        <div className="callout warn">
          <div>
            <b>Export failed.</b> {error}
            <div className="hint" style={{ marginTop: 6 }}>
              Try another codec or format, choose “Prefer software” acceleration, or lower the resolution.
            </div>
          </div>
        </div>
      )}
    </Modal>
  );
}

/** Buttons that open the exported file in another Framelumo tool (compress, subtitles, …). */
function NextSteps({ blob, filename }: { blob: Blob; filename: string }) {
  const supported = useHandoffSupported();
  const file = useMemo(() => new File([blob], filename, { type: blob.type }), [blob, filename]);
  const actions = handoffActions(fileKind(file), { exclude: 'video-editor', group: 'main' });
  const [saved, setSaved] = useState(false);
  useEffect(() => setSaved(false), [file]);
  if (!supported || !actions.length) return null;
  const save = async () => {
    try {
      await saveToLibrary(file, { from: 'video-editor' });
      setSaved(true);
      useEditor.getState().toast('success', 'Saved to My files: every Framelumo tool can open it now.', 3000);
    } catch (e) {
      useEditor.getState().toast('error', (e as Error).message);
    }
  };
  return (
    <div className="export-next">
      <span className="hint">Keep it or continue in another tool</span>
      <div className="export-next-list">
        <button type="button" className="btn small" disabled={saved} onClick={() => void save()} title="Keep it in this browser to open in any tool later">
          {saved ? <Check size={14} /> : <FolderPlus size={14} />} {saved ? 'Saved to My files' : 'Save to My files'}
        </button>
        {actions.map((a) => (
          <button
            key={a.id}
            type="button"
            className="btn small"
            title={a.hint}
            onClick={() =>
              void sendToTool(a.slug, file, { from: 'video-editor', intent: a.intent, newTab: true }).catch((e: Error) => useEditor.getState().toast('error', e.message))
            }
          >
            <ToolIcon id={a.id} size={14} /> {a.label}
          </button>
        ))}
      </div>
    </div>
  );
}
