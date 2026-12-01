import { useEffect, useRef, useState } from 'react';
import { Archive, Camera, Download, FolderPlus, LayoutGrid, Images } from 'lucide-react';
import { Button, Field, Range, Segmented, Select, Spinner, toast, useObjectUrl } from '@framelumo/ui';
import { abortError, createZip, downloadFile, formatBytes, formatTimePrecise, openInput, saveToLibrary, stripExtension, type MediaInfo } from '@framelumo/media';
import { CanvasSink } from 'mediabunny';
import { FileHeader, FilePicker, HeroText, JobError, ToolPage, useMediaFile } from '../shared/ToolPage';

type Mode = 'interval' | 'count' | 'pick';
type Fmt = 'jpeg' | 'png' | 'webp';

interface Still {
  time: number;
  blob: Blob;
  url: string;
}

const EXT: Record<Fmt, string> = { jpeg: 'jpg', png: 'png', webp: 'webp' };
const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);

function timesFor(info: MediaInfo, mode: Mode, interval: number, count: number): number[] {
  const d = info.duration;
  if (mode === 'interval') {
    const out: number[] = [];
    for (let t = Math.min(0.05, d / 2); t < d && out.length < 500; t += interval) out.push(t);
    return out;
  }
  // Evenly spaced, avoiding the very first and last frame (often black).
  return Array.from({ length: count }, (_, i) => ((i + 0.5) * d) / count);
}

async function toBlob(canvas: OffscreenCanvas, fmt: Fmt): Promise<Blob> {
  return canvas.convertToBlob({ type: `image/${fmt}`, quality: fmt === 'png' ? undefined : 0.9 });
}

async function grab(file: File, info: MediaInfo, times: number[], width: number, fmt: Fmt, onStill: (s: Still) => void, signal: AbortSignal) {
  const input = openInput(file);
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track) throw new Error('This file has no video.');
    const v = info.video!;
    const w = even(Math.min(width || v.width, v.width));
    const h = even((w * v.height) / v.width);
    const sink = new CanvasSink(track, { width: w, height: h, fit: 'fill', poolSize: 2 });
    const out = new OffscreenCanvas(w, h);
    const ctx = out.getContext('2d')!;
    let i = 0;
    for await (const frame of sink.canvasesAtTimestamps(times.map((t) => info.startTime + t))) {
      if (signal.aborted) throw abortError();
      const t = times[i++];
      if (!frame) continue;
      ctx.drawImage(frame.canvas as CanvasImageSource, 0, 0, w, h);
      const blob = await toBlob(out, fmt);
      onStill({ time: t, blob, url: URL.createObjectURL(blob) });
    }
  } finally {
    input.dispose();
  }
}

/** One image with all stills in a grid, a header and time codes. */
async function contactSheet(stills: Still[], info: MediaInfo, name: string, fmt: Fmt): Promise<Blob> {
  const bitmaps = await Promise.all(stills.map((s) => createImageBitmap(s.blob)));
  const cols = stills.length <= 4 ? 2 : stills.length <= 9 ? 3 : stills.length <= 20 ? 4 : 5;
  const rows = Math.ceil(stills.length / cols);
  const cellW = 480;
  const cellH = Math.round((cellW * bitmaps[0].height) / bitmaps[0].width);
  const pad = 16;
  const head = 72;
  const W = cols * cellW + (cols + 1) * pad;
  const H = head + rows * cellH + (rows + 1) * pad;
  const c = new OffscreenCanvas(W, H);
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#0b0c11';
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = '#eceef4';
  ctx.font = "600 24px 'Inter Variable', system-ui, sans-serif";
  ctx.fillText(name, pad, 38);
  ctx.fillStyle = '#a5abbc';
  ctx.font = "400 16px 'Inter Variable', system-ui, sans-serif";
  const v = info.video!;
  ctx.fillText(`${formatTimePrecise(info.duration)} · ${v.width}×${v.height} · ${Math.round(v.fps)} fps · ${formatBytes(info.size)}`, pad, 62);
  bitmaps.forEach((b, i) => {
    const x = pad + (i % cols) * (cellW + pad);
    const y = head + pad + Math.floor(i / cols) * (cellH + pad);
    ctx.drawImage(b, x, y, cellW, cellH);
    const label = formatTimePrecise(stills[i].time);
    ctx.font = "600 15px 'Inter Variable', system-ui, sans-serif";
    const tw = ctx.measureText(label).width;
    ctx.fillStyle = 'rgba(0,0,0,0.72)';
    ctx.fillRect(x + cellW - tw - 18, y + cellH - 30, tw + 12, 22);
    ctx.fillStyle = '#fff';
    ctx.fillText(label, x + cellW - tw - 12, y + cellH - 13);
    b.close();
  });
  return toBlob(c, fmt === 'png' ? 'png' : 'jpeg');
}

export default function Frames() {
  const media = useMediaFile();
  const { file, info } = media;
  const [mode, setMode] = useState<Mode>('interval');
  const [interval, setIntervalSec] = useState(5);
  const [count, setCount] = useState(12);
  const [width, setWidth] = useState(0);
  const [fmt, setFmt] = useState<Fmt>('jpeg');
  const [stills, setStills] = useState<Still[]>([]);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const controller = useRef<AbortController | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const url = useObjectUrl(file);

  const clear = () => {
    controller.current?.abort();
    setStills((s) => {
      s.forEach((x) => URL.revokeObjectURL(x.url));
      return [];
    });
  };
  useEffect(() => clear, []);

  const run = async (times: number[], append = false) => {
    if (!file || !info) return;
    if (!append) clear();
    const c = new AbortController();
    controller.current = c;
    setRunning(true);
    setError(null);
    try {
      await grab(file, info, times, width, fmt, (s) => setStills((list) => [...list, s].sort((a, b) => a.time - b.time)), c.signal);
    } catch (e) {
      if (!c.signal.aborted) setError((e as Error).message);
    } finally {
      setRunning(false);
    }
  };

  const base = file ? stripExtension(file.name) : 'video';
  const stillName = (s: Still) => `${base}-${formatTimePrecise(s.time).replace(/[:.]/g, '-')}.${EXT[fmt]}`;
  const planned = info && mode !== 'pick' ? timesFor(info, mode, interval, count).length : 0;

  return (
    <ToolPage page="extract-frames" library={media.library}>
      {!file ? (
        <>
          <HeroText title={<>Save frames from a video</>} text="Grab a still every few seconds, a set number spread over the video, or the exact frame you pause on. Download them one by one, as a ZIP, or as one contact sheet." />
          <FilePicker onFiles={(f) => void media.open(f)} dragging={media.dragging} library={media.library} page="extract-frames" />
        </>
      ) : (
        <div className="vt-work">
          <FileHeader
            file={file}
            info={info}
            onClose={() => {
              clear();
              media.reset();
            }}
            disabled={running}
          />
          {media.error && <JobError message={media.error} />}
          {info && (
            <div className="vt-split">
              <div className="fl-panel fl-panel-pad vt-frames-player">
                {url && <video ref={videoRef} src={url} controls playsInline />}
                {mode === 'pick' && (
                  <Button variant="primary" icon={<Camera />} disabled={running} onClick={() => void run([videoRef.current?.currentTime ?? 0], true)}>
                    Save this frame
                  </Button>
                )}
              </div>
              <div className="vt-controls fl-panel fl-panel-pad">
                <Field label="Which frames">
                  <Segmented<Mode>
                    label="Which frames"
                    value={mode}
                    onChange={setMode}
                    options={[
                      { value: 'interval', label: 'Every…' },
                      { value: 'count', label: 'How many' },
                      { value: 'pick', label: 'Pick' },
                    ]}
                  />
                </Field>
                {mode === 'interval' && (
                  <Field label="Every" aside={`${interval} s · ${planned} frames`}>
                    <Range label="Seconds between frames" min={0.5} max={60} step={0.5} value={interval} onChange={setIntervalSec} />
                  </Field>
                )}
                {mode === 'count' && (
                  <Field label="Frames" aside={count}>
                    <Range label="Number of frames" min={2} max={60} value={count} onChange={setCount} />
                  </Field>
                )}
                {mode === 'pick' && <p className="fl-hint">Pause the video where you want a still, then press “Save this frame”. Use the arrow keys on the player to step.</p>}
                <Field label="Size">
                  <Select
                    label="Image width"
                    value={width}
                    onChange={setWidth}
                    options={[
                      { value: 0, label: `Original (${info.video!.width}×${info.video!.height})` },
                      ...[1920, 1280, 640, 320].filter((w) => w < info.video!.width).map((w) => ({ value: w, label: `${w} px wide` })),
                    ]}
                  />
                </Field>
                <Field label="Format">
                  <Segmented<Fmt>
                    label="Image format"
                    value={fmt}
                    onChange={setFmt}
                    options={[
                      { value: 'jpeg', label: 'JPG' },
                      { value: 'png', label: 'PNG' },
                      { value: 'webp', label: 'WebP' },
                    ]}
                  />
                </Field>
                {mode !== 'pick' && (
                  <div className="vt-gap">
                    <Button variant="primary" size="lg" block icon={<Images />} loading={running} onClick={() => void run(timesFor(info, mode, interval, count))}>
                      Extract {planned} frames
                    </Button>
                    {planned >= 500 && <p className="fl-hint">Limited to 500 frames; choose a longer interval for the whole video.</p>}
                  </div>
                )}
              </div>
            </div>
          )}
          {error && <JobError message={error} />}
          {stills.length > 0 && (
            <div className="fl-panel fl-panel-pad">
              <div className="vt-list-head">
                <strong>
                  {stills.length} frame{stills.length === 1 ? '' : 's'}
                </strong>
                {running && <Spinner label="Extracting" />}
                <div className="fl-btn-row vt-push">
                  <Button
                    size="sm"
                    variant="secondary"
                    icon={<LayoutGrid />}
                    disabled={running}
                    onClick={async () => {
                      try {
                        downloadFile(await contactSheet(stills, info!, file.name, fmt), `${base}-contact-sheet.${fmt === 'png' ? 'png' : 'jpg'}`);
                      } catch (e) {
                        toast((e as Error).message, { tone: 'error' });
                      }
                    }}
                  >
                    Contact sheet
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    icon={<FolderPlus />}
                    disabled={running}
                    onClick={async () => {
                      try {
                        for (const s of stills) await saveToLibrary(new File([s.blob], stillName(s), { type: s.blob.type }), { from: 'video-tools/extract-frames' });
                        toast(`Saved ${stills.length} frame${stills.length === 1 ? '' : 's'} to My files.`, { tone: 'success' });
                      } catch (e) {
                        toast((e as Error).message, { tone: 'error' });
                      }
                    }}
                  >
                    Save to My files
                  </Button>
                  <Button size="sm" variant="primary" icon={<Archive />} disabled={running} onClick={async () => downloadFile(await createZip(stills.map((s) => ({ name: stillName(s), blob: s.blob }))), `${base}-frames.zip`)}>
                    Download all (ZIP)
                  </Button>
                </div>
              </div>
              <ul className="vt-stills">
                {stills.map((s) => (
                  <li key={`${s.time}-${s.url}`}>
                    <img src={s.url} alt={`Frame at ${formatTimePrecise(s.time)}`} loading="lazy" />
                    <span className="vt-still-time fl-num">{formatTimePrecise(s.time)}</span>
                    <button type="button" className="vt-still-dl" title="Download this frame" aria-label={`Download the frame at ${formatTimePrecise(s.time)}`} onClick={() => downloadFile(s.blob, stillName(s))}>
                      <Download aria-hidden="true" />
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </ToolPage>
  );
}
