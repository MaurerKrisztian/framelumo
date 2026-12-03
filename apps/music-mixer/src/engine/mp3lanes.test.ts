import { describe, expect, it } from 'vitest';
import { AudioSample, AudioSampleSource, BufferTarget, EncodedAudioPacketSource, Mp3OutputFormat, Output, Quality } from 'mediabunny';
import { ensureAudioEncoder } from '@framelumo/media';
import { mainData, readMp3Frame, type FrameStream, type Mp3Frame } from './mp3join';
import { encodeMp3OnLanes, stretchPlan } from './mp3lanes';
import { groove } from './testing';

const SR = 44100;
const BITRATE = 192_000;
const SECONDS = 95;

/** A groove with a noise bed (an encoder works harder on that, and uses its reservoir more). */
function music(): Float32Array[] {
  const g = groove({ bpm: 124, bars: Math.ceil((SECONDS * 124) / 240) + 1, lead: 0, seed: 5 });
  let s = 12345;
  const n = SECONDS * SR;
  return g.planes.map((p) => {
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      s = (s * 1664525 + 1013904223) >>> 0;
      out[i] = p[i] * 0.8 + ((s / 4294967296) * 2 - 1) * 0.08;
    }
    return out;
  });
}

const KBPS = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
const RATES = [44100, 48000, 32000];

/** The frames of an MP3 file (MPEG-1 Layer III), the Xing/Info frame first. */
function framesOf(file: Uint8Array): Uint8Array[] {
  let p = 0;
  // An ID3v2 tag first, maybe.
  if (file[0] === 0x49 && file[1] === 0x44 && file[2] === 0x33) p = 10 + ((file[6] << 21) | (file[7] << 14) | (file[8] << 7) | file[9]);
  const out: Uint8Array[] = [];
  while (p + 4 <= file.length) {
    const size = Math.floor((144 * KBPS[file[p + 2] >> 4] * 1000) / RATES[(file[p + 2] >> 2) & 3]) + ((file[p + 2] >> 1) & 1);
    out.push(file.subarray(p, p + size));
    p += size;
  }
  return out;
}

const tag = (f: Uint8Array) => String.fromCharCode(...f.subarray(36, 40));

async function encode(planes: Float32Array[], from: number, to: number): Promise<Uint8Array> {
  const target = new BufferTarget();
  const output = new Output({ format: new Mp3OutputFormat(), target });
  const source = new AudioSampleSource({ codec: 'mp3', quality: new Quality({ bitrate: BITRATE }) });
  output.addAudioTrack(source);
  await output.start();
  for (let f = from; f < to; f += 1 << 15) {
    const end = Math.min(to, f + (1 << 15));
    const data = new Float32Array((end - f) * 2);
    data.set(planes[0].subarray(f, end), 0);
    data.set(planes[1].subarray(f, end), end - f);
    const s = new AudioSample({ data, format: 'f32-planar', numberOfChannels: 2, sampleRate: SR, timestamp: (f - from) / SR });
    await source.add(s);
    s.close();
  }
  source.close();
  await output.finalize();
  return new Uint8Array(target.buffer!);
}

/** The audio frames a fresh encoder makes of these stretches of the music, one after the other. */
async function laneFrames(planes: Float32Array[], parts: { from: number; to: number }[]): Promise<Mp3Frame[]> {
  const n = parts.reduce((a, p) => a + p.to - p.from, 0);
  const joined = planes.map((p) => {
    const out = new Float32Array(n);
    let o = 0;
    for (const part of parts) {
      out.set(p.subarray(part.from, part.to), o);
      o += part.to - part.from;
    }
    return out;
  });
  return framesOf(await encode(joined, 0, n))
    .slice(1)
    .map((f) => readMp3Frame(f)!);
}

const sameExceptBegin = (a: Uint8Array, b: Uint8Array, slot: number) => a.length === b.length && a.subarray(0, 4).every((v, i) => v === b[i]) && (a[5] & 0x7f) === (b[5] & 0x7f) && a.subarray(6, slot).every((v, i) => v === b[6 + i]);

describe('MP3 on several cores', () => {
  it('makes one valid stream whose every frame is an encoder’s own, as long as one encoder’s', { timeout: 120_000 }, async () => {
    expect(await ensureAudioEncoder('mp3', { numberOfChannels: 2, sampleRate: SR, bitrate: BITRATE })).toBe(true);
    const planes = music();
    const n = planes[0].length;

    const target = new BufferTarget();
    const output = new Output({ format: new Mp3OutputFormat(), target });
    const out = new EncodedAudioPacketSource('mp3');
    output.addAudioTrack(out);
    await output.start();
    await encodeMp3OnLanes({
      sampleRate: SR,
      frames: n,
      bitrate: BITRATE,
      lanes: 2,
      out,
      render: async (onBlock) => {
        for (let f = 0; f < n; f += 1 << 15) await onBlock(planes.map((p) => p.slice(f, f + (1 << 15))));
      },
    });
    out.close();
    await output.finalize();
    const joined = framesOf(new Uint8Array(target.buffer!));
    const serial = framesOf(await encode(planes, 0, n));

    // The same Xing/Info header (constant bitrate, the same number of frames, the same delay).
    expect(tag(joined[0])).toBe('Info');
    expect(Array.from(joined[0].subarray(36, 48))).toEqual(Array.from(serial[0].subarray(36, 48)));
    expect(joined.length).toBe(serial.length);

    // What each encoder made: lane 0 has stretches 0 and 2, lane 1 stretch 1.
    const plan = stretchPlan(n, SR, 2);
    expect(plan.length).toBe(3);
    const lanes = await Promise.all([0, 1].map((l) => laneFrames(planes, plan.filter((p) => p.lane === l))));
    const streams: FrameStream[] = plan.map((p) => ({ frame: (k: number) => lanes[p.lane][p.at / 1152 + (k - p.from / 1152)] ?? null }));

    const frames = joined.slice(1).map((f) => readMp3Frame(f));
    expect(frames.every((f) => f !== null)).toBe(true);
    const stream: FrameStream = { frame: (k) => frames[k] ?? null };
    let slotBytes = 0;
    let end = 0;
    let fromLane1 = 0;
    for (let k = 0; k < frames.length; k++) {
      const f = frames[k]!;
      // The reservoir: main data begins at most 511 bytes back, after the previous frame's, and ends in its own slot.
      expect(f.begin).toBeLessThanOrEqual(Math.min(511, slotBytes));
      expect(slotBytes - f.begin).toBeGreaterThanOrEqual(end);
      expect(f.size - f.begin).toBeLessThanOrEqual(f.data.length - f.slot);
      end = slotBytes - f.begin + f.size;
      slotBytes += f.data.length - f.slot;
      // Its bits are those of an encoder that had this stretch of music.
      const data = Array.from(mainData(stream, k)!);
      const owners = plan
        .map((p, i) => ({ p, s: streams[i] }))
        // (The encoder's delay puts the last frames past the end of the music.)
        .filter(({ p }) => k >= p.from / 1152 && k < p.to / 1152 + (p.to === n ? 3 : 0))
        .filter(({ s }) => {
          const g = s.frame(k);
          return !!g && sameExceptBegin(f.data, g.data, f.slot) && Array.from(mainData(s, k)!).join() === data.join();
        });
      expect(owners.length, `frame ${k}`).toBeGreaterThan(0);
      if (owners.every(({ p }) => p.lane === 1)) fromLane1++;
    }
    // The second stretch did come from the other encoder.
    expect(fromLane1).toBeGreaterThan(plan[1].start / 2);
    // Up to the first place where the stream may switch, it is exactly what one encoder makes.
    for (let k = 1; k < plan[1].start - 24; k++) expect(Array.from(joined[k])).toEqual(Array.from(serial[k]));
  });
});
