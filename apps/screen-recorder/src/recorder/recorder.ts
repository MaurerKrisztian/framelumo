/**
 * One recording: takes the chosen tracks, encodes them with WebCodecs (hardware when available)
 * and writes an MP4 or WebM file straight to on-device storage while recording, so even hours of
 * video never sit in memory. Supports pause and resume.
 */
import {
  BufferTarget,
  MediaStreamAudioTrackSource,
  MediaStreamVideoTrackSource,
  Mp4OutputFormat,
  Output,
  Quality,
  StreamTarget,
  WebMOutputFormat,
  type AudioCodec,
  type Target,
  type VideoCodec,
} from 'mediabunny';
import { pickAudioCodec, pickVideoCodec } from '@framelumo/media';
import { recordingFile } from './library';

export interface RecordingTracks {
  video: MediaStreamTrack;
  audio: MediaStreamTrack | null;
  /** Output frame size (even numbers). */
  width: number;
  height: number;
  fps: number;
  bitrate: number;
  /** "screen" tunes the encoder for sharp text, "camera" for motion. */
  content: 'screen' | 'camera';
  format: 'mp4' | 'webm';
}

export interface RecordingResult {
  file: File;
  id: string;
  duration: number;
  videoCodec: VideoCodec;
  audioCodec: AudioCodec | null;
}

export class RecordingError extends Error {}

export class Recorder {
  readonly id: string;
  readonly videoCodec: VideoCodec;
  readonly audioCodec: AudioCodec | null;
  private output: Output;
  private videoSource: MediaStreamVideoTrackSource;
  private audioSource: MediaStreamAudioTrackSource | null;
  private finish: () => Promise<File>;
  private discard: () => Promise<void>;
  private written = 0;
  private startedAt = 0;
  private pausedAt: number | null = null;
  private pausedTotal = 0;
  private failed: ((e: Error) => void) | null = null;

  private constructor(init: {
    id: string;
    output: Output;
    videoSource: MediaStreamVideoTrackSource;
    audioSource: MediaStreamAudioTrackSource | null;
    videoCodec: VideoCodec;
    audioCodec: AudioCodec | null;
    finish: () => Promise<File>;
    discard: () => Promise<void>;
  }) {
    this.id = init.id;
    this.output = init.output;
    this.videoSource = init.videoSource;
    this.audioSource = init.audioSource;
    this.videoCodec = init.videoCodec;
    this.audioCodec = init.audioCodec;
    this.finish = init.finish;
    this.discard = init.discard;
    init.output.target.on('write', ({ end }) => {
      if (end > this.written) this.written = end;
    });
  }

  /** Picks codecs, prepares the file and starts encoding. */
  static async start(t: RecordingTracks, onError: (e: Error) => void): Promise<Recorder> {
    const mp4 = t.format === 'mp4';
    const videoCodec = await pickVideoCodec(mp4 ? ['avc', 'hevc', 'vp9', 'av1'] : ['vp9', 'vp8', 'av1'], t.width, t.height, t.bitrate);
    if (!videoCodec) throw new RecordingError(`Your browser can't encode ${t.width}×${t.height} video${mp4 ? ' as MP4' : ''}. Try a lower quality or the other format.`);
    let audioCodec: AudioCodec | null = null;
    if (t.audio) {
      audioCodec = await pickAudioCodec(mp4 ? ['aac', 'opus'] : ['opus', 'vorbis'], { numberOfChannels: 2, sampleRate: 48000, bitrate: 160_000 });
      if (!audioCodec) throw new RecordingError("Your browser can't encode the sound. Turn off the microphone and system audio, or try another browser.");
    }

    const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    const ext = mp4 ? 'mp4' : 'webm';
    const mime = mp4 ? 'video/mp4' : 'video/webm';
    let target: Target;
    let finish: () => Promise<File>;
    let discard: () => Promise<void>;
    const disk = await recordingFile(id, ext);
    if (disk) {
      target = new StreamTarget(disk.writable, { chunked: true, chunkSize: 2 * 1024 * 1024 });
      finish = async () => new File([await disk.handle.getFile()], `${id}.${ext}`, { type: mime });
      discard = async () => {
        await disk.writable.abort().catch(() => {});
        await disk.remove();
      };
    } else {
      // No on-device storage (older Safari): keep the recording in memory.
      const buffer = new BufferTarget();
      target = buffer;
      finish = async () => new File([buffer.buffer!], `${id}.${ext}`, { type: mime });
      discard = async () => {};
    }

    // MP4 written progressively: the index goes at the end, which every player handles for local files.
    const output = new Output({ format: mp4 ? new Mp4OutputFormat({ fastStart: disk ? false : 'in-memory' }) : new WebMOutputFormat(), target });
    const sameSize = (() => {
      const s = t.video.getSettings();
      return s.width === t.width && s.height === t.height;
    })();
    const videoSource = new MediaStreamVideoTrackSource(
      t.video as MediaStreamVideoTrack,
      {
        codec: videoCodec,
        quality: new Quality({ bitrate: t.bitrate }),
        keyFrameInterval: 2,
        contentHint: t.content === 'screen' ? 'detail' : 'motion',
        // Windows can be resized and shared tabs switched mid-recording: keep the frame size fixed.
        sizeChangeBehavior: 'contain',
        transform: sameSize ? undefined : { width: t.width, height: t.height },
      },
      { frameRate: t.fps },
    );
    output.addVideoTrack(videoSource, { frameRate: t.fps });
    let audioSource: MediaStreamAudioTrackSource | null = null;
    if (t.audio && audioCodec) {
      audioSource = new MediaStreamAudioTrackSource(t.audio as MediaStreamAudioTrack, { codec: audioCodec, quality: new Quality({ bitrate: 160_000 }) });
      output.addAudioTrack(audioSource);
    }

    const rec = new Recorder({ id, output, videoSource, audioSource, videoCodec, audioCodec, finish, discard });
    rec.failed = onError;
    const fail = (e: unknown) => rec.failed?.(e instanceof Error ? e : new Error(String(e)));
    videoSource.errorPromise.catch(fail);
    audioSource?.errorPromise.catch(fail);
    try {
      await output.start();
    } catch (e) {
      await discard();
      throw e;
    }
    rec.startedAt = performance.now();
    return rec;
  }

  /** Seconds recorded so far (pauses excluded). */
  get elapsed(): number {
    if (!this.startedAt) return 0;
    const now = this.pausedAt ?? performance.now();
    return Math.max(0, (now - this.startedAt - this.pausedTotal) / 1000);
  }

  get bytes(): number {
    return this.written;
  }

  get paused(): boolean {
    return this.pausedAt !== null;
  }

  pause() {
    if (this.pausedAt !== null) return;
    this.pausedAt = performance.now();
    this.videoSource.pause();
    this.audioSource?.pause();
  }

  resume() {
    if (this.pausedAt === null) return;
    this.pausedTotal += performance.now() - this.pausedAt;
    this.pausedAt = null;
    this.videoSource.resume();
    this.audioSource?.resume();
  }

  /** Finishes the file. */
  async stop(): Promise<RecordingResult> {
    this.failed = null;
    const duration = this.elapsed;
    await this.output.finalize();
    const file = await this.finish();
    return { file, id: this.id, duration, videoCodec: this.videoCodec, audioCodec: this.audioCodec };
  }

  /** Throws the recording away. */
  async cancel(): Promise<void> {
    this.failed = null;
    await this.output.cancel().catch(() => {});
    await this.discard();
  }
}
