/** Audio helpers: resampling, trimming silence, joining clips and encoding files. */

export type AudioFormat = 'mp3' | 'wav' | 'm4a';

export const AUDIO_FORMATS: Record<AudioFormat, { label: string; ext: string; type: string; hint: string }> = {
  mp3: { label: 'MP3', ext: 'mp3', type: 'audio/mpeg', hint: 'Plays everywhere' },
  wav: { label: 'WAV', ext: 'wav', type: 'audio/wav', hint: 'Lossless, for editing' },
  m4a: { label: 'M4A', ext: 'm4a', type: 'audio/mp4', hint: 'AAC, small' },
};

export const isAudioFormat = (v: unknown): v is AudioFormat => typeof v === 'string' && v in AUDIO_FORMATS;

/** Converts audio to another sample rate (high-quality, with the browser's resampler when it can). */
export async function resample(samples: Float32Array, from: number, to: number): Promise<Float32Array> {
  if (from === to || !samples.length) return samples;
  const frames = Math.max(1, Math.round((samples.length * to) / from));
  if (typeof OfflineAudioContext !== 'undefined') {
    try {
      const ctx = new OfflineAudioContext(1, frames, to);
      const buffer = ctx.createBuffer(1, samples.length, from);
      buffer.copyToChannel(samples as Float32Array<ArrayBuffer>, 0);
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      src.connect(ctx.destination);
      src.start();
      return (await ctx.startRendering()).getChannelData(0).slice();
    } catch {
      /* fall back below */
    }
  }
  // Windowed-sinc (Lanczos, a = 4).
  const out = new Float32Array(frames);
  const ratio = from / to;
  const a = 4;
  const cutoff = Math.min(1, to / from);
  for (let i = 0; i < frames; i++) {
    const x = i * ratio;
    const c = Math.floor(x);
    let sum = 0;
    let wsum = 0;
    for (let k = c - a + 1; k <= c + a; k++) {
      if (k < 0 || k >= samples.length) continue;
      const d = (x - k) * cutoff;
      const w = d === 0 ? 1 : (a * Math.sin(Math.PI * d) * Math.sin((Math.PI * d) / a)) / (Math.PI * Math.PI * d * d);
      sum += samples[k] * w;
      wsum += w;
    }
    out[i] = wsum ? sum / wsum : 0;
  }
  return out;
}

/** Cuts near-silence from both ends, keeping a short margin so words don't start abruptly. */
export function trimSilence(samples: Float32Array, rate: number, thresholdDb = -48, marginMs = 40): Float32Array {
  const th = Math.pow(10, thresholdDb / 20);
  const win = Math.max(1, Math.round(rate * 0.01));
  const loud = (i: number) => {
    let peak = 0;
    for (let j = i; j < Math.min(samples.length, i + win); j++) peak = Math.max(peak, Math.abs(samples[j]));
    return peak > th;
  };
  let start = 0;
  while (start < samples.length && !loud(start)) start += win;
  let end = samples.length;
  while (end > start && !loud(Math.max(0, end - win))) end -= win;
  const margin = Math.round((rate * marginMs) / 1000);
  return samples.subarray(Math.max(0, start - margin), Math.min(samples.length, end + margin));
}

/** Raises the level so the loudest peak sits at `targetDb` (never louder than 4×). */
export function normalizePeak(samples: Float32Array, targetDb = -1.5): Float32Array {
  let peak = 0;
  for (let i = 0; i < samples.length; i++) peak = Math.max(peak, Math.abs(samples[i]));
  if (peak < 1e-4) return samples;
  const gain = Math.min(4, Math.pow(10, targetDb / 20) / peak);
  if (Math.abs(gain - 1) < 0.01) return samples;
  const out = new Float32Array(samples.length);
  for (let i = 0; i < samples.length; i++) out[i] = samples[i] * gain;
  return out;
}

/** A 16-bit PCM WAV file. */
export function encodeWav(samples: Float32Array, rate: number): Blob {
  const buf = new ArrayBuffer(44 + samples.length * 2);
  const v = new DataView(buf);
  const str = (o: number, s: string) => [...s].forEach((c, i) => v.setUint8(o + i, c.charCodeAt(0)));
  str(0, 'RIFF');
  v.setUint32(4, 36 + samples.length * 2, true);
  str(8, 'WAVE');
  str(12, 'fmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  str(36, 'data');
  v.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) v.setInt16(44 + i * 2, Math.max(-32768, Math.min(32767, Math.round(samples[i] * 32767))), true);
  return new Blob([buf], { type: 'audio/wav' });
}

/** Encodes mono audio as MP3, WAV or M4A (AAC). The MP3/AAC encoders load on first use. */
export async function encodeAudio(samples: Float32Array, rate: number, format: AudioFormat, name: string): Promise<File> {
  const info = AUDIO_FORMATS[format];
  if (format === 'wav') return new File([encodeWav(samples, rate)], `${name}.${info.ext}`, { type: info.type });
  const { encodeCompressed } = await import('./encode');
  return encodeCompressed(await resample(samples, rate, 44100), 44100, format, name);
}

/** Subtitles (SRT) for the spoken pieces, timed to the generated audio. */
export function piecesToSrt(pieces: { start: number; end: number; text: string }[]): string {
  const stamp = (t: number) => {
    const ms = Math.max(0, Math.round(t * 1000));
    const p = (n: number, w = 2) => String(n).padStart(w, '0');
    return `${p(Math.floor(ms / 3600000))}:${p(Math.floor((ms % 3600000) / 60000))}:${p(Math.floor((ms % 60000) / 1000))},${p(ms % 1000, 3)}`;
  };
  return pieces.map((c, i) => `${i + 1}\n${stamp(c.start)} --> ${stamp(c.end)}\n${c.text}\n`).join('\n');
}
