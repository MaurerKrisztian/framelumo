/// <reference lib="webworker" />
/** Analyses one song at a time: decodes it front to back and works out tempo, beats, key, loudness and the waveform. */
import { AudioSampleSink } from 'mediabunny';
import { Analyzer } from './analysis';
import type { AnalysisMessage, AnalysisRequest } from './protocol';
import { Placer, openAudio } from './source';

declare const self: DedicatedWorkerGlobalScope;

const post = (m: AnalysisMessage, transfer: Transferable[] = []) => self.postMessage(m, transfer);

async function analyse({ id, file }: AnalysisRequest) {
  const audio = await openAudio(file);
  try {
    const { sampleRate, channels } = audio;
    const analyzer = new Analyzer(sampleRate, channels);
    const placer = new Placer(sampleRate, audio.first);
    const total = Math.max(1, audio.duration);
    let reported = 0;
    for await (const s of new AudioSampleSink(audio.track).samples(audio.first)) {
      try {
        for (const { planes } of placer.place(s, channels)) analyzer.push(planes);
      } finally {
        s.close();
      }
      if (analyzer.seconds - reported > 2) {
        reported = analyzer.seconds;
        post({ id, progress: Math.min(0.99, reported / total) });
      }
    }
    const analysis = analyzer.finish();
    try {
      const tags = await audio.input.getMetadataTags();
      const clean = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, 200) : undefined);
      analysis.tags = { title: clean(tags.title), artist: clean(tags.artist), album: clean(tags.album) };
    } catch {
      /* no tags */
    }
    const w = analysis.wave;
    post({ id, analysis, info: { sampleRate, channels, duration: analysis.duration, frames: Math.round(analysis.duration * sampleRate), codec: audio.codec } }, [w.amp.buffer, w.low.buffer, w.mid.buffer, w.high.buffer]);
  } finally {
    audio.input.dispose();
  }
}

self.onmessage = async (e: MessageEvent<AnalysisRequest>) => {
  try {
    await analyse(e.data);
  } catch (err) {
    post({ id: e.data.id, error: err instanceof Error ? err.message : String(err) });
  }
};
