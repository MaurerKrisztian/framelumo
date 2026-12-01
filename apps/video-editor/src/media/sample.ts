/**
 * Generates a short demo clip entirely in the browser (canvas animation + synthesized music),
 * encoded with WebCodecs. Lets people try the editor without having a file at hand.
 */
import {
  AudioSample,
  AudioSampleSource,
  BufferTarget,
  CanvasSource,
  getFirstEncodableVideoCodec,
  Mp4OutputFormat,
  Output,
  Quality,
  WebMOutputFormat,
} from 'mediabunny';
import { ensureAudioEncoder } from '../export/formats';

export async function generateSampleVideo(onProgress?: (p: number) => void, opts: { seconds?: number; width?: number; height?: number } = {}): Promise<File> {
  const seconds = opts.seconds ?? 12;
  const width = opts.width ?? 1280;
  const height = opts.height ?? 720;
  const fps = 30;

  const mp4Codec = await getFirstEncodableVideoCodec(['avc'], { width, height });
  const useMp4 = !!mp4Codec && (await ensureAudioEncoder('aac'));
  const videoCodec = useMp4 ? 'avc' : (await getFirstEncodableVideoCodec(['vp9', 'vp8', 'av1'], { width, height })) ?? 'vp8';
  const audioCodec = useMp4 ? 'aac' : 'opus';
  const output = new Output({
    format: useMp4 ? new Mp4OutputFormat({ fastStart: 'in-memory' }) : new WebMOutputFormat(),
    target: new BufferTarget(),
  });

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;
  const video = new CanvasSource(canvas, { codec: videoCodec, quality: new Quality('medium'), keyFrameInterval: 1 });
  output.addVideoTrack(video, { frameRate: fps });
  const audio = new AudioSampleSource({ codec: audioCodec, quality: new Quality({ bitrate: 128000 }) });
  output.addAudioTrack(audio);
  await output.start();

  // Audio: a simple chord progression with a beat, rendered offline.
  const sr = 48000;
  const total = seconds * sr;
  const pcm = new Float32Array(total * 2);
  const chords = [
    [261.63, 329.63, 392.0],
    [220.0, 261.63, 329.63],
    [174.61, 220.0, 261.63],
    [196.0, 246.94, 293.66],
  ];
  for (let i = 0; i < total; i++) {
    const t = i / sr;
    const bar = Math.floor(t / 1.5) % chords.length;
    const local = t % 1.5;
    const env = Math.min(1, local * 20) * Math.exp(-local * 1.2);
    let v = 0;
    for (const f of chords[bar]) v += Math.sin(2 * Math.PI * f * t) * 0.09 + Math.sin(4 * Math.PI * f * t) * 0.02;
    v *= env;
    // Kick on every beat, with a pause between 6s and 7.5s (to try "remove silences").
    const beat = t % 0.5;
    if (beat < 0.12) v += Math.sin(2 * Math.PI * (60 + 90 * Math.exp(-beat * 30)) * beat) * Math.exp(-beat * 25) * 0.35;
    if (t > 6 && t < 7.5) v = 0;
    const pan = 0.5 + 0.3 * Math.sin(t * 0.8);
    pcm[i] = v * (1 - pan) * 1.4;
    pcm[i + total] = v * pan * 1.4;
  }

  const frames = seconds * fps;
  const audioChunk = sr; // 1s
  let audioAdded = 0;
  for (let f = 0; f < frames; f++) {
    const t = f / fps;
    drawFrame(ctx, width, height, t, seconds);
    await video.add(t, 1 / fps);
    while (audioAdded < Math.min(total, Math.ceil((t + 1) * sr))) {
      const n = Math.min(audioChunk, total - audioAdded);
      const data = new Float32Array(n * 2);
      data.set(pcm.subarray(audioAdded, audioAdded + n), 0);
      data.set(pcm.subarray(total + audioAdded, total + audioAdded + n), n);
      const s = new AudioSample({ data, format: 'f32-planar', numberOfChannels: 2, sampleRate: sr, timestamp: audioAdded / sr });
      await audio.add(s);
      s.close();
      audioAdded += n;
    }
    onProgress?.((f + 1) / frames);
  }
  await output.finalize();
  const buf = (output.target as BufferTarget).buffer!;
  const ext = useMp4 ? 'mp4' : 'webm';
  return new File([buf], `Sample video.${ext}`, { type: useMp4 ? 'video/mp4' : 'video/webm' });
}

function drawFrame(ctx: CanvasRenderingContext2D, w: number, h: number, t: number, total: number) {
  const scene = Math.floor(t / 3) % 4;
  const hues = [255, 190, 330, 30];
  const hue = hues[scene];
  const g = ctx.createLinearGradient(0, 0, w, h);
  g.addColorStop(0, `hsl(${hue + t * 10}, 70%, 22%)`);
  g.addColorStop(1, `hsl(${hue + 60 + t * 10}, 80%, 45%)`);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);

  // Floating circles
  for (let i = 0; i < 14; i++) {
    const a = i * 1.7 + t * (0.3 + (i % 5) * 0.08);
    const x = w / 2 + Math.cos(a) * w * (0.2 + (i % 4) * 0.07);
    const y = h / 2 + Math.sin(a * 1.3) * h * (0.18 + (i % 3) * 0.08);
    const r = 20 + (i % 6) * 14 + Math.sin(t * 2 + i) * 8;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fillStyle = `hsla(${(hue + i * 25) % 360}, 90%, 70%, 0.35)`;
    ctx.fill();
  }

  // Scene title
  const titles = ['Video Editor', 'Cut. Trim. Merge.', 'Text, filters & transitions', 'Export in seconds'];
  ctx.save();
  ctx.fillStyle = 'rgba(0,0,0,0.25)';
  ctx.fillRect(0, h * 0.42, w, h * 0.16);
  ctx.fillStyle = '#fff';
  ctx.font = `800 ${Math.round(h * 0.085)}px "Inter Variable", system-ui, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(titles[scene], w / 2, h / 2);
  ctx.restore();

  // Timecode and progress bar make it easy to verify cuts.
  ctx.fillStyle = 'rgba(0,0,0,0.45)';
  ctx.fillRect(24, h - 70, 230, 46);
  ctx.fillStyle = '#fff';
  ctx.font = `600 28px "JetBrains Mono", ui-monospace, monospace`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillText(`${t.toFixed(2).padStart(5, '0')} s`, 40, h - 47);
  ctx.fillStyle = 'rgba(255,255,255,0.25)';
  ctx.fillRect(0, h - 8, w, 8);
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, h - 8, (w * t) / total, 8);
  // Frame counter square that flips colour every frame (spots dropped frames).
  ctx.fillStyle = Math.round(t * 30) % 2 ? '#22d3ee' : '#f472b6';
  ctx.fillRect(w - 60, 24, 36, 36);
}
