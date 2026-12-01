/** MP3 and M4A (AAC) encoding with Mediabunny (WebCodecs, or WebAssembly encoders where missing). */
import { AudioSample, AudioSampleSource, BufferTarget, Output, Quality } from 'mediabunny';
import { FORMAT_MAP, pickAudioCodec } from '@framelumo/media';
import { AUDIO_FORMATS, type AudioFormat } from './audio';

export async function encodeCompressed(data: Float32Array, rate: number, format: Exclude<AudioFormat, 'wav'>, name: string): Promise<File> {
  const info = AUDIO_FORMATS[format];
  const bitrate = format === 'mp3' ? 128_000 : 96_000;
  const codec = await pickAudioCodec(FORMAT_MAP[format].audioCodecs, { numberOfChannels: 1, sampleRate: rate, bitrate });
  if (!codec) throw new Error(`Your browser can't encode ${info.label}. Choose WAV instead.`);
  const target = new BufferTarget();
  const out = new Output({ format: FORMAT_MAP[format].create('memory'), target });
  const source = new AudioSampleSource({ codec, quality: new Quality({ bitrate }) });
  out.addAudioTrack(source);
  await out.start();
  for (let i = 0; i < data.length; i += rate) {
    const sample = new AudioSample({ data: data.slice(i, Math.min(data.length, i + rate)), format: 'f32', numberOfChannels: 1, sampleRate: rate, timestamp: i / rate });
    await source.add(sample);
    sample.close();
  }
  source.close();
  await out.finalize();
  if (!target.buffer) throw new Error('The audio could not be encoded.');
  return new File([target.buffer], `${name}.${info.ext}`, { type: info.type });
}
