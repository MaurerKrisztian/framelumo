/**
 * Export pipeline.
 *
 * Render mode: decode (WebCodecs) → composite (WebGL2) → encode (WebCodecs, hardware when
 * available) → mux (Mediabunny). Audio is mixed offline and interleaved with the video.
 *
 * Lossless mode: copies the original compressed packets for plain cuts (no re-encode), cutting
 * at key frames. Practically instant and without any quality loss.
 */
import {
  AudioSample,
  AudioSampleSource,
  BufferTarget,
  CanvasSource,
  EncodedAudioPacketSource,
  EncodedPacketSink,
  EncodedVideoPacketSource,
  Output,
  Quality,
  type AudioCodec,
  type QualityLevel,
  type VideoCodec,
  type VideoSample,
  type VideoSampleSink,
} from 'mediabunny';
import { GIFEncoder, applyPalette, quantize } from 'gifenc';
import { DEFAULT_ADJUST, DEFAULT_CROP, DEFAULT_TRANSFORM } from '../core/defaults';
import { buildAudioSegments, buildScene } from '../core/scene';
import { allClips, clipEnd, getTrack } from '../core/timeline';
import type { Clip, Project, TimeRange } from '../core/types';
import { media, videoTs } from '../media/media-manager';
import type { ICompositor } from '../render/compositor';
import { createCompositor, makeRenderCanvas } from '../render/create';
import { loadFonts } from '../render/text-render';
import { FORMAT_MAP, type ExportFormat, pickAudioCodec, safeFilename } from './formats';

export interface ExportSettings {
  format: ExportFormat;
  width: number;
  height: number;
  fps: number;
  videoCodec: VideoCodec | null;
  audioCodec: AudioCodec | null;
  quality: QualityLevel;
  /** Explicit video bitrate in bits/s, overrides `quality` when set. */
  videoBitrate: number | null;
  audioBitrate: number;
  range: TimeRange;
  includeAudio: boolean;
  hardware: 'no-preference' | 'prefer-hardware' | 'prefer-software';
  lossless: boolean;
  gifLoop: boolean;
  filename: string;
}

export interface ExportProgress {
  progress: number; // 0..1
  stage: string;
  fps?: number;
  eta?: number;
}

export interface ExportResult {
  blob: Blob;
  filename: string;
  mimeType: string;
  elapsed: number;
}

export class ExportCanceled extends Error {
  constructor() {
    super('Export canceled');
  }
}

const EPS = 1e-4;

/** Sequential frame reader used during export (frames are awaited, never dropped). */
class ExportReader {
  private it: AsyncGenerator<VideoSample, void, unknown>;
  private current: VideoSample | null = null;
  private next: VideoSample | null = null;
  private ended = false;
  lastUsed = 0;

  constructor(sink: VideoSampleSink, start: number) {
    this.it = sink.samples(Math.max(0, start));
  }

  private async pull() {
    if (this.ended || this.next) return;
    const r = await this.it.next();
    if (r.done || !r.value) this.ended = true;
    else this.next = r.value;
  }

  async frameAt(ts: number): Promise<VideoSample | null> {
    await this.pull();
    while (this.next && this.next.timestamp <= ts + EPS) {
      this.current?.close();
      this.current = this.next;
      this.next = null;
      await this.pull();
    }
    if (!this.current && this.next) {
      // First frame slightly after the requested time: use it.
      this.current = this.next;
      this.next = null;
    }
    return this.current;
  }

  dispose() {
    void this.it.return(undefined);
    this.current?.close();
    this.next?.close();
    this.current = this.next = null;
  }
}

function yieldToBrowser(): Promise<void> {
  // MessageChannel isn't throttled in background tabs like setTimeout is.
  return new Promise((resolve) => {
    const ch = new MessageChannel();
    ch.port1.onmessage = () => resolve();
    ch.port2.postMessage(0);
  });
}

function even(n: number) {
  return Math.max(2, Math.round(n / 2) * 2);
}

/** Scene rendering loop shared by video and GIF export. */
async function renderFrames(
  p: Project,
  range: TimeRange,
  fps: number,
  comp: ICompositor,
  signal: AbortSignal,
  onFrame: (index: number, total: number, t: number) => Promise<void>,
) {
  const readers = new Map<string, ExportReader>();
  const total = Math.max(1, Math.round((range.end - range.start) * fps));
  try {
    for (let i = 0; i < total; i++) {
      if (signal.aborted) throw new ExportCanceled();
      const t = range.start + i / fps;
      const layers = buildScene(p, t);
      const frames = new Map<string, VideoSample | null>();
      for (const layer of layers) {
        if (layer.kind !== 'video' || !layer.assetId) continue;
        const a = media.get(layer.assetId);
        if (!a?.videoSink) continue;
        const ts = videoTs(a, layer.sourceTime);
        let r = readers.get(layer.clip.id);
        if (!r) {
          r = new ExportReader(a.videoSink, ts);
          readers.set(layer.clip.id, r);
        }
        r.lastUsed = i;
        frames.set(layer.clip.id, await r.frameAt(ts));
      }
      for (const [id, r] of readers) {
        if (i - r.lastUsed > fps * 2) {
          r.dispose();
          readers.delete(id);
        }
      }
      comp.render({
        layers,
        projectWidth: p.width,
        projectHeight: p.height,
        background: p.background,
        time: t,
        getVideoFrame: (l) => frames.get(l.clip.id) ?? null,
        getImage: (id) => media.get(id)?.image ?? null,
      });
      await onFrame(i, total, t);
      if (i % 8 === 0) await yieldToBrowser();
    }
  } finally {
    for (const r of readers.values()) r.dispose();
  }
}

export async function runExport(
  project: Project,
  settings: ExportSettings,
  onProgress: (p: ExportProgress) => void,
  signal: AbortSignal,
): Promise<ExportResult> {
  const started = performance.now();
  if (settings.lossless) return runLossless(project, settings, onProgress, signal, started);
  const fmt = FORMAT_MAP[settings.format];
  if (fmt.kind === 'gif') return runGif(project, settings, onProgress, signal, started);

  const range = settings.range;
  const duration = range.end - range.start;
  if (duration <= 0) throw new Error('Nothing to export: the timeline is empty.');
  const width = even(settings.width);
  const height = even(settings.height);
  const fps = settings.fps;

  const textStyles = Object.values(project.clips)
    .filter((c) => c.type === 'text' && c.textStyle)
    .map((c) => c.textStyle!);
  await loadFonts(textStyles);

  const output = new Output({ format: fmt.make(), target: new BufferTarget() });
  const isVideo = fmt.kind === 'video';
  let canvas: HTMLCanvasElement | OffscreenCanvas | null = null;
  let comp: ICompositor | null = null;
  let videoSource: CanvasSource | null = null;

  if (isVideo) {
    if (!settings.videoCodec) throw new Error('No video encoder is available for this format in your browser.');
    canvas = makeRenderCanvas(width, height);
    comp = createCompositor(canvas, { preserveDrawingBuffer: true });
    comp.setSize(width, height);
    videoSource = new CanvasSource(canvas, {
      codec: settings.videoCodec,
      quality: settings.videoBitrate ? new Quality({ bitrate: settings.videoBitrate }) : new Quality(settings.quality),
      keyFrameInterval: 2,
      latencyMode: 'quality',
      hardwareAcceleration: settings.hardware,
    });
    output.addVideoTrack(videoSource, { frameRate: fps });
  }

  // Audio
  const sampleRate = 48000;
  let audioSource: AudioSampleSource | null = null;
  const segs = buildAudioSegments(project).filter((s) => s.end > range.start && s.start < range.end);
  const wantAudio = (settings.includeAudio || !isVideo) && segs.length > 0;
  if (wantAudio) {
    const codec = await pickAudioCodec(fmt, settings.audioCodec);
    if (!codec) {
      if (!isVideo) throw new Error('No audio encoder for this format is available in your browser.');
    } else {
      audioSource = new AudioSampleSource({
        codec,
        quality: codec.startsWith('pcm') ? undefined : new Quality({ bitrate: settings.audioBitrate }),
      });
      output.addAudioTrack(audioSource);
    }
  } else if (!isVideo) {
    throw new Error('There is no audio on the timeline to export.');
  }

  const mixer = new (await import('./audio-mix')).AudioMixer(project, sampleRate);
  let audioUntil = range.start;
  const pushAudio = async (until: number) => {
    if (!audioSource) return;
    until = Math.min(until, range.end);
    while (audioUntil < until - 1e-6) {
      if (signal.aborted) throw new ExportCanceled();
      const end = Math.min(until, audioUntil + 1);
      const { data, frames } = await mixer.render(audioUntil, end);
      if (frames > 0) {
        const sample = new AudioSample({
          data,
          format: 'f32-planar',
          numberOfChannels: 2,
          sampleRate,
          timestamp: audioUntil - range.start,
        });
        await audioSource.add(sample);
        sample.close();
      }
      audioUntil = end;
    }
  };

  try {
    await output.start();
    if (isVideo && comp && videoSource) {
      const vs = videoSource;
      let lastReport = 0;
      await renderFrames(project, range, fps, comp, signal, async (i, total, t) => {
        await vs.add(i / fps, 1 / fps);
        await pushAudio(t + 1);
        const now = performance.now();
        if (now - lastReport > 150 || i === total - 1) {
          lastReport = now;
          const elapsed = (now - started) / 1000;
          const rate = (i + 1) / Math.max(0.001, elapsed);
          onProgress({ progress: (i + 1) / total, stage: 'Rendering', fps: rate, eta: (total - i - 1) / Math.max(0.001, rate) });
        }
      });
      await pushAudio(range.end);
    } else {
      // Audio-only export.
      let t = range.start;
      while (t < range.end - 1e-6) {
        const next = Math.min(range.end, t + 2);
        await pushAudio(next);
        t = next;
        const elapsed = (performance.now() - started) / 1000;
        const prog = (t - range.start) / duration;
        onProgress({ progress: prog, stage: 'Mixing audio', eta: prog > 0 ? (elapsed / prog) * (1 - prog) : undefined });
        await yieldToBrowser();
      }
    }
    if (signal.aborted) throw new ExportCanceled();
    onProgress({ progress: 1, stage: 'Finalizing' });
    await output.finalize();
  } catch (e) {
    await output.cancel().catch(() => {});
    throw e;
  } finally {
    comp?.dispose();
  }

  const buffer = (output.target as BufferTarget).buffer;
  if (!buffer) throw new Error('Export produced no data.');
  const mimeType = await output.getMimeType().catch(() => fmt.make().mimeType);
  const blob = new Blob([buffer], { type: mimeType.split(';')[0] });
  return {
    blob,
    filename: `${safeFilename(settings.filename)}.${fmt.ext}`,
    mimeType,
    elapsed: (performance.now() - started) / 1000,
  };
}

// ---------------------------------------------------------------------------
// GIF
// ---------------------------------------------------------------------------

async function runGif(
  project: Project,
  settings: ExportSettings,
  onProgress: (p: ExportProgress) => void,
  signal: AbortSignal,
  started: number,
): Promise<ExportResult> {
  const width = Math.max(2, Math.round(settings.width));
  const height = Math.max(2, Math.round(settings.height));
  const fps = Math.min(30, settings.fps);
  const canvas = makeRenderCanvas(width, height);
  const comp = createCompositor(canvas, { preserveDrawingBuffer: true });
  comp.setSize(width, height);
  const textStyles = Object.values(project.clips)
    .filter((c) => c.type === 'text' && c.textStyle)
    .map((c) => c.textStyle!);
  await loadFonts(textStyles);
  const read = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(width, height) : document.createElement('canvas');
  read.width = width;
  read.height = height;
  const rctx = read.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
  const gif = GIFEncoder();
  const delay = Math.round(1000 / fps);
  try {
    await renderFrames(project, settings.range, fps, comp, signal, async (i, total) => {
      rctx.drawImage(canvas as CanvasImageSource, 0, 0);
      const { data } = rctx.getImageData(0, 0, width, height);
      const palette = quantize(data, 256, { format: 'rgb565' });
      const index = applyPalette(data, palette, 'rgb565');
      gif.writeFrame(index, width, height, { palette, delay, repeat: settings.gifLoop ? 0 : -1 });
      const elapsed = (performance.now() - started) / 1000;
      const rate = (i + 1) / Math.max(0.001, elapsed);
      onProgress({ progress: (i + 1) / total, stage: 'Encoding GIF', fps: rate, eta: (total - i - 1) / rate });
    });
  } finally {
    comp.dispose();
  }
  gif.finish();
  const bytes = gif.bytes();
  const blob = new Blob([bytes.slice().buffer], { type: 'image/gif' });
  return { blob, filename: `${safeFilename(settings.filename)}.gif`, mimeType: 'image/gif', elapsed: (performance.now() - started) / 1000 };
}

// ---------------------------------------------------------------------------
// Lossless (packet copy)
// ---------------------------------------------------------------------------

export interface LosslessPlan {
  ok: boolean;
  reason?: string;
  assetId?: string;
  /** Source segments (asset-relative seconds) in output order. */
  segments?: { start: number; end: number }[];
  includeAudio?: boolean;
  formats?: ExportFormat[];
}

const sameJSON = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

function isPlainClip(c: Clip): string | null {
  if (c.speed !== 1) return 'a clip has a speed change';
  if (!sameJSON(c.adjust, DEFAULT_ADJUST) || c.filter || c.chroma?.enabled) return 'a clip has color effects or filters';
  if (!sameJSON(c.crop, DEFAULT_CROP)) return 'a clip is cropped';
  const t = c.transform;
  if (t.x !== DEFAULT_TRANSFORM.x || t.y !== DEFAULT_TRANSFORM.y || t.scale !== 1 || t.rotation !== 0 || t.opacity !== 1 || t.flipH || t.flipV)
    return 'a clip is transformed';
  if (c.transitionIn || c.animIn || c.animOut) return 'a clip has transitions or animations';
  if (Object.values(c.keyframes).some((k) => k && k.length)) return 'a clip has keyframes';
  if (c.fadeIn > 0 || c.fadeOut > 0 || Math.abs(c.volume - 1) > 1e-3) return 'a clip has volume changes or fades';
  if (c.bgBlur) return 'a clip uses a blurred background';
  return null;
}

/** Checks whether the timeline can be exported without re-encoding. */
export function planLossless(project: Project, range: TimeRange): LosslessPlan {
  const clips = allClips(project).filter((c) => c.start < range.end - EPS && clipEnd(c) > range.start + EPS);
  if (!clips.length) return { ok: false, reason: 'The timeline is empty.' };
  const visual = clips.filter((c) => c.type !== 'audio');
  if (visual.some((c) => c.type !== 'video')) return { ok: false, reason: 'Text, images or color clips need re-encoding.' };
  const assetIds = new Set(clips.map((c) => c.assetId));
  if (assetIds.size !== 1) return { ok: false, reason: 'Lossless export works with clips from a single source file.' };
  const assetId = [...assetIds][0]!;
  const asset = project.assets[assetId];
  if (!asset || asset.kind !== 'video') return { ok: false, reason: 'Lossless export needs a video source.' };
  const videoClips = clips.filter((c) => c.type === 'video');
  const audioClips = clips.filter((c) => c.type === 'audio');
  if (!videoClips.length) return { ok: false, reason: 'Lossless export needs a video clip.' };
  const tracks = new Set(videoClips.map((c) => c.trackId));
  if (tracks.size !== 1) return { ok: false, reason: 'All clips must be on one track (no overlays).' };
  for (const c of clips) {
    const r = isPlainClip(c);
    if (r) return { ok: false, reason: `Not possible because ${r}.` };
  }
  const track = getTrack(project, videoClips[0].trackId);
  if (track?.hidden) return { ok: false, reason: 'The video track is hidden.' };
  // Detached audio must line up exactly with the video clips.
  if (audioClips.length) {
    const match = audioClips.every((a) =>
      videoClips.some((v) => Math.abs(v.start - a.start) < 1e-3 && Math.abs(v.duration - a.duration) < 1e-3 && Math.abs(v.in - a.in) < 1e-3),
    );
    if (!match) return { ok: false, reason: 'Separate audio clips must line up with the video.' };
  }
  const sorted = [...videoClips].sort((a, b) => a.start - b.start);
  const segments = sorted.map((c) => {
    const s = Math.max(c.start, range.start);
    const e = Math.min(clipEnd(c), range.end);
    return { start: c.in + (s - c.start), end: c.in + (e - c.start) };
  });
  const audioOn =
    asset.hasAudio &&
    (sorted.some((c) => !c.muted && !getTrack(project, c.trackId)?.muted) ||
      audioClips.some((a) => !a.muted && !getTrack(project, a.trackId)?.muted));
  const codec = asset.videoCodec;
  const formats: ExportFormat[] = [];
  for (const f of ['mp4', 'mov', 'mkv', 'webm'] as ExportFormat[]) {
    const info = FORMAT_MAP[f];
    if (codec && info.videoCodecs.includes(codec as VideoCodec)) {
      if (!audioOn || !asset.audioCodec || info.audioCodecs.includes(asset.audioCodec as AudioCodec) || f === 'mkv') formats.push(f);
    }
  }
  if (!formats.length) return { ok: false, reason: `The ${codec ?? 'source'} codec can't be copied into a supported container.` };
  return { ok: true, assetId, segments, includeAudio: audioOn, formats };
}

async function runLossless(
  project: Project,
  settings: ExportSettings,
  onProgress: (p: ExportProgress) => void,
  signal: AbortSignal,
  started: number,
): Promise<ExportResult> {
  const plan = planLossless(project, settings.range);
  if (!plan.ok || !plan.assetId || !plan.segments) throw new Error(plan.reason ?? 'Lossless export is not possible.');
  const fmtId = plan.formats!.includes(settings.format) ? settings.format : plan.formats![0];
  const fmt = FORMAT_MAP[fmtId];
  const asset = media.get(plan.assetId);
  if (!asset?.input || !asset.videoTrack) throw new Error('Source media is not available.');
  const vTrack = asset.videoTrack;
  const aTrack = plan.includeAudio && settings.includeAudio ? asset.audioTrack : null;
  const off = asset.meta.startOffset;
  const vCodec = (await vTrack.getCodec())!;
  const aCodec = aTrack ? await aTrack.getCodec() : null;

  const output = new Output({ format: fmt.make(), target: new BufferTarget() });
  const vSource = new EncodedVideoPacketSource(vCodec);
  output.addVideoTrack(vSource, { rotation: await vTrack.getRotation() });
  let aSource: EncodedAudioPacketSource | null = null;
  if (aTrack && aCodec && fmt.make().getSupportedAudioCodecs().includes(aCodec)) {
    aSource = new EncodedAudioPacketSource(aCodec);
    output.addAudioTrack(aSource);
  }
  const vSink = new EncodedPacketSink(vTrack);
  const aSink = aSource && aTrack ? new EncodedPacketSink(aTrack) : null;
  const vConfig = await vTrack.getDecoderConfig();
  const aConfig = aTrack ? await aTrack.getDecoderConfig() : null;
  const totalSrc = plan.segments.reduce((s, x) => s + (x.end - x.start), 0);

  try {
    await output.start();
    let outT = 0;
    let firstV = true;
    let firstA = true;
    let lastAudioTs = -Infinity;
    let done = 0;
    for (const seg of plan.segments) {
      if (signal.aborted) throw new ExportCanceled();
      const key =
        (await vSink.getKeyPacket(seg.start + off, { verifyKeyPackets: true })) ?? (await vSink.getFirstKeyPacket({ verifyKeyPackets: true }));
      if (!key) continue;
      const segStartTs = key.timestamp;
      const endTs = seg.end + off;
      const gop: Awaited<ReturnType<typeof vSink.getFirstPacket>>[] = [];
      for await (const pkt of vSink.packets(key)) {
        if (signal.aborted) throw new ExportCanceled();
        if (pkt !== key && pkt.type === 'key' && pkt.timestamp >= endTs - EPS) break;
        gop.push(pkt);
      }
      let lastIdx = -1;
      gop.forEach((pk, i) => {
        if (pk && pk.timestamp < endTs - EPS) lastIdx = i;
      });
      const used = gop.slice(0, lastIdx + 1).filter((pk) => pk && (pk === key || pk.timestamp >= segStartTs - EPS));
      let segEndTs = segStartTs;
      for (const pk of used) {
        if (!pk) continue;
        segEndTs = Math.max(segEndTs, pk.timestamp + pk.duration);
        await vSource.add(pk.clone({ timestamp: Math.max(0, pk.timestamp - segStartTs + outT) }), firstV && vConfig ? { decoderConfig: vConfig } : undefined);
        firstV = false;
      }
      if (aSink && aSource) {
        const startPkt = (await aSink.getPacket(segStartTs)) ?? (await aSink.getFirstPacket());
        if (startPkt) {
          for await (const ap of aSink.packets(startPkt)) {
            if (ap.timestamp >= segEndTs - EPS) break;
            const ts = ap.timestamp - segStartTs + outT;
            if (ts < -EPS || ts <= lastAudioTs + EPS) continue;
            await aSource.add(ap.clone({ timestamp: ts }), firstA && aConfig ? { decoderConfig: aConfig } : undefined);
            firstA = false;
            lastAudioTs = ts;
          }
        }
      }
      outT += segEndTs - segStartTs;
      done += seg.end - seg.start;
      onProgress({ progress: Math.min(0.99, done / Math.max(0.001, totalSrc)), stage: 'Copying streams' });
      await yieldToBrowser();
    }
    onProgress({ progress: 1, stage: 'Finalizing' });
    await output.finalize();
  } catch (e) {
    await output.cancel().catch(() => {});
    throw e;
  }
  const buffer = (output.target as BufferTarget).buffer!;
  const mimeType = await output.getMimeType().catch(() => fmt.make().mimeType);
  return {
    blob: new Blob([buffer], { type: mimeType.split(';')[0] }),
    filename: `${safeFilename(settings.filename)}.${fmt.ext}`,
    mimeType,
    elapsed: (performance.now() - started) / 1000,
  };
}
