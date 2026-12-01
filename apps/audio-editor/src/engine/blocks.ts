/**
 * Making blocks. In the browser a block's samples live in an AudioBuffer, so playback uses them
 * without a second copy; elsewhere (tests) they are plain arrays.
 */
import { blockSegments, type Block, type Segment } from './doc';
import { computePeaks } from './peaks';

/** Longest block, in frames (about 22 s at 48 kHz): long audio is split into many blocks. */
export const BLOCK_FRAMES = 1 << 20;

let nextId = 1;

function allocate(length: number, channels: number, sampleRate: number): { data: Float32Array[]; audio: AudioBuffer | null } {
  if (typeof AudioBuffer !== 'undefined') {
    try {
      const audio = new AudioBuffer({ length: Math.max(1, length), numberOfChannels: channels, sampleRate });
      return { audio, data: Array.from({ length: channels }, (_, c) => audio.getChannelData(c)) };
    } catch {
      /* sample rate out of the browser's range: plain arrays (no playback) */
    }
  }
  return { audio: null, data: Array.from({ length: channels }, () => new Float32Array(Math.max(1, length))) };
}

function seal(data: Float32Array[], audio: AudioBuffer | null, length: number, sampleRate: number): Block {
  return { id: nextId++, data, audio, length, sampleRate, peaks: computePeaks(data, length) };
}

/** Copies planar samples into new blocks of at most BLOCK_FRAMES frames. */
export function blocksFromPlanes(planes: readonly Float32Array[], sampleRate: number): Block[] {
  const n = planes[0]?.length ?? 0;
  const out: Block[] = [];
  for (let at = 0; at < n; at += BLOCK_FRAMES) {
    const len = Math.min(BLOCK_FRAMES, n - at);
    const { data, audio } = allocate(len, planes.length, sampleRate);
    for (let c = 0; c < planes.length; c++) data[c].set(planes[c].subarray(at, at + len));
    out.push(seal(data, audio, len, sampleRate));
  }
  return out;
}

export const segmentsFromPlanes = (planes: readonly Float32Array[], sampleRate: number): Segment[] => blockSegments(blocksFromPlanes(planes, sampleRate));

/**
 * Collects streamed audio straight into blocks (no intermediate copies), e.g. while a file is
 * decoded or a microphone records.
 */
export class BlockWriter {
  private data: Float32Array[] | null = null;
  private audio: AudioBuffer | null = null;
  private capacity = 0;
  private filled = 0;
  readonly blocks: Block[] = [];
  frames = 0;

  /** `expected` (frames) sizes the first blocks, so short files don't reserve a whole block. */
  constructor(
    readonly channels: number,
    readonly sampleRate: number,
    private expected = BLOCK_FRAMES,
  ) {}

  write(planes: readonly Float32Array[]): void {
    const n = planes[0]?.length ?? 0;
    let i = 0;
    while (i < n) {
      if (!this.data) {
        const remaining = Math.max(0, this.expected - this.frames);
        this.capacity = Math.min(BLOCK_FRAMES, Math.max(16384, remaining + 4096));
        const a = allocate(this.capacity, this.channels, this.sampleRate);
        this.data = a.data;
        this.audio = a.audio;
        this.filled = 0;
      }
      const take = Math.min(this.capacity - this.filled, n - i);
      for (let c = 0; c < this.channels; c++) {
        const src = planes[Math.min(c, planes.length - 1)];
        this.data[c].set(src.subarray(i, i + take), this.filled);
      }
      this.filled += take;
      this.frames += take;
      i += take;
      if (this.filled === this.capacity) this.flush();
    }
  }

  private flush(): void {
    if (!this.data || !this.filled) return;
    if (this.capacity - this.filled > 65536) {
      // Mostly empty: keep a right-sized copy instead.
      const { data, audio } = allocate(this.filled, this.channels, this.sampleRate);
      for (let c = 0; c < this.channels; c++) data[c].set(this.data[c].subarray(0, this.filled));
      this.blocks.push(seal(data, audio, this.filled, this.sampleRate));
    } else {
      this.blocks.push(seal(this.data, this.audio, this.filled, this.sampleRate));
    }
    this.data = null;
    this.audio = null;
  }

  finish(): Block[] {
    this.flush();
    return this.blocks;
  }
}

// ---------------------------------------------------------------------------
// Silence (one shared block of zeros, referenced as often as needed)
// ---------------------------------------------------------------------------

const zeros = new Map<string, Block>();

export function silenceSegments(length: number, sampleRate: number, channels: number): Segment[] {
  const key = `${sampleRate}/${channels}`;
  let block = zeros.get(key);
  if (!block) {
    const size = Math.min(BLOCK_FRAMES, sampleRate * 10);
    const { data, audio } = allocate(size, channels, sampleRate);
    block = seal(data, audio, size, sampleRate);
    zeros.set(key, block);
  }
  const out: Segment[] = [];
  for (let left = Math.round(length); left > 0; left -= block.length) out.push({ block, offset: 0, length: Math.min(left, block.length) });
  return out;
}
