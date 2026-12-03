import { describe, expect, it } from 'vitest';
import { Mp3Joiner, canSwitch, mainData, readMp3Frame, type FrameStream, type Mp3Frame } from './mp3join';

function rng(seed: number) {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 4294967296;
  };
}

class Bits {
  bytes: Uint8Array;
  pos = 0;
  constructor(n: number) {
    this.bytes = new Uint8Array(n);
  }
  put(v: number, n: number) {
    for (let i = n - 1; i >= 0; i--, this.pos++) if ((v >> i) & 1) this.bytes[this.pos >> 3] |= 0x80 >> (this.pos & 7);
  }
}

/** An MPEG-1 Layer III stereo frame's header and side info: main_data_begin, the main data's bits, and the block types. */
function frameHead(begin: number, bits: number, types: number[]): Uint8Array {
  const b = new Bits(36);
  // Sync, MPEG-1, Layer III, no CRC, 128 kb/s, 44.1 kHz, joint stereo.
  b.put(0xfffb9064, 32);
  b.put(begin, 9);
  b.put(0, 3 + 8);
  const parts = [0, 0, 0, 0];
  for (let i = 0; i < 4; i++) parts[i] = i < 3 ? Math.floor(bits / 4) : bits - 3 * Math.floor(bits / 4);
  for (let g = 0; g < 4; g++) {
    b.put(parts[g], 12);
    b.put(0, 21);
    const type = types[g];
    if (type) {
      b.put(1, 1);
      b.put(type, 2);
      b.put(0, 20);
    } else {
      b.put(0, 1);
      b.put(0, 22);
    }
    b.put(0, 3);
  }
  return b.bytes;
}

interface Built {
  frames: Mp3Frame[];
  /** The main data each frame carries (what must survive any join). */
  data: Uint8Array[];
}

/**
 * A stream laid out the way an encoder does it: each frame's main data as early as the reservoir
 * allows (or a little later, like an encoder's drained bits), never more than 511 bytes back.
 */
function stream(count: number, slot: number, seed: number): Built {
  const rand = rng(seed);
  const slots = new Uint8Array(count * slot);
  const heads: Uint8Array[] = [];
  const data: Uint8Array[] = [];
  let used = 0;
  for (let k = 0; k < count; k++) {
    const at = k * slot;
    let start = Math.max(used, at - 511);
    if (rand() < 0.3) start = Math.min(at, start + Math.floor(rand() * 60));
    const room = at + slot - start;
    // Mostly about a slot's worth, now and then much more (borrowing) or much less (saving up).
    const r = rand();
    const size = Math.max(1, Math.min(room, Math.round(slot * (r < 0.15 ? 1.8 : r < 0.3 ? 0.3 : 0.8 + rand() * 0.4))));
    const bits = size * 8 - Math.floor(rand() * 8);
    const bytes = new Uint8Array(size);
    for (let i = 0; i < size; i++) bytes[i] = Math.floor(rand() * 256);
    slots.set(bytes, start);
    data.push(bytes);
    const types = [0, 0, 0, 0].map(() => (rand() < 0.15 ? 1 + Math.floor(rand() * 3) : 0));
    heads.push(frameHead(at - start, bits, types));
    used = start + size;
  }
  const frames = heads.map((h, k) => {
    const f = new Uint8Array(36 + slot);
    f.set(h);
    f.set(slots.subarray(k * slot, (k + 1) * slot), 36);
    return readMp3Frame(f)!;
  });
  return { frames, data };
}

const asStream = (frames: Mp3Frame[]): FrameStream => ({ frame: (i) => frames[i] ?? null });

/** Checks the reservoir rules of a stream and that every frame carries `expected[k]`. */
function check(out: Uint8Array[], expected: Uint8Array[]) {
  const frames = out.map((d) => readMp3Frame(d));
  expect(frames.every((f) => !!f)).toBe(true);
  let slotBytes = 0;
  for (let k = 0; k < frames.length; k++) {
    const f = frames[k]!;
    expect(f.begin).toBeLessThanOrEqual(Math.min(511, slotBytes));
    expect(f.size - f.begin).toBeLessThanOrEqual(f.data.length - f.slot);
    expect(Array.from(mainData(asStream(frames as Mp3Frame[]), k)!)).toEqual(Array.from(expected[k]));
    slotBytes += f.data.length - f.slot;
  }
  // Main data never overlaps: each frame's starts after the one before ends.
  let end = 0;
  let s = 0;
  for (const f of frames as Mp3Frame[]) {
    const start = s - f.begin;
    expect(start).toBeGreaterThanOrEqual(end);
    end = start + f.size;
    s += f.data.length - f.slot;
  }
}

describe('MP3 frames', () => {
  it('reads main_data_begin, the main data length and the block types', () => {
    const head = frameHead(300, 2001, [0, 3, 1, 0]);
    const f = new Uint8Array(400);
    f.set(head);
    const r = readMp3Frame(f)!;
    expect(r.begin).toBe(300);
    expect(r.size).toBe(251);
    expect(r.slot).toBe(36);
    // Granule 0: normal and stop blocks (stop starts short); granule 1: start and normal (start ends short).
    expect(r.longStart).toBe(false);
    expect(r.longEnd).toBe(false);
    expect(readMp3Frame(Object.assign(new Uint8Array(400), { 0: 0 }))).toBeNull();
  });

  it('joins two streams at any frame, keeping every frame’s bits and the reservoir rules', () => {
    const slot = 381;
    const a = stream(80, slot, 1);
    const b = stream(80, slot, 2);
    let joins = 0;
    let packed = 0;
    for (let at = 1; at < 70; at++) {
      const out: Uint8Array[] = [];
      const j = new Mp3Joiner((f) => out.push(f));
      const A = asStream(a.frames);
      const B = asStream(b.frames);
      for (let k = 0; k < at; k++) expect(j.add(A, k)).toBe(true);
      const how = j.fit(B, at);
      if (!how) continue;
      if (how === 'pack') packed++;
      let ok = true;
      for (let k = at; k < 80 && ok; k++) ok = j.add(B, k);
      if (!ok) continue;
      j.flush();
      expect(out.length).toBe(80);
      check(out, [...a.data.slice(0, at), ...b.data.slice(at)]);
      joins++;
    }
    // These streams lend and borrow much more than an encoder does, so not every frame is a place
    // to join (with LAME's streams nearly all are); every join made keeps every frame's bits.
    expect(joins).toBeGreaterThan(30);
    expect(packed).toBeGreaterThan(5);
  });

  it('copies a stream that is not switched as it is, byte for byte', () => {
    const a = stream(60, 417, 3);
    const out: Uint8Array[] = [];
    const j = new Mp3Joiner((f) => out.push(f));
    for (let k = 0; k < 60; k++) j.add(asStream(a.frames), k);
    j.flush();
    expect(out.map((f) => Array.from(f))).toEqual(a.frames.map((f) => Array.from(f.data)));
  });

  it('switches only between long windows', () => {
    const f = (types: number[]) => readMp3Frame(Object.assign(new Uint8Array(100), frameHead(0, 8, types)))!;
    expect(canSwitch(f([0, 0, 0, 0]), f([0, 0, 0, 0]))).toBe(true);
    // Stop blocks end long, start blocks begin long.
    expect(canSwitch(f([2, 2, 3, 3]), f([1, 1, 2, 2]))).toBe(true);
    expect(canSwitch(f([0, 0, 1, 0]), f([0, 0, 0, 0]))).toBe(false);
    expect(canSwitch(f([0, 0, 0, 0]), f([0, 3, 0, 0]))).toBe(false);
  });
});
