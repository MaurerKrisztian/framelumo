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
// Decoding
// ---------------------------------------------------------------------------

/**
 * Decodes a file's chunks: in this thread (`LocalDecoder`), or in a decoder worker of its own
 * (`RemoteDecoder`), so decoding goes on while the renderer works.
 */
export interface ChunkDecoder {
  readonly info: AudioFileInfo;
  /** Called once when the file stops decoding part way (a damaged file). */
  onError: ((e: unknown) => void) | null;
  /**
   * Decodes `chunks` (in ascending order), handing each chunk it finishes to `store`; on the way to
   * one it may finish the ones before it too.
   */
  decode(chunks: number[], store: (chunk: number, planes: Planes) => void): Promise<void>;
  close(): Promise<void>;
}

interface Session {
  iter: AsyncGenerator<AudioSample, void, unknown>;
  placer: Placer;
  /** Chunk it started at. */
  first: number;
  /** Chunk being filled and how much of it is filled. */
  chunk: number;
  planes: Planes;
  filled: number;
}

/** Decodes with Mediabunny here, carrying on with the running decode when the next chunk asked for is close ahead. */
export class LocalDecoder implements ChunkDecoder {
  readonly info: AudioFileInfo;
  private readonly sink: AudioSampleSink;
  private readonly channels: number;
  private readonly sampleRate: number;
  private session: Session | null = null;
  private busy: Promise<unknown> = Promise.resolve();
  private failures = 0;
  private closed = false;
  onError: ((e: unknown) => void) | null = null;

  constructor(private readonly audio: OpenedAudio) {
    const { sampleRate, channels, duration, frames, codec } = audio;
    this.info = { sampleRate, channels, duration, frames, codec };
    this.sampleRate = sampleRate;
    this.channels = channels;
    this.sink = new AudioSampleSink(audio.track);
  }

  static async open(file: Blob): Promise<LocalDecoder> {
    return new LocalDecoder(await openAudio(file));
  }

  private chunkCount() {
    return Math.ceil(this.info.frames / CHUNK);
  }

  decode(chunks: number[], store: (chunk: number, planes: Planes) => void): Promise<void> {
    const run = this.busy.then(async () => {
      for (const c of chunks) {
        if (this.closed) return;
        if (c < 0 || c >= this.chunkCount()) continue;
        // Handed over just now, on the way to an earlier request.
        const s = this.session;
        if (s && c >= s.first && c < s.chunk && c >= s.chunk - CARRY_ON - 1) continue;
        await this.decodeTo(c, store);
      }
    });
    this.busy = run.catch(() => {});
    return run;
  }

  /** Decodes up to and including chunk c, carrying on with the running decode when it is close behind. */
  private async decodeTo(c: number, store: (chunk: number, planes: Planes) => void): Promise<void> {
    let s = this.session;
    if (!s || s.chunk > c || c - s.chunk > CARRY_ON) {
      await this.endSession();
      const from = c * CHUNK;
      const iter = this.sink.samples(this.audio.first + from / this.sampleRate);
      s = this.session = { iter, placer: new Placer(this.sampleRate, this.audio.first, from), first: c, chunk: c, planes: this.newChunk(), filled: 0 };
    }
    while (s.chunk <= c) {
      let r: IteratorResult<AudioSample, void>;
      try {
        r = await s.iter.next();
      } catch (e) {
        // A damaged stretch: leave this chunk quiet and start afresh at the next one.
        this.failures++;
        if (this.failures === 1) this.onError?.(e);
        this.finishChunk(s, true, store);
        await this.endSession();
        if (s.chunk > c) return;
        if (this.failures > 20) {
          for (let k = s.chunk; k <= c; k++) store(k, this.newChunk());
          return;
        }
        return this.decodeTo(c, store);
      }
      if (r.done) {
        // The end of the file: the rest is silence.
        while (s.chunk <= c) this.finishChunk(s, true, store);
        await this.endSession();
        return;
      }
      const sample = r.value;
      try {
        for (const { at, planes } of s.placer.place(sample, this.channels)) this.put(s, at, planes, store);
      } finally {
        sample.close();
      }
    }
  }

  private newChunk(): Planes {
    return Array.from({ length: this.channels }, () => new Float32Array(CHUNK));
  }

  /** Copies decoded sound into the session's chunks, handing each one over as it fills up. */
  private put(s: Session, at: number, planes: Planes, store: (chunk: number, planes: Planes) => void) {
    const n = planes[0].length;
    let i = 0;
    // A jump ahead (a broken stretch of the file) leaves silence up to the sound.
    while (s.chunk * CHUNK + s.filled < at) {
      s.filled += Math.min(at - (s.chunk * CHUNK + s.filled), CHUNK - s.filled);
      if (s.filled === CHUNK) this.finishChunk(s, false, store);
    }
    // Sound from before the chunk being filled (an overlap) is dropped.
    const base = s.chunk * CHUNK + s.filled;
    if (at < base) i = base - at;
    while (i < n) {
      const m = Math.min(n - i, CHUNK - s.filled);
      for (let ch = 0; ch < this.channels; ch++) s.planes[ch].set(planes[ch].subarray(i, i + m), s.filled);
      s.filled += m;
      i += m;
      if (s.filled === CHUNK) this.finishChunk(s, false, store);
    }
  }

  /** Hands over the chunk being filled (the rest silent when `pad`) and moves on to a fresh one. */
  private finishChunk(s: Session, pad: boolean, store: (chunk: number, planes: Planes) => void) {
    if (pad || s.filled === CHUNK) store(s.chunk, s.planes);
    s.chunk++;
    s.planes = this.newChunk();
    s.filled = 0;
  }

  private async endSession() {
    const s = this.session;
    this.session = null;
    if (s) await s.iter.return(undefined).catch(() => {});
  }

  async close() {
    this.closed = true;
    await this.busy;
    await this.endSession();
    this.audio.input.dispose();
  }
}

// ---------------------------------------------------------------------------
// Decoder workers
// ---------------------------------------------------------------------------

/** What the engine asks a decoder worker. */
export type DecoderRequest = { call: number } & ({ op: 'open'; id: number; file: Blob } | { op: 'decode'; id: number; chunks: number[] } | { op: 'close'; id: number });

/** What a decoder worker answers (decoded chunks are transferred, not copied). */
export type DecoderMessage =
  | { re: number; ok: true; value?: AudioFileInfo }
  | { re: number; ok: false; error: string }
  | { chunk: number; c: number; planes: Planes }
  | { damaged: number; error: string };

interface DecoderCall {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  store?: (chunk: number, planes: Planes) => void;
}

/** One decoder worker, shared by several files. */
export class DecoderLink {
  private readonly calls = new Map<number, DecoderCall>();
  readonly files = new Map<number, RemoteDecoder>();
  private nextCall = 1;
  nextId = 1;
  /** Set when the worker could not start or stopped (the files decode here instead). */
  broken: Error | null = null;

  constructor(private readonly worker: Worker) {
    worker.onmessage = (e: MessageEvent<DecoderMessage>) => this.receive(e.data);
    worker.onerror = (e) => {
      e.preventDefault?.();
      this.broken = new Error(e.message || 'The decoder stopped.');
      for (const c of this.calls.values()) c.reject(this.broken);
      this.calls.clear();
    };
  }

  private receive(m: DecoderMessage) {
    if ('chunk' in m) {
      this.calls.get(m.chunk)?.store?.(m.c, m.planes);
      return;
    }
    if ('damaged' in m) {
      this.files.get(m.damaged)?.onError?.(new Error(m.error));
      return;
    }
    const c = this.calls.get(m.re);
    this.calls.delete(m.re);
    if (!c) return;
    if (m.ok) c.resolve(m.value);
    else c.reject(new Error(m.error));
  }

  call<T>(req: DistributiveOmit<DecoderRequest, 'call'>, store?: (chunk: number, planes: Planes) => void): Promise<T> {
    if (this.broken) return Promise.reject(this.broken);
    const call = this.nextCall++;
    return new Promise<T>((resolve, reject) => {
      this.calls.set(call, { resolve: resolve as (v: unknown) => void, reject, store });
      this.worker.postMessage({ ...req, call });
    });
  }

  terminate() {
    this.worker.terminate();
  }
}

type DistributiveOmit<T, K extends keyof T> = T extends unknown ? Omit<T, K> : never;

/** A file decoded in a decoder worker. */
export class RemoteDecoder implements ChunkDecoder {
  onError: ((e: unknown) => void) | null = null;

  private constructor(
    private readonly link: DecoderLink,
    private readonly id: number,
    readonly info: AudioFileInfo,
  ) {}

  static async open(link: DecoderLink, file: Blob): Promise<RemoteDecoder> {
    const id = link.nextId++;
    const info = await link.call<AudioFileInfo>({ op: 'open', id, file });
    const d = new RemoteDecoder(link, id, info);
    link.files.set(id, d);
    return d;
  }

  decode(chunks: number[], store: (chunk: number, planes: Planes) => void): Promise<void> {
    return this.link.call<void>({ op: 'decode', id: this.id, chunks }, store);
  }

  async close() {
    this.link.files.delete(this.id);
    await this.link.call<void>({ op: 'close', id: this.id }).catch(() => {});
  }
}

// ---------------------------------------------------------------------------
// FileSource
// ---------------------------------------------------------------------------

let sourceCounter = 0;

interface Waiter {
  /** Chunks it still waits for. */
  remaining: Set<number>;
  resolve: () => void;
  reject: (e: unknown) => void;
}

/** A file the renderer reads from: `ensure` decodes what it will need, `read` hands it over at once. */
export class FileSource implements Source {
  readonly sampleRate: number;
  readonly channels: number;
  readonly frames: number;
  readonly duration: number;
  private readonly key = `s${++sourceCounter}`;
  /** Chunks asked of the decoder and not here yet. */
  private readonly asked = new Set<number>();
  /** `ensure` calls waiting for chunks to come. */
  private waiting: Waiter[] = [];
  /** Requests on their way (closing waits for them). */
  private requests = new Set<Promise<void>>();
  private closed = false;

  constructor(private readonly decoder: ChunkDecoder) {
    this.sampleRate = decoder.info.sampleRate;
    this.channels = decoder.info.channels;
    this.frames = decoder.info.frames;
    this.duration = decoder.info.duration;
  }

  /** Opens a file decoded in this thread. */
  static async open(file: Blob): Promise<FileSource> {
    return new FileSource(await LocalDecoder.open(file));
  }

  get info(): AudioFileInfo {
    return this.decoder.info;
  }

  /** Called once when the file stops decoding part way (a damaged file). */
  set onError(fn: ((e: unknown) => void) | null) {
    this.decoder.onError = fn;
  }

  private readonly keys: string[] = [];

  private chunkKey(c: number) {
    return (this.keys[c] ??= `${this.key}:${c}`);
  }

  private chunkCount() {
    return Math.ceil(this.frames / CHUNK);
  }

  /**
   * Decodes frames [start, end) unless they are cached already. Requests go to the decoder at once,
   * one after the other, so it can keep decoding ahead while the renderer works; the promise
   * settles when these chunks are here.
   */
  ensure(start: number, end: number): Promise<void> {
    const first = Math.max(0, Math.floor(start / CHUNK));
    const last = Math.min(this.chunkCount() - 1, Math.floor((end - 1) / CHUNK));
    if (last < first || this.closed) return Promise.resolve();
    const use = useCounter;
    const remaining = new Set<number>();
    const ask: number[] = [];
    for (let c = first; c <= last; c++) {
      const hit = cache.get(this.chunkKey(c));
      if (hit) hit.use = use;
      else {
        remaining.add(c);
        if (!this.asked.has(c)) ask.push(c);
      }
    }
    if (!remaining.size) return Promise.resolve();
    if (ask.length) {
      for (const c of ask) this.asked.add(c);
      const req = this.decoder
        .decode(ask, (c, planes) => this.store(c, planes))
        .then(
          // Whatever did not come (the file closed meanwhile) is silence.
          () => this.settle(ask, null),
          (e: unknown) => this.settle(ask, e),
        );
      this.requests.add(req);
      void req.then(() => this.requests.delete(req));
    }
    return new Promise<void>((resolve, reject) => this.waiting.push({ remaining, resolve, reject }));
  }

  /** A request is over: its chunks are no longer on their way, and whoever waits for them stops waiting. */
  private settle(chunks: number[], error: unknown) {
    for (const c of chunks) this.asked.delete(c);
    this.waiting = this.waiting.filter((w) => {
      if (!chunks.some((c) => w.remaining.has(c))) return true;
      if (error) w.reject(error);
      else {
        for (const c of chunks) w.remaining.delete(c);
        if (w.remaining.size) return true;
        w.resolve();
      }
      return false;
    });
  }

  private store(c: number, planes: Planes) {
    if (this.closed) return;
    this.asked.delete(c);
    if (this.waiting.length)
      this.waiting = this.waiting.filter((w) => {
        if (!w.remaining.delete(c) || w.remaining.size) return true;
        w.resolve();
        return false;
      });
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

  /** Frames [start, start + n); silence outside the file and where nothing is decoded. Always fresh arrays. */
  read(start: number, n: number): Planes {
    const out = Array.from({ length: this.channels }, () => new Float32Array(n));
    let f = Math.max(0, start);
    const end = Math.min(this.frames, start + n);
    while (f < end) {
      const c = Math.floor(f / CHUNK);
      const off = f - c * CHUNK;
      const m = Math.min(end - f, CHUNK - off);
      const key = this.chunkKey(c);
      const hit = cache.get(key);
      if (hit) {
        // Recently used: to the back of the queue (the renderer reads the same chunk many times in a row).
        if (hit !== this.last) {
          cache.delete(key);
          cache.set(key, hit);
          this.last = hit;
        }
        for (let ch = 0; ch < this.channels; ch++) out[ch].set(hit.planes[ch].subarray(off, off + m), f - start);
      }
      f += m;
    }
    return out;
  }

  /** The chunk read last (already at the back of the queue). */
  private last: Chunk | null = null;

  /** True when frames [start, end) are all decoded. */
  has(start: number, end: number): boolean {
    const first = Math.max(0, Math.floor(start / CHUNK));
    const last = Math.min(this.chunkCount() - 1, Math.floor((end - 1) / CHUNK));
    for (let c = first; c <= last; c++) if (!cache.has(this.chunkKey(c))) return false;
    return true;
  }

  async close() {
    this.closed = true;
    await this.decoder.close();
    await Promise.all(this.requests);
    for (const w of this.waiting) w.resolve();
    this.waiting = [];
    for (let c = 0; c < this.chunkCount(); c++) {
      const key = this.chunkKey(c);
      const hit = cache.get(key);
      if (hit) {
        cache.delete(key);
        cached -= hit.bytes;
      }
    }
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
