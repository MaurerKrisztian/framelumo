/**
 * Runtime registry for imported media. Files are read lazily through Mediabunny's BlobSource,
 * so even multi-gigabyte files are never loaded into memory as a whole. Decoding happens through
 * WebCodecs (hardware accelerated where the platform supports it).
 */
import {
  AudioBufferSink,
  BlobSource,
  CanvasSink,
  Input,
  type InputAudioTrack,
  type InputVideoTrack,
  VideoSampleSink,
} from 'mediabunny';
import { uid } from '../core/defaults';
import { INPUT_FORMATS } from './formats';
import type { AssetKind, AssetMeta, ID } from '../core/types';

export interface RuntimeAsset {
  meta: AssetMeta;
  file: Blob | null;
  input: Input | null;
  videoTrack: InputVideoTrack | null;
  audioTrack: InputAudioTrack | null;
  videoSink: VideoSampleSink | null;
  audioSink: AudioBufferSink | null;
  image: ImageBitmap | null;
  /** Fully decoded audio, used when WebCodecs can't decode the track (older browsers). */
  fallbackAudio: AudioBuffer | null;
  /** Small preview for the media library. */
  thumbUrl: string | null;
  /** Media timestamp of the first video frame (frames can't be requested before it). */
  videoStart: number;
  status: 'ready' | 'missing' | 'error';
  error?: string;
}

export interface AudioChunk {
  buffer: AudioBuffer;
  /** Asset-relative timestamp in seconds. */
  timestamp: number;
  duration: number;
}

const IMAGE_EXT = /\.(png|jpe?g|webp|gif|bmp|avif|svg|ico)$/i;
const MAX_FALLBACK_DECODE_BYTES = 600 * 1024 * 1024;

export class MediaError extends Error {}

type Listener = () => void;

class MediaManager {
  private assets = new Map<ID, RuntimeAsset>();
  private listeners = new Set<Listener>();
  private sharedAudioCtx: AudioContext | null = null;

  subscribe(fn: Listener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit() {
    for (const l of this.listeners) l();
  }

  get(id: ID | null | undefined): RuntimeAsset | undefined {
    return id ? this.assets.get(id) : undefined;
  }

  has(id: ID): boolean {
    return this.assets.has(id);
  }

  all(): RuntimeAsset[] {
    return [...this.assets.values()];
  }

  /** Registers an asset whose file is not available (e.g. restored project without stored media). */
  registerMissing(meta: AssetMeta): RuntimeAsset {
    const ra: RuntimeAsset = {
      meta,
      file: null,
      input: null,
      videoTrack: null,
      audioTrack: null,
      videoSink: null,
      audioSink: null,
      image: null,
      fallbackAudio: null,
      thumbUrl: null,
      videoStart: 0,
      status: 'missing',
    };
    this.assets.set(meta.id, ra);
    this.emit();
    return ra;
  }

  remove(id: ID): void {
    const a = this.assets.get(id);
    if (!a) return;
    try {
      a.input?.dispose();
    } catch {
      /* ignore */
    }
    a.image?.close();
    if (a.thumbUrl?.startsWith('blob:')) URL.revokeObjectURL(a.thumbUrl);
    this.assets.delete(id);
    this.emit();
  }

  clear(): void {
    for (const id of [...this.assets.keys()]) this.remove(id);
  }

  /**
   * Opens and probes a file. When `id` is given the asset keeps that id (used when restoring).
   */
  async open(file: Blob, name: string, id: ID = uid('a')): Promise<RuntimeAsset> {
    const isImage = file.type.startsWith('image/') || IMAGE_EXT.test(name);
    const ra = isImage ? await this.openImage(file, name, id) : await this.openMedia(file, name, id);
    const existing = this.assets.get(id);
    if (existing) this.remove(id);
    this.assets.set(id, ra);
    this.emit();
    return ra;
  }

  private async openImage(file: Blob, name: string, id: ID): Promise<RuntimeAsset> {
    let bitmap: ImageBitmap;
    try {
      if (file.type === 'image/svg+xml' || /\.svg$/i.test(name)) {
        bitmap = await svgToBitmap(file);
      } else {
        bitmap = await createImageBitmap(file, { imageOrientation: 'from-image', premultiplyAlpha: 'premultiply' });
      }
    } catch (e) {
      throw new MediaError(`Could not read image "${name}".`);
    }
    const meta: AssetMeta = {
      id,
      name,
      kind: 'image',
      mimeType: file.type || 'image/*',
      size: file.size,
      duration: 0,
      hasVideo: true,
      hasAudio: false,
      width: bitmap.width,
      height: bitmap.height,
      fps: 0,
      videoCodec: null,
      audioCodec: null,
      sampleRate: 0,
      channels: 0,
      canDecodeVideo: true,
      canDecodeAudio: false,
      startOffset: 0,
      addedAt: Date.now(),
    };
    const thumbUrl = URL.createObjectURL(file);
    return {
      meta,
      file,
      input: null,
      videoTrack: null,
      audioTrack: null,
      videoSink: null,
      audioSink: null,
      image: bitmap,
      fallbackAudio: null,
      thumbUrl,
      videoStart: 0,
      status: 'ready',
    };
  }

  private async openMedia(file: Blob, name: string, id: ID): Promise<RuntimeAsset> {
    const input = new Input({ source: new BlobSource(file), formats: INPUT_FORMATS });
    let readable = false;
    try {
      readable = await input.canRead();
    } catch {
      readable = false;
    }
    if (!readable) {
      input.dispose();
      // Last resort for audio: let the browser try (e.g. formats Mediabunny doesn't parse).
      const fb = await this.tryFallbackAudio(file);
      if (fb) return this.fallbackOnlyAsset(file, name, id, fb);
      throw new MediaError(`"${name}" is not a supported media file. Try MP4, MOV, WebM, MKV, MP3, WAV, OGG, FLAC or AAC.`);
    }

    const videoTrack = await input.getPrimaryVideoTrack();
    const audioTrack = await input.getPrimaryAudioTrack();
    if (!videoTrack && !audioTrack) {
      input.dispose();
      throw new MediaError(`"${name}" has no video or audio track.`);
    }

    const [canDecodeVideo, canDecodeAudio] = await Promise.all([
      videoTrack ? videoTrack.canDecode().catch(() => false) : Promise.resolve(false),
      audioTrack ? audioTrack.canDecode().catch(() => false) : Promise.resolve(false),
    ]);

    const tracks = [videoTrack, audioTrack].filter(Boolean) as (InputVideoTrack | InputAudioTrack)[];
    let startOffset = 0;
    let duration = 0;
    try {
      startOffset = Math.max(0, await input.getFirstTimestamp(tracks));
      duration = (await input.computeDuration(tracks)) - startOffset;
    } catch {
      duration = (await input.getDurationFromMetadata().catch(() => null)) ?? 0;
    }
    if (!isFinite(duration) || duration <= 0) {
      input.dispose();
      throw new MediaError(`"${name}" appears to be empty.`);
    }

    let width = 0;
    let height = 0;
    let fps = 0;
    let videoCodec: string | null = null;
    if (videoTrack) {
      [width, height, videoCodec] = await Promise.all([
        videoTrack.getDisplayWidth(),
        videoTrack.getDisplayHeight(),
        videoTrack.getCodec(),
      ]);
      try {
        const m = await videoTrack.computeFrameRateMetrics({ targetPacketCount: 120 });
        fps = m.bestGuessFrameRate;
      } catch {
        fps = 30;
      }
      if (!isFinite(fps) || fps <= 0 || fps > 1000) fps = 30;
    }
    let sampleRate = 0;
    let channels = 0;
    let audioCodec: string | null = null;
    if (audioTrack) {
      [sampleRate, channels, audioCodec] = await Promise.all([
        audioTrack.getSampleRate(),
        audioTrack.getNumberOfChannels(),
        audioTrack.getCodec(),
      ]);
    }

    let fallbackAudio: AudioBuffer | null = null;
    if (audioTrack && !canDecodeAudio && file.size <= MAX_FALLBACK_DECODE_BYTES) {
      fallbackAudio = await this.tryFallbackAudio(file);
    }

    const hasVideo = !!videoTrack;
    const hasAudio = !!audioTrack && (canDecodeAudio || !!fallbackAudio);
    if (hasVideo && !canDecodeVideo && !hasAudio) {
      input.dispose();
      throw new MediaError(
        `This browser can't decode the ${videoCodec?.toUpperCase() ?? 'video'} codec in "${name}". Try Chrome or Edge, or convert the file to H.264.`,
      );
    }

    const kind: AssetKind = hasVideo && canDecodeVideo ? 'video' : 'audio';
    const meta: AssetMeta = {
      id,
      name,
      kind,
      mimeType: (await input.getMimeType().catch(() => file.type)) || file.type,
      size: file.size,
      duration,
      hasVideo: kind === 'video',
      hasAudio,
      width,
      height,
      fps: kind === 'video' ? fps : 0,
      videoCodec,
      audioCodec,
      sampleRate,
      channels,
      canDecodeVideo,
      canDecodeAudio: canDecodeAudio || !!fallbackAudio,
      startOffset,
      addedAt: Date.now(),
    };

    const ra: RuntimeAsset = {
      meta,
      file,
      input,
      videoTrack: kind === 'video' ? videoTrack : null,
      audioTrack: canDecodeAudio ? audioTrack : null,
      videoSink: kind === 'video' && videoTrack ? new VideoSampleSink(videoTrack) : null,
      audioSink: canDecodeAudio && audioTrack ? new AudioBufferSink(audioTrack) : null,
      image: null,
      fallbackAudio,
      thumbUrl: null,
      videoStart: kind === 'video' && videoTrack ? await videoTrack.getFirstTimestamp().catch(() => startOffset) : startOffset,
      status: 'ready',
    };
    if (kind === 'video' && videoTrack) {
      ra.thumbUrl = await makeVideoThumb(videoTrack, startOffset, duration).catch(() => null);
    }
    return ra;
  }

  private fallbackOnlyAsset(file: Blob, name: string, id: ID, buffer: AudioBuffer): RuntimeAsset {
    const meta: AssetMeta = {
      id,
      name,
      kind: 'audio',
      mimeType: file.type || 'audio/*',
      size: file.size,
      duration: buffer.duration,
      hasVideo: false,
      hasAudio: true,
      width: 0,
      height: 0,
      fps: 0,
      videoCodec: null,
      audioCodec: null,
      sampleRate: buffer.sampleRate,
      channels: buffer.numberOfChannels,
      canDecodeVideo: false,
      canDecodeAudio: true,
      startOffset: 0,
      addedAt: Date.now(),
    };
    return {
      meta,
      file,
      input: null,
      videoTrack: null,
      audioTrack: null,
      videoSink: null,
      audioSink: null,
      image: null,
      fallbackAudio: buffer,
      thumbUrl: null,
      videoStart: 0,
      status: 'ready',
    };
  }

  private async tryFallbackAudio(file: Blob): Promise<AudioBuffer | null> {
    if (file.size > MAX_FALLBACK_DECODE_BYTES) return null;
    try {
      this.sharedAudioCtx ??= new AudioContext();
      const data = await file.arrayBuffer();
      return await this.sharedAudioCtx.decodeAudioData(data);
    } catch {
      return null;
    }
  }

  /**
   * Iterates decoded audio of an asset starting at asset time `start` (seconds).
   * Timestamps are asset-relative (start offset removed).
   */
  async *audioChunks(id: ID, start: number): AsyncGenerator<AudioChunk, void, unknown> {
    const a = this.assets.get(id);
    if (!a) return;
    start = Math.max(0, start);
    if (a.audioSink) {
      const off = a.meta.startOffset;
      for await (const wb of a.audioSink.buffers(start + off)) {
        yield { buffer: wb.buffer, timestamp: wb.timestamp - off, duration: wb.duration };
      }
      return;
    }
    const fb = a.fallbackAudio;
    if (!fb) return;
    const chunk = Math.round(fb.sampleRate * 0.5);
    let frame = Math.floor(start * fb.sampleRate);
    while (frame < fb.length) {
      const len = Math.min(chunk, fb.length - frame);
      const buf = new AudioBuffer({ length: len, sampleRate: fb.sampleRate, numberOfChannels: fb.numberOfChannels });
      for (let ch = 0; ch < fb.numberOfChannels; ch++) {
        buf.copyToChannel(fb.getChannelData(ch).subarray(frame, frame + len), ch);
      }
      yield { buffer: buf, timestamp: frame / fb.sampleRate, duration: len / fb.sampleRate };
      frame += len;
    }
  }
}

async function svgToBitmap(file: Blob): Promise<ImageBitmap> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.decoding = 'async';
    img.src = url;
    await img.decode();
    const w = img.naturalWidth || 1024;
    const h = img.naturalHeight || 1024;
    const scale = Math.min(4, 2048 / Math.max(w, h));
    return await createImageBitmap(img, { resizeWidth: Math.round(w * scale), resizeHeight: Math.round(h * scale) });
  } finally {
    URL.revokeObjectURL(url);
  }
}

async function makeVideoThumb(track: InputVideoTrack, offset: number, duration: number): Promise<string | null> {
  const sink = new CanvasSink(track, { width: 320, fit: 'contain' });
  const t = offset + Math.min(duration * 0.15, 3);
  const wc = await sink.getCanvas(t);
  if (!wc) return null;
  const canvas = wc.canvas;
  if ('convertToBlob' in canvas) {
    const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.75 });
    return URL.createObjectURL(blob);
  }
  const blob = await new Promise<Blob | null>((res) => (canvas as HTMLCanvasElement).toBlob(res, 'image/jpeg', 0.75));
  return blob ? URL.createObjectURL(blob) : null;
}

/** Media timestamp for a video frame at asset-relative `sourceTime`, clamped to the first frame. */
export function videoTs(a: RuntimeAsset, sourceTime: number): number {
  return Math.max(a.videoStart, sourceTime + a.meta.startOffset);
}

export const media = new MediaManager();
