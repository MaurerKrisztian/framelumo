/**
 * Joins MP3 streams that several encoders made of overlapping stretches of one recording, so a
 * long mix can be encoded on several cores at once and still come out as one seamless stream.
 *
 * MP3 frames lend each other bytes (the bit reservoir): a frame's main data may begin up to 511
 * bytes back, in the slots of the frames before it. So where the stream switches from one encoder
 * to the next, the incoming frame's main data has to be found in its own stream and put where the
 * outgoing frames have room for it. When there is room where it began in its own stream, it goes
 * there and that stream's frames follow exactly as they are; otherwise frames are packed right
 * after each other until there is. Every frame keeps its encoded bits exactly; only where they sit
 * may change, so the sound is what the encoders made of it.
 */

/** Frames of a stream by index (for the main data a frame keeps in the slots before it). */
export interface FrameStream {
  frame(index: number): Mp3Frame | null;
}

export interface Mp3Frame {
  /** The whole frame: header, side info and the slot. */
  data: Uint8Array;
  /** Offset of the slot (main data of this and the next frames) in `data`. */
  slot: number;
  /** main_data_begin: the main data starts this many slot bytes before this frame's slot. */
  begin: number;
  /** Bytes of main data. */
  size: number;
  /** The first granule starts with a long window in every channel (normal or start block). */
  longStart: boolean;
  /** The last granule ends with a long window in every channel (normal or stop block). */
  longEnd: boolean;
}

/** Reads an MPEG-1 Layer III frame without CRC (what LAME writes); null for anything else. */
export function readMp3Frame(data: Uint8Array): Mp3Frame | null {
  if (data.length < 4) return null;
  const h = ((data[0] << 24) | (data[1] << 16) | (data[2] << 8) | data[3]) >>> 0;
  // Sync, MPEG-1, Layer III, no CRC.
  if (h >>> 21 !== 0x7ff || ((h >>> 19) & 3) !== 3 || ((h >>> 17) & 3) !== 1 || ((h >>> 16) & 1) !== 1) return null;
  const mono = ((h >>> 6) & 3) === 3;
  const channels = mono ? 1 : 2;
  const slot = 4 + (mono ? 17 : 32);
  if (data.length < slot) return null;
  let bit = 32;
  const read = (n: number) => {
    let v = 0;
    for (let i = 0; i < n; i++, bit++) v = (v << 1) | ((data[bit >> 3] >> (7 - (bit & 7))) & 1);
    return v;
  };
  const begin = read(9);
  // Private bits, then the scale factor selection of each channel.
  bit += (mono ? 5 : 3) + 4 * channels;
  let bits = 0;
  let longStart = true;
  let longEnd = true;
  for (let gr = 0; gr < 2; gr++)
    for (let ch = 0; ch < channels; ch++) {
      bits += read(12);
      // big_values, global_gain, scalefac_compress
      bit += 21;
      let type = 0;
      if (read(1)) {
        type = read(2);
        // mixed_block_flag, 2 table_select, 3 subblock_gain
        bit += 20;
      } else {
        // 3 table_select, region0_count, region1_count
        bit += 22;
      }
      // preflag, scalefac_scale, count1table_select
      bit += 3;
      // 0 normal, 1 start (long then short), 2 short, 3 stop (short then long).
      if (gr === 0 && type !== 0 && type !== 1) longStart = false;
      if (gr === 1 && type !== 0 && type !== 3) longEnd = false;
    }
  const size = Math.ceil(bits / 8);
  // A frame's main data ends within its own slot.
  if (size - begin > data.length - slot) return null;
  return { data, slot, begin, size, longStart, longEnd };
}

/** The main data of frame `index` of a stream (it may begin in the slots of the frames before it). */
export function mainData(stream: FrameStream, index: number): Uint8Array | null {
  const f = stream.frame(index);
  if (!f) return null;
  const out = new Uint8Array(f.size);
  let o = 0;
  if (f.begin > 0) {
    // The slots before it, back to where its data begins.
    const parts: Uint8Array[] = [];
    let have = 0;
    for (let i = index - 1; have < f.begin; i--) {
      const p = stream.frame(i);
      if (!p) return null;
      const s = p.data.subarray(p.slot);
      parts.unshift(s);
      have += s.length;
    }
    let skip = have - f.begin;
    for (const s of parts) {
      if (o === f.size) break;
      if (skip >= s.length) {
        skip -= s.length;
        continue;
      }
      const take = Math.min(s.length - skip, f.size - o);
      out.set(s.subarray(skip, skip + take), o);
      o += take;
      skip = 0;
    }
  }
  if (o < f.size) out.set(f.data.subarray(f.slot, f.slot + f.size - o), o);
  return out;
}

/** The last `n` slot bytes before frame `index` of a stream. */
function slotTail(stream: FrameStream, index: number, n: number): Uint8Array | null {
  const out = new Uint8Array(n);
  let o = n;
  for (let i = index - 1; o > 0; i--) {
    const p = stream.frame(i);
    if (!p) return null;
    const s = p.data.subarray(p.slot);
    const take = Math.min(o, s.length);
    out.set(s.subarray(s.length - take), o - take);
    o -= take;
  }
  return out;
}

/** True when a stream may switch from frame `a` (of one encoder) to frame `b` (of another) between them. */
export const canSwitch = (a: Mp3Frame, b: Mp3Frame): boolean => a.longEnd && b.longStart;

interface Held {
  data: Uint8Array;
  /** Position of its slot in the slot stream. */
  at: number;
  slot: number;
}

/**
 * Builds one stream from frames of several, in order. Frames that follow each other in the same
 * stream are copied as they are; a frame from another stream (or after one that had to move) is
 * placed as described above.
 */
export class Mp3Joiner {
  /** Frames not handed out yet: later frames may still begin their main data in their slots. */
  private held: Held[] = [];
  /** Where the next frame's slot starts in the slot stream, and where the main data placed so far ends. */
  private end = 0;
  private used = 0;
  private stream: FrameStream | null = null;
  private index = -1;
  /** The held slots after `used` hold what `stream` has there (the frames after `index` fit as they are). */
  private synced = false;

  constructor(private readonly emit: (frame: Uint8Array) => void) {}

  /**
   * How frame `index` of `stream` would go in next: 'copy' as it is (with the start of its main data
   * copied into the slots before it where it was in its own stream), 'pack' moved right after the
   * main data before it, or null when it does not fit.
   */
  fit(stream: FrameStream, index: number): 'copy' | 'pack' | null {
    const f = stream.frame(index);
    if (!f) return null;
    if ((this.synced && this.stream === stream && this.index === index - 1) || this.end - f.begin >= this.used) return 'copy';
    return this.used + f.size <= this.end + (f.data.length - f.slot) ? 'pack' : null;
  }

  /** Adds frame `index` of `stream`; false (and nothing added) when it does not fit. */
  add(stream: FrameStream, index: number): boolean {
    const how = this.fit(stream, index);
    const f = stream.frame(index);
    if (!how || !f) return false;
    const slotBytes = f.data.length - f.slot;
    if (how === 'copy') {
      const start = this.end - f.begin;
      if (!(this.synced && this.stream === stream && this.index === index - 1) && f.begin > 0) {
        // Its own stream's last slot bytes go in the free space before it: the start of its main
        // data, and of the next frame's when this one ends before its own slot.
        const tail = slotTail(stream, index, f.begin);
        if (!tail) return false;
        this.write(start, tail);
      }
      this.hold(f.data.slice());
      this.used = start + f.size;
      this.synced = true;
    } else {
      const data = mainData(stream, index);
      if (!data) return false;
      const frame = new Uint8Array(f.data.length);
      frame.set(f.data.subarray(0, f.slot));
      // main_data_begin is the first 9 bits of the side info.
      const begin = this.end - this.used;
      frame[4] = begin >> 1;
      frame[5] = ((begin & 1) << 7) | (frame[5] & 0x7f);
      this.hold(frame);
      this.write(this.used, data);
      this.used += f.size;
      this.synced = false;
    }
    this.stream = stream;
    this.index = index;
    this.end += slotBytes;
    // No frame to come can reach further back than 511 bytes before its slot.
    while (this.held.length && this.held[0].at + (this.held[0].data.length - this.held[0].slot) <= this.end - 511) this.emit(this.held.shift()!.data);
    return true;
  }

  /** Hands out the frames still held (at the end). */
  flush() {
    for (const h of this.held) this.emit(h.data);
    this.held = [];
  }

  private hold(data: Uint8Array) {
    // Header, then 17 (mono) or 32 bytes of side info.
    this.held.push({ data, at: this.end, slot: 4 + (((data[3] >> 6) & 3) === 3 ? 17 : 32) });
  }

  /** Writes bytes into the held slots, at `pos` of the slot stream. */
  private write(pos: number, bytes: Uint8Array) {
    let o = 0;
    for (const h of this.held) {
      if (o === bytes.length) return;
      const len = h.data.length - h.slot;
      if (pos + o >= h.at + len) continue;
      if (pos + o < h.at) break;
      const take = Math.min(h.at + len - (pos + o), bytes.length - o);
      h.data.set(bytes.subarray(o, o + take), h.slot + (pos + o - h.at));
      o += take;
    }
    if (o !== bytes.length) throw new Error('MP3 join: main data outside the held frames.');
  }
}
