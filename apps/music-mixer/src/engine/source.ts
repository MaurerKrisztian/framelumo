/**
 * Reads the sound of the person's files for the renderer and the analyser, in a worker: decodes on
 * demand in chunks, keeps the chunks used lately in one cache shared by every file (so memory stays
 * the same however long the mix), and carries on with a running decode while playback moves on in
 * order, so a two-hour mix is decoded once, front to back, while it plays or exports.
 */
import { AudioSampleSink, BlobSource, Input, type AudioSample, type InputAudioTrack } from 'mediabunny';
import { INPUT_FORMATS } from '@framelumo/media';
import type { Planes } from './dsp';
import type { Source, SourceRange } from './render';

/** Frames per cached chunk. */
export const CHUNK = 1 << 16;
/** Memory for decoded sound, shared by every file (bytes). */
const BUDGET = 192 * 1024 * 1024;
/** When playback lands this many chunks or fewer ahead of a running decode, it decodes on to there. */
const CARRY_ON = 4;

export interface AudioFileInfo {
  sampleRate: number;
  /** 1 or 2 (files with more channels are mixed down to stereo). */
  channels: number;
  /** Seconds. */
  duration: number;
  frames: number;
  codec: string | null;
}

/** A file opened for reading its sound. */
export interface OpenedAudio extends AudioFileInfo {
  input: Input;
  track: InputAudioTrack;
  /** Timestamp of frame 0. */
  first: number;
}

/** Opens a file's sound track. Throws a message a person can act on when the browser can't read it. */
export async function openAudio(file: Blob): Promise<OpenedAudio> {
  const input = new Input({ source: new BlobSource(file), formats: INPUT_FORMATS });
  try {
    const track = await input.getPrimaryAudioTrack().catch(() => null);
    if (!track) throw new Error('This file has no sound the browser can read.');
    const codec = await track.getCodec().catch(() => null);
    if (!(await track.canDecode().catch(() => false))) {
      throw new Error(`Your browser can’t decode ${codec ? codec.toUpperCase() : 'this'} audio. Try Chrome or Edge, or convert the file to MP3.`);
    }
    const first = Math.max(0, await track.getFirstTimestamp().catch(() => 0));
    const end = await track.computeDuration().catch(() => 0);
    // The sample rate and channels of the decoded sound (HE-AAC decodes at twice the rate its file states).
    let sampleRate = await track.getSampleRate();
    let channels = await track.getNumberOfChannels();
    const sink = new AudioSampleSink(track);
    for await (const s of sink.samples(first)) {
      sampleRate = s.sampleRate;
      channels = s.numberOfChannels;
      s.close();
      break;
    }
    const duration = Math.max(0, end - first);
    return { input, track, first, sampleRate, channels: Math.min(2, Math.max(1, channels)), duration, frames: Math.round(duration * sampleRate), codec };
  } catch (e) {
    input.dispose();
    throw e;
  }
}

/** A decoded sample's sound as one or two planes (more channels mixed down to stereo). */
export function samplePlanes(s: AudioSample, channels: number): Planes {
  const n = s.numberOfFrames;
  const have = s.numberOfChannels;
  const plane = (c: number) => {
    const d = new Float32Array(n);
    s.copyTo(d, { planeIndex: c, format: 'f32-planar' });
    return d;
  };
  if (have <= 2) return Array.from({ length: channels }, (_, c) => plane(Math.min(c, have - 1)));
  // 5.1 and the like (L R C LFE Ls Rs): the centre and surrounds at -3 dB, the LFE left out.
  const all = Array.from({ length: have }, (_, c) => plane(c));
  const L = new Float32Array(n);
  const R = new Float32Array(n);
  const k = Math.SQRT1_2;
  for (let i = 0; i < n; i++) {
    const c = have > 2 ? all[2][i] * k : 0;
    L[i] = (all[0][i] + c + (have > 4 ? all[4][i] * k : 0)) * 0.5;
    R[i] = (all[1][i] + c + (have > 5 ? all[5][i] * k : have > 4 ? all[4][i] * k : 0)) * 0.5;
  }
  if (channels === 2) return [L, R];
  for (let i = 0; i < n; i++) L[i] = (L[i] + R[i]) / 2;
  return [L];
}

/**
 * Puts decoded samples (which can start late, leave gaps or overlap) at their place on the file's
 * frame grid and hands over the sound in order, gaps filled with silence.
 */
export class Placer {
  /** Next frame to hand over. */
  next: number;

  constructor(
    private readonly sampleRate: number,
    private readonly first: number,
    from = 0,
  ) {
    this.next = from;
  }

  /** Sound of frames [at, at + planes[0].length), in order, for one decoded sample. */
  *place(s: AudioSample, channels: number): Generator<{ at: number; planes: Planes }> {
    const n = s.numberOfFrames;
    const at = Math.round((s.timestamp - this.first) * this.sampleRate);
    if (at + n <= this.next) return;
    if (at > this.next) {
      const gap = at - this.next;
      // A gap of more than a minute is a broken file, not silence; skip to the sound.
      if (gap < this.sampleRate * 60) yield { at: this.next, planes: Array.from({ length: channels }, () => new Float32Array(gap)) };
      this.next = at;
    }
    const skip = this.next - at;
    const planes = samplePlanes(s, channels);
    yield { at: this.next, planes: skip ? planes.map((p) => p.subarray(skip)) : planes };
    this.next = at + n;
  }
}

// ---------------------------------------------------------------------------
// The cache
// ---------------------------------------------------------------------------

interface Chunk {
  planes: Planes;
  bytes: number;
  /** The `ensure` call that used it last (chunks in use right now are never evicted). */
  use: number;
}

/** Chunks in least-recently-used order (a Map keeps insertion order; using one moves it to the end). */
const cache = new Map<string, Chunk>();
let cached = 0;
let useCounter = 0;

function evict() {
  if (cached <= BUDGET) return;
  for (const [key, c] of cache) {
    if (cached <= BUDGET * 0.9) break;
    if (c.use === useCounter) continue;
    cache.delete(key);
    cached -= c.bytes;
  }
}

/** Bytes of decoded sound held right now (for the tests and the status line). */
export const cacheBytes = () => cached;

// ---------------------------------------------------------------------------
// FileSource
// ---------------------------------------------------------------------------

interface Session {
  iter: AsyncGenerator<AudioSample, void, unknown>;
  placer: Placer;
  /** Chunk being filled and how much of it is filled. */
  chunk: number;
  planes: Planes;
  filled: number;
}

let sourceCounter = 0;

/** A file the renderer reads from: `ensure` decodes what it will need, `read` hands it over at once. */
export class FileSource implements Source {
  readonly sampleRate: number;
  readonly channels: number;
  readonly frames: number;
  readonly duration: number;
  private readonly key = `s${++sourceCounter}`;
  private readonly sink: AudioSampleSink;
  private session: Session | null = null;
  private lock: Promise<unknown> = Promise.resolve();
  private failures = 0;
  private closed = false;
  /** Called once when the file stops decoding part way (a damaged file). */
  onError: ((e: unknown) => void) | null = null;

  constructor(private readonly audio: OpenedAudio) {
    this.sampleRate = audio.sampleRate;
    this.channels = audio.channels;
    this.frames = audio.frames;
    this.duration = audio.duration;
    this.sink = new AudioSampleSink(audio.track);
  }

  static async open(file: Blob): Promise<FileSource> {
    return new FileSource(await openAudio(file));
  }

  get info(): AudioFileInfo {
    return { sampleRate: this.sampleRate, channels: this.channels, duration: this.duration, frames: this.frames, codec: this.audio.codec };
  }

  private chunkKey(c: number) {
    return `${this.key}:${c}`;
  }

  private chunkCount() {
    return Math.ceil(this.frames / CHUNK);
  }

  /** Decodes frames [start, end) unless they are cached already. */
  ensure(start: number, end: number): Promise<void> {
    const first = Math.max(0, Math.floor(start / CHUNK));
    const last = Math.min(this.chunkCount() - 1, Math.floor((end - 1) / CHUNK));
    if (last < first) return Promise.resolve();
    const use = useCounter;
    let missing = false;
    for (let c = first; c <= last; c++) {
      const hit = cache.get(this.chunkKey(c));
      if (hit) hit.use = use;
      else missing = true;
    }
    if (!missing) return Promise.resolve();
    const run = this.lock.then(async () => {
      for (let c = first; c <= last; c++) {
        if (this.closed) return;
        const key = this.chunkKey(c);
        const hit = cache.get(key);
        if (hit) {
          hit.use = useCounter;
          continue;
        }
        await this.decode(c);
      }
    });
    this.lock = run.catch(() => {});
    return run;
  }

  /** Decodes up to and including chunk c, carrying on with the running decode when it is close behind. */
  private async decode(c: number): Promise<void> {
    let s = this.session;
    if (!s || s.chunk > c || c - s.chunk > CARRY_ON) {
      await this.endSession();
      const from = c * CHUNK;
      const iter = this.sink.samples(this.audio.first + from / this.sampleRate);
      s = this.session = { iter, placer: new Placer(this.sampleRate, this.audio.first, from), chunk: c, planes: this.newChunk(), filled: 0 };
    }
    while (s.chunk <= c) {
      let r: IteratorResult<AudioSample, void>;
      try {
        r = await s.iter.next();
      } catch (e) {
        // A damaged stretch: leave this chunk quiet and start afresh at the next one.
        this.failures++;
        if (this.failures === 1) this.onError?.(e);
        this.finishChunk(s, true);
        await this.endSession();
        if (s.chunk > c) return;
        if (this.failures > 20) {
          for (let k = s.chunk; k <= c; k++) this.store(k, this.newChunk());
          return;
        }
        return this.decode(c);
      }
      if (r.done) {
        // The end of the file: the rest is silence.
        while (s.chunk <= c) this.finishChunk(s, true);
        await this.endSession();
        return;
      }
      const sample = r.value;
      try {
        for (const { at, planes } of s.placer.place(sample, this.channels)) this.put(s, at, planes);
      } finally {
        sample.close();
      }
    }
  }

  private newChunk(): Planes {
    return Array.from({ length: this.channels }, () => new Float32Array(CHUNK));
  }

  /** Copies decoded sound into the session's chunks, storing each one as it fills up. */
  private put(s: Session, at: number, planes: Planes) {
    const n = planes[0].length;
    let i = 0;
    // A jump ahead (a broken stretch of the file) leaves silence up to the sound.
    while (s.chunk * CHUNK + s.filled < at) {
      s.filled += Math.min(at - (s.chunk * CHUNK + s.filled), CHUNK - s.filled);
      if (s.filled === CHUNK) this.finishChunk(s, false);
    }
    // Sound from before the chunk being filled (an overlap) is dropped.
    const base = s.chunk * CHUNK + s.filled;
    if (at < base) i = base - at;
    while (i < n) {
      const m = Math.min(n - i, CHUNK - s.filled);
      for (let ch = 0; ch < this.channels; ch++) s.planes[ch].set(planes[ch].subarray(i, i + m), s.filled);
      s.filled += m;
      i += m;
      if (s.filled === CHUNK) this.finishChunk(s, false);
    }
  }

  /** Stores the chunk being filled (the rest silent when `pad`) and moves on to the next. */
  private finishChunk(s: Session, pad: boolean) {
    if (pad || s.filled === CHUNK) this.store(s.chunk, s.planes);
    s.chunk++;
    s.planes = this.newChunk();
    s.filled = 0;
  }

  private store(c: number, planes: Planes) {
    const key = this.chunkKey(c);
    const old = cache.get(key);
    if (old) {
      cache.delete(key);
      cached -= old.bytes;
    }
    const bytes = planes.length * CHUNK * 4;
    cache.set(key, { planes, bytes, use: useCounter });
    cached += bytes;
    evict();
  }

  private async endSession() {
    const s = this.session;
    this.session = null;
    if (s) await s.iter.return(undefined).catch(() => {});
  }

  /** Frames [start, start + n); silence outside the file and where nothing is decoded. Always fresh arrays. */
  read(start: number, n: number): Planes {
    const out = Array.from({ length: this.channels }, () => new Float32Array(n));
    let f = Math.max(0, start);
    const end = Math.min(this.frames, start + n);
    while (f < end) {
      const c = Math.floor(f / CHUNK);
      const off = f - c * CHUNK;
      const m = Math.min(end - f, CHUNK - off);
      const hit = cache.get(this.chunkKey(c));
      if (hit) {
        // Recently used: to the back of the queue.
        cache.delete(this.chunkKey(c));
        cache.set(this.chunkKey(c), hit);
        for (let ch = 0; ch < this.channels; ch++) out[ch].set(hit.planes[ch].subarray(off, off + m), f - start);
      }
      f += m;
    }
    return out;
  }

  /** True when frames [start, end) are all decoded. */
  has(start: number, end: number): boolean {
    const first = Math.max(0, Math.floor(start / CHUNK));
    const last = Math.min(this.chunkCount() - 1, Math.floor((end - 1) / CHUNK));
    for (let c = first; c <= last; c++) if (!cache.has(this.chunkKey(c))) return false;
    return true;
  }

  async close() {
    this.closed = true;
    await this.lock;
    await this.endSession();
    for (let c = 0; c < this.chunkCount(); c++) {
      const key = this.chunkKey(c);
      const hit = cache.get(key);
      if (hit) {
        cache.delete(key);
        cached -= hit.bytes;
      }
    }
    this.audio.input.dispose();
  }
}

/**
 * Decodes what the renderer will need next. Each call is one "use": the chunks it touches stay in
 * memory at least until the next call.
 */
export async function ensureRanges(ranges: SourceRange[], source: (id: string) => FileSource | null): Promise<void> {
  useCounter++;
  await Promise.all(
    ranges.map((r) => {
      const s = source(r.id);
      return s ? s.ensure(r.start, r.end) : undefined;
    }),
  );
}

/** True when every range is decoded already (rendering can go ahead without waiting). */
export function rangesReady(ranges: SourceRange[], source: (id: string) => FileSource | null): boolean {
  return ranges.every((r) => {
    const s = source(r.id);
    return !s || s.has(r.start, r.end);
  });
}
