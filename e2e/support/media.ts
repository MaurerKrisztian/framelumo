/**
 * Test media: the committed fixtures, WAV files made in code, and readers that check what the
 * tools produce (container, codecs, size and length of a video, the format of an image, the files
 * in a ZIP) without trusting the page that made them.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ALL_FORMATS, BufferSource, Input } from 'mediabunny';
import type { Page } from '@playwright/test';

const here = dirname(fileURLToPath(import.meta.url));

/** Absolute path of a file in e2e/fixtures/ (made by scripts/make-fixtures.mjs). */
export const fixture = (name: string): string => join(here, '..', 'fixtures', name);

// ---------------------------------------------------------------------------
// Video and audio files
// ---------------------------------------------------------------------------

export interface MediaReport {
  /** Mediabunny's name for the container, e.g. "MP4", "WebM", "WAVE", "MP3". */
  container: string;
  duration: number;
  video: { codec: string | null; width: number; height: number; rotation: number } | null;
  audio: { codec: string | null; channels: number; sampleRate: number } | null;
  /** Title and artist tags, when the file has them. */
  tags: { title?: string; artist?: string };
}

/** Reads a video or audio file in Node (demuxing only, no decoding). */
export async function probeMedia(data: Buffer | Uint8Array): Promise<MediaReport> {
  const input = new Input({ source: new BufferSource(data), formats: ALL_FORMATS });
  try {
    const [format, duration, v, a, tags] = await Promise.all([
      input.getFormat(),
      input.computeDuration(),
      input.getPrimaryVideoTrack(),
      input.getPrimaryAudioTrack(),
      input.getMetadataTags().catch(() => ({ title: undefined, artist: undefined })),
    ]);
    return {
      container: format.name,
      duration,
      tags: { title: tags.title, artist: tags.artist },
      video: v ? { codec: await v.getCodec(), width: await v.getDisplayWidth(), height: await v.getDisplayHeight(), rotation: await v.getRotation() } : null,
      audio: a ? { codec: await a.getCodec(), channels: await a.getNumberOfChannels(), sampleRate: await a.getSampleRate() } : null,
    };
  } finally {
    input.dispose();
  }
}

// ---------------------------------------------------------------------------
// Synthesized audio
// ---------------------------------------------------------------------------

/** Small deterministic random generator (mulberry32), so every run gets the same noise. */
function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A 16-bit PCM WAV file from mono samples in -1..1. */
export function wav(samples: Float32Array, sampleRate: number): Buffer {
  const data = samples.length * 2;
  const out = Buffer.alloc(44 + data);
  out.write('RIFF', 0, 'ascii');
  out.writeUInt32LE(36 + data, 4);
  out.write('WAVE', 8, 'ascii');
  out.write('fmt ', 12, 'ascii');
  out.writeUInt32LE(16, 16);
  out.writeUInt16LE(1, 20); // PCM
  out.writeUInt16LE(1, 22); // mono
  out.writeUInt32LE(sampleRate, 24);
  out.writeUInt32LE(sampleRate * 2, 28);
  out.writeUInt16LE(2, 32);
  out.writeUInt16LE(16, 34);
  out.write('data', 36, 'ascii');
  out.writeUInt32LE(data, 40);
  for (let i = 0; i < samples.length; i++) out.writeInt16LE(Math.round(Math.max(-1, Math.min(1, samples[i])) * 32767), 44 + i * 2);
  return out;
}

/**
 * A voice-like recording with room noise: speech-shaped tones (a 140 Hz voice with harmonics and
 * syllables) for `talk` seconds, a pause of `pause` seconds with only the noise, then talk again.
 */
export function voiceWithPause({ talk = 2, pause = 3, sampleRate = 16000 } = {}): Buffer {
  const total = Math.round((talk * 2 + pause) * sampleRate);
  const s = new Float32Array(total);
  const rnd = random(7);
  for (let i = 0; i < total; i++) {
    const t = i / sampleRate;
    const speaking = t < talk || t >= talk + pause;
    let v = 0;
    if (speaking) {
      const syllable = 0.55 + 0.45 * Math.sin(2 * Math.PI * 4 * t); // ~4 syllables a second
      for (let h = 1; h <= 6; h++) v += Math.sin(2 * Math.PI * 140 * h * t) / h;
      v *= 0.12 * syllable;
    }
    s[i] = v + (rnd() * 2 - 1) * 0.02; // steady hiss, about -40 dBFS
  }
  return wav(s, sampleRate);
}

/** A drum loop: a kick on every beat and a hi-hat between, at `bpm`. */
export function beatLoop({ bpm = 120, seconds = 10, sampleRate = 44100 } = {}): Buffer {
  const total = Math.round(seconds * sampleRate);
  const s = new Float32Array(total);
  const rnd = random(11);
  const beat = 60 / bpm;
  for (let i = 0; i < total; i++) {
    const t = i / sampleRate;
    const sinceBeat = t % beat;
    const sinceHat = (t + beat / 2) % beat;
    // Kick: a falling 120 → 45 Hz sine with a fast decay.
    const f = 45 + 75 * Math.exp(-sinceBeat * 30);
    const kick = Math.sin(2 * Math.PI * f * sinceBeat) * Math.exp(-sinceBeat * 9);
    const hat = (rnd() * 2 - 1) * Math.exp(-sinceHat * 60) * 0.25;
    const pad = Math.sin(2 * Math.PI * 220 * t) * 0.05;
    s[i] = kick * 0.85 + hat + pad;
  }
  return wav(s, sampleRate);
}

// ---------------------------------------------------------------------------
// Images
// ---------------------------------------------------------------------------

/** The format of an image file from its first bytes. */
export function imageType(data: Buffer): 'png' | 'jpeg' | 'webp' | 'avif' | 'gif' | null {
  if (data.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))) return 'png';
  if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'jpeg';
  if (data.toString('ascii', 0, 4) === 'RIFF' && data.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  if (data.toString('ascii', 4, 8) === 'ftyp' && /^avi[fs]$/.test(data.toString('ascii', 8, 12))) return 'avif';
  if (data.toString('ascii', 0, 4) === 'GIF8') return 'gif';
  return null;
}

export interface ImageReport {
  width: number;
  height: number;
  /** Average of (max − min channel) per pixel, 0 for greyscale, 0..1. */
  saturation: number;
  /** Average brightness, 0..1. */
  luma: number;
  /** Share of pixels darker than 25 %. */
  dark: number;
  /** Share of pixels brighter than 50 %. */
  bright: number;
  /** Share of pixels that are mostly see-through (alpha below 50 %). */
  transparent: number;
}

/** Decodes a picture, or one frame of a video, in the browser and measures its pixels. */
function measure(page: Page, data: Buffer, frameAt: number | null): Promise<ImageReport> {
  return page.evaluate(
    async ({ b64, frameAt }) => {
      const blob = new Blob([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))]);
      let source: CanvasImageSource;
      let width: number;
      let height: number;
      if (frameAt === null) {
        const bitmap = await createImageBitmap(blob);
        [source, width, height] = [bitmap, bitmap.width, bitmap.height];
      } else {
        const video = document.createElement('video');
        video.muted = true;
        video.preload = 'auto';
        video.src = URL.createObjectURL(blob);
        await new Promise((resolve, reject) => {
          video.onloadeddata = resolve;
          video.onerror = () => reject(new Error('The browser could not load the video'));
        });
        video.currentTime = frameAt;
        await new Promise((resolve) => (video.onseeked = resolve));
        [source, width, height] = [video, video.videoWidth, video.videoHeight];
      }
      const ctx = new OffscreenCanvas(width, height).getContext('2d')!;
      ctx.drawImage(source, 0, 0);
      const px = ctx.getImageData(0, 0, width, height).data;
      let [sat, luma, dark, bright, transparent] = [0, 0, 0, 0, 0];
      const n = px.length / 4;
      for (let i = 0; i < px.length; i += 4) {
        const [r, g, b, a] = [px[i], px[i + 1], px[i + 2], px[i + 3]];
        const l = (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255;
        sat += (Math.max(r, g, b) - Math.min(r, g, b)) / 255;
        luma += l;
        if (l < 0.25) dark++;
        if (l > 0.5) bright++;
        if (a < 128) transparent++;
      }
      return { width, height, saturation: sat / n, luma: luma / n, dark: dark / n, bright: bright / n, transparent: transparent / n };
    },
    { b64: Buffer.from(data).toString('base64'), frameAt },
  );
}

/** Decodes an image (any format the browser reads) and measures its pixels. */
export const inspectImage = (page: Page, data: Buffer): Promise<ImageReport> => measure(page, data, null);

/** Decodes the frame of a video shown at `time` seconds and measures its pixels. */
export const inspectFrame = (page: Page, data: Buffer, time: number): Promise<ImageReport> => measure(page, data, time);

// ---------------------------------------------------------------------------
// ZIP archives
// ---------------------------------------------------------------------------

/** The files in a ZIP archive (names and stored sizes), read from its central directory. */
export function zipEntries(data: Buffer): { name: string; size: number }[] {
  let end = -1;
  for (let i = data.length - 22; i >= Math.max(0, data.length - 65_557); i--) {
    if (data.readUInt32LE(i) === 0x06054b50) {
      end = i;
      break;
    }
  }
  if (end < 0) throw new Error('Not a ZIP file');
  const count = data.readUInt16LE(end + 10);
  let p = data.readUInt32LE(end + 16);
  const out: { name: string; size: number }[] = [];
  for (let i = 0; i < count; i++) {
    if (data.readUInt32LE(p) !== 0x02014b50) throw new Error('Broken ZIP central directory');
    const size = data.readUInt32LE(p + 24);
    const nameLen = data.readUInt16LE(p + 28);
    const extraLen = data.readUInt16LE(p + 30);
    const commentLen = data.readUInt16LE(p + 32);
    out.push({ name: data.toString('utf8', p + 46, p + 46 + nameLen), size });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

/** Reads a fixture into memory, for tests that compare sizes. */
export const fixtureBytes = (name: string): Buffer => readFileSync(fixture(name));
