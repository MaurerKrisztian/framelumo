/**
 * MP3 on several cores. The engine renders the mix once, in order, as always; here it is cut into
 * stretches of about half a minute that several MP3 encoders work on at the same time, round and
 * round. Each encoder starts a little before its stretch (so it has settled where the stream may
 * switch to it) and runs on a little after it, and the frames are joined into one stream where the
 * stretches meet (see mp3join.ts). Every frame is one of the encoders' own, so the quality is the
 * encoder's; the encoders share the work, so it goes several times faster.
 */
import { AudioSample, AudioSampleSource, EncodedPacket, Mp3OutputFormat, NullTarget, Output, Quality, type EncodedAudioPacketSource } from 'mediabunny';
import { Mp3Joiner, canSwitch, readMp3Frame, type FrameStream, type Mp3Frame } from './mp3join';

/** Samples per MP3 frame (MPEG-1 Layer III). */
const F = 1152;
/** Length of a stretch. */
const STRETCH_SECONDS = 30;
/** Frames an encoder runs before the first frame the stream may switch to it at. */
const SETTLE = 24;
/** Frames on each side of a stretch's start where the stream may switch encoders. */
const WINDOW = 24;
/** At the end of the window, a switch that has to move the incoming frames is taken too. */
const LAST_RESORT = 8;
/** Frames an encoder runs on after the last frame that may be taken from it. */
const TAIL = 4;
const PRE = SETTLE + WINDOW;
const POST = WINDOW + TAIL;

/** The frames could not be joined (it does not happen in practice); the caller encodes on one core. */
export class JoinFailed extends Error {}

const stretchFrames = (sampleRate: number) => Math.round((STRETCH_SECONDS * sampleRate) / F);

/** How many encoders to run for `frames` samples: 1 when it is too short to share, or on few cores. */
export function laneCount(frames: number, sampleRate: number, cores = navigator.hardwareConcurrency || 4): number {
  const stretches = Math.floor(Math.ceil(frames / F) / stretchFrames(sampleRate));
  // The engine, the decoders and the page need cores too.
  return stretches < 2 ? 1 : Math.max(1, Math.min(stretches, 5, cores - 2));
}

export interface Stretch {
  /** Frame (of 1152 samples) of the whole stream where it starts. */
  start: number;
  /** The samples its encoder gets: [from, to). */
  from: number;
  to: number;
  lane: number;
  /** Where they go on that lane's timeline (in samples; a whole number of frames). */
  at: number;
}

/**
 * How `frames` samples are shared out: stretches of about half a minute (the last one takes the
 * rest), round and round the lanes, each with a little before and after it.
 */
export function stretchPlan(frames: number, sampleRate: number, lanes: number): Stretch[] {
  const len = stretchFrames(sampleRate);
  const count = Math.max(1, Math.floor(Math.ceil(frames / F) / len));
  const laneLength = new Array<number>(lanes).fill(0);
  const out: Stretch[] = [];
  for (let s = 0; s < count; s++) {
    const lane = s % lanes;
    const from = s === 0 ? 0 : (s * len - PRE) * F;
    const to = s === count - 1 ? frames : ((s + 1) * len + POST) * F;
    out.push({ start: s * len, from, to, lane, at: laneLength[lane] });
    laneLength[lane] += to - from;
  }
  return out;
}

export interface LaneJob {
  sampleRate: number;
  /** Samples to encode (stereo). */
  frames: number;
  bitrate: number;
  lanes: number;
  /** Renders the mix in order, awaiting `onBlock` for each block. */
  render: (onBlock: (planes: Float32Array[]) => Promise<void>, signal: AbortSignal) => Promise<void>;
  /** Where the joined frames go. */
  out: EncodedAudioPacketSource;
  /** Samples encoded so far, of `frames`. */
  onProgress?: (encoded: number) => void;
  signal?: AbortSignal;
}

interface Item {
  data: Int16Array;
  frames: number;
  /** Position on the lane's own timeline, in samples. */
  at: number;
}

class Lane {
  readonly output = new Output({ format: new Mp3OutputFormat(), target: new NullTarget() });
  readonly source: AudioSampleSource;
  readonly packets: EncodedPacket[] = [];
  private readonly parsed: (Mp3Frame | null | undefined)[] = [];
  /** Packets before packets[0] that were let go. */
  base = 0;
  meta: EncodedAudioChunkMetadata | null = null;
  queue: Item[] = [];
  /** Samples queued or being encoded. */
  queued = 0;
  /** Samples encoded. */
  done = 0;
  /** Samples of the pieces given to it so far (where the next one starts on its timeline). */
  length = 0;
  closed = false;
  ended = false;

  constructor(bitrate: number, onPacket: () => void) {
    this.source = new AudioSampleSource({
      codec: 'mp3',
      quality: new Quality({ bitrate }),
      onEncodedPacket: (packet, meta) => {
        this.packets.push(packet);
        if (!this.meta && meta?.decoderConfig) this.meta = meta;
        onPacket();
      },
    });
    this.output.addAudioTrack(this.source);
  }

  /** Frame `index` of everything this lane encoded (parsed once). */
  frame(index: number): Mp3Frame | null {
    const i = index - this.base;
    if (i < 0 || i >= this.packets.length) return null;
    let f = this.parsed[i];
    if (f === undefined) f = this.parsed[i] = readMp3Frame(this.packets[i].data);
    return f;
  }

  packet(index: number): EncodedPacket | null {
    return this.packets[index - this.base] ?? null;
  }

  /** Lets go of the packets before `index`. */
  release(index: number) {
    const n = Math.min(this.packets.length, index - this.base);
    if (n <= 0) return;
    this.packets.splice(0, n);
    this.parsed.splice(0, n);
    this.base += n;
  }
}

/** One stretch's frames, numbered like the whole stream's (frame k plays at k × 1152 samples). */
class Piece implements FrameStream {
  constructor(
    readonly lane: Lane,
    /** The lane's frame and the stream's frame at the piece's start. */
    readonly laneFrame: number,
    readonly streamFrame: number,
  ) {}

  index(k: number): number {
    return this.laneFrame + (k - this.streamFrame);
  }

  frame(k: number): Mp3Frame | null {
    return this.lane.frame(this.index(k));
  }
}

/** Float to 16-bit exactly as Mediabunny does it for the MP3 encoder (so the encoders get the same input). */
function toS16(planes: Float32Array[], from: number, to: number): Int16Array {
  const n = to - from;
  const out = new Int16Array(n * 2);
  for (let c = 0; c < 2; c++) {
    const p = planes[Math.min(c, planes.length - 1)];
    for (let i = 0; i < n; i++) {
      const v = Math.round(p[from + i] * 32768);
      out[c * n + i] = v < -32768 ? -32768 : v > 32767 ? 32767 : v;
    }
  }
  return out;
}

export async function encodeMp3OnLanes(job: LaneJob): Promise<void> {
  const { sampleRate: rate, frames, lanes: count } = job;
  const stretch = stretchFrames(rate);
  const plan = stretchPlan(frames, rate, count);
  const stretches = plan.length;
  const startOf = (s: number) => plan[s].start;
  const pieceStart = (s: number) => plan[s].from;
  const pieceEnd = (s: number) => plan[s].to;

  let failure: unknown = null;
  const ctrl = new AbortController();
  const onAbort = () => fail(job.signal?.reason ?? new DOMException('Canceled', 'AbortError'));
  job.signal?.addEventListener('abort', onAbort, { once: true });

  // Anything new (a packet, room in a queue, a lane done, a failure) wakes whoever waits.
  let tick!: Promise<void>;
  let wakeAll!: () => void;
  const renew = () => {
    tick = new Promise<void>((resolve) => (wakeAll = resolve));
  };
  renew();
  const notify = () => {
    const w = wakeAll;
    renew();
    w();
  };
  const fail = (e: unknown) => {
    failure ??= e;
    ctrl.abort();
    notify();
  };
  const until = async (ready: () => boolean) => {
    while (!ready()) {
      if (failure) throw failure;
      await tick;
    }
    if (failure) throw failure;
  };

  const lanes = Array.from({ length: count }, () => new Lane(job.bitrate, notify));
  const pieces = plan.map((p) => {
    lanes[p.lane].length += p.to - p.from;
    return new Piece(lanes[p.lane], p.at / F, p.from / F);
  });
  // A lane holds about one piece ahead; then the renderer waits for it.
  const room = (stretch + PRE + POST) * F;

  const runLane = async (lane: Lane) => {
    await lane.output.start();
    for (;;) {
      await until(() => lane.queue.length > 0 || lane.closed);
      const item = lane.queue.shift();
      if (!item) break;
      const sample = new AudioSample({ data: item.data, format: 's16-planar', numberOfChannels: 2, sampleRate: rate, timestamp: item.at / rate });
      try {
        await lane.source.add(sample);
      } finally {
        sample.close();
      }
      lane.queued -= item.frames;
      lane.done += item.frames;
      job.onProgress?.(lanes.reduce((a, l) => a + l.done, 0) * (frames / lanes.reduce((a, l) => a + l.length, 0)));
      notify();
    }
    lane.source.close();
    await lane.output.finalize();
    lane.ended = true;
    notify();
  };

  let rendered = 0;
  const onBlock = async (planes: Float32Array[]) => {
    const n = planes[0].length;
    const a = rendered;
    rendered += n;
    const touched = new Set<Lane>();
    for (let s = Math.max(0, Math.floor(a / F / stretch) - 1); s < stretches && pieceStart(s) < a + n; s++) {
      const from = Math.max(a, pieceStart(s));
      const to = Math.min(a + n, pieceEnd(s));
      if (to <= from) continue;
      const piece = pieces[s];
      piece.lane.queue.push({ data: toS16(planes, from - a, to - a), frames: to - from, at: piece.laneFrame * F + (from - pieceStart(s)) });
      piece.lane.queued += to - from;
      touched.add(piece.lane);
    }
    notify();
    for (const lane of touched) await until(() => lane.queued <= room);
  };

  // The joined stream: frame k of the whole stream comes from the piece the stream is on.
  const stamps: { timestamp: number; duration: number }[] = [];
  const ready: Uint8Array[] = [];
  const joiner = new Mp3Joiner((frame) => ready.push(frame));
  let meta: EncodedAudioChunkMetadata | undefined;
  const add = async (piece: Piece, k: number) => {
    if (!joiner.add(piece, k)) throw new JoinFailed(`MP3 frame ${k} does not fit.`);
    const p = piece.lane.packet(piece.index(k))!;
    stamps.push({ timestamp: p.timestamp + (piece.streamFrame - piece.laneFrame) * (F / rate), duration: p.duration });
    meta ??= piece.lane.meta ?? undefined;
    await drain();
  };
  let first = true;
  const drain = async () => {
    while (ready.length) {
      const data = ready.shift()!;
      const { timestamp, duration } = stamps.shift()!;
      await job.out.add(new EncodedPacket(data, 'key', timestamp, duration), first ? meta : undefined);
      first = false;
    }
  };
  /** Waits until frame k of a piece is there (the frames before it, where its main data may begin, came first); false at the lane's end. */
  const have = async (piece: Piece, k: number): Promise<boolean> => {
    const i = piece.index(k);
    await until(() => piece.lane.packets.length + piece.lane.base > i || piece.lane.ended);
    if (piece.lane.packets.length + piece.lane.base <= i) return false;
    if (!piece.frame(k)) throw new JoinFailed('Not an MPEG-1 Layer III frame.');
    return true;
  };
  const need = async (piece: Piece, k: number) => {
    if (!(await have(piece, k))) throw new JoinFailed(`MP3 frame ${k} is missing.`);
  };

  const join = async () => {
    let k = 0;
    for (let s = 0; s < stretches; s++) {
      const A = pieces[s];
      if (s === stretches - 1) {
        while (await have(A, k)) await add(A, k++);
        break;
      }
      const B = pieces[s + 1];
      const S = startOf(s + 1);
      while (k < S - WINDOW) {
        await need(A, k);
        await add(A, k++);
      }
      // Switch at the first frame where both sides use long windows and B's frame goes in as it
      // is; near the end of the window, also where it has to be moved.
      for (;; k++) {
        await need(A, k);
        await need(B, k);
        const how = canSwitch(A.frame(k - 1)!, B.frame(k)!) ? joiner.fit(B, k) : null;
        if (how === 'copy' || (how === 'pack' && k > S + WINDOW - LAST_RESORT)) break;
        if (k >= S + WINDOW) throw new JoinFailed(`No place to join the stretches at frame ${S}.`);
        await add(A, k);
      }
      await add(B, k++);
      // A's frames up to here are not needed again.
      A.lane.release(A.index(k));
    }
    joiner.flush();
    await drain();
  };

  const work = [
    job
      .render(onBlock, ctrl.signal)
      .then(() => {
        for (const lane of lanes) lane.closed = true;
        notify();
      })
      .catch((e) => fail(e)),
    join().catch((e) => fail(e)),
    ...lanes.map((lane) => runLane(lane).catch((e) => fail(e))),
  ];
  try {
    await Promise.all(work);
    if (failure) throw failure;
  } finally {
    job.signal?.removeEventListener('abort', onAbort);
    if (failure) await Promise.all(lanes.map((l) => l.output.cancel().catch(() => {})));
  }
}
