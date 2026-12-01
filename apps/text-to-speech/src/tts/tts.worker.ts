/// <reference lib="webworker" />
/**
 * Speech synthesis worker: runs the voice models with Transformers.js on this device (WebGPU when
 * available and wanted, WebAssembly otherwise). Only the models and voice files are downloaded
 * (once, then cached); the text never leaves the device.
 *
 * Kokoro reads phonemes: English text is normalised and turned into IPA with eSpeak NG
 * (phonemizer, loaded on first use), then into tokens; the voice is a style vector chosen by the
 * length of the input. Supertonic reads characters wrapped in a language tag.
 * The Kokoro steps follow kokoro-js (Apache-2.0) by Joshua Lochner.
 */
import { AutoTokenizer, env, pipeline, StyleTextToSpeech2Model, Tensor, type PreTrainedTokenizer, type ProgressInfo } from '@huggingface/transformers';
// Bundle the ONNX Runtime binary with the app instead of loading it from a CDN.
import ortMjs from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.mjs?url';
import ortWasm from 'onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url';
import { findGpu, GPU_POWER_PREFERENCE } from '@framelumo/media/gpu';
import { normalizeEnglish } from './text';
import { ENGINES, supertonicLang, type Engine, type LangId } from './voices';

env.allowLocalModels = false;
env.backends.onnx.wasm!.wasmPaths = { mjs: ortMjs, wasm: ortWasm };
// Run on the card findGpu() checks: the fast one on computers with two.
if (env.backends.onnx.webgpu) env.backends.onnx.webgpu.powerPreference = GPU_POWER_PREFERENCE;

export type Device = 'webgpu' | 'wasm';

export type TtsRequest =
  | { type: 'load'; engine: Engine; preferGpu: boolean }
  | { type: 'speak'; id: number; engine: Engine; text: string; voice: string; lang: LangId; speed: number; steps: number }
  | { type: 'dispose'; engine: Engine };

export type TtsResponse =
  | { type: 'download'; engine: Engine; loaded: number; total: number }
  | { type: 'ready'; engine: Engine; device: Device }
  | { type: 'audio'; id: number; audio: Float32Array; sampleRate: number; ms: number }
  | { type: 'error'; id?: number; engine?: Engine; message: string };

const scope = self as unknown as DedicatedWorkerGlobalScope;
const post = (m: TtsResponse, transfer: Transferable[] = []) => scope.postMessage(m, transfer);

async function gpuAvailable(): Promise<boolean> {
  return !!(await findGpu());
}

const progress = (engine: Engine) => (e: ProgressInfo) => {
  if (e.status === 'progress_total') post({ type: 'download', engine, loaded: e.loaded, total: e.total });
};

// ---------------------------------------------------------------------------
// Voice files (cached)
// ---------------------------------------------------------------------------

const voiceCache = new Map<string, Promise<Float32Array>>();

async function fetchVoice(url: string): Promise<Float32Array> {
  let cache: Cache | null = null;
  try {
    cache = await caches.open('framelumo-tts-voices');
    const hit = await cache.match(url);
    if (hit) return new Float32Array(await hit.arrayBuffer());
  } catch {
    cache = null;
  }
  const res = await fetch(url);
  if (!res.ok) throw new Error(`The voice couldn't be downloaded (HTTP ${res.status}).`);
  const buf = await res.arrayBuffer();
  await cache?.put(url, new Response(buf.slice(0), { headers: { 'content-type': 'application/octet-stream' } })).catch(() => {});
  return new Float32Array(buf);
}

function voiceData(engine: Engine, key: string): Promise<Float32Array> {
  const url = `https://huggingface.co/${ENGINES[engine].repo}/resolve/main/voices/${key}.bin`;
  let p = voiceCache.get(url);
  if (!p) {
    p = fetchVoice(url).catch((e) => {
      voiceCache.delete(url);
      throw e;
    });
    voiceCache.set(url, p);
  }
  return p;
}

// ---------------------------------------------------------------------------
// Kokoro
// ---------------------------------------------------------------------------

interface Kokoro {
  model: StyleTextToSpeech2Model;
  tokenizer: PreTrainedTokenizer;
  device: Device;
}

let kokoro: Kokoro | null = null;

async function createKokoro(device: Device): Promise<Kokoro> {
  const { repo, cpu, gpu } = ENGINES.kokoro;
  const [model, tokenizer] = await Promise.all([
    StyleTextToSpeech2Model.from_pretrained(repo, { dtype: (device === 'webgpu' ? gpu.dtype : cpu.dtype) as never, device, progress_callback: progress('kokoro') }),
    AutoTokenizer.from_pretrained(repo, { progress_callback: progress('kokoro') }),
  ]);
  return { model, tokenizer, device };
}

const PUNCT = /(\s*[;:,.!?¡¿—…"«»“”(){}[\]]+\s*)+/g;

/** English text → the phoneme string Kokoro reads (punctuation kept for prosody). */
async function kokoroPhonemes(text: string, british: boolean): Promise<string> {
  const { phonemize } = await import('phonemizer');
  const parts: { text: string; punct: boolean }[] = [];
  let last = 0;
  for (const m of text.matchAll(PUNCT)) {
    if (last < (m.index ?? 0)) parts.push({ text: text.slice(last, m.index), punct: false });
    if (m[0].length) parts.push({ text: m[0], punct: true });
    last = (m.index ?? 0) + m[0].length;
  }
  if (last < text.length) parts.push({ text: text.slice(last), punct: false });
  const lang = british ? 'en' : 'en-us';
  const phon = (await Promise.all(parts.map(async (p) => (p.punct ? p.text : (await phonemize(p.text, lang)).join(' '))))).join('');
  let out = phon
    .replace(/kəkˈoːɹoʊ/g, 'kˈoʊkəɹoʊ')
    .replace(/kəkˈɔːɹəʊ/g, 'kˈəʊkəɹəʊ')
    .replace(/ʲ/g, 'j')
    .replace(/r/g, 'ɹ')
    .replace(/x/g, 'k')
    .replace(/ɬ/g, 'l')
    .replace(/(?<=[a-zɹː])(?=hˈʌndɹɪd)/g, ' ')
    .replace(/ z(?=[;:,.!?¡¿—…"«»“” ]|$)/g, 'z');
  if (!british) out = out.replace(/(?<=nˈaɪn)ti(?!ː)/g, 'di');
  return out.trim();
}

async function speakKokoro(text: string, voice: string, lang: LangId, speed: number): Promise<{ audio: Float32Array; sampleRate: number }> {
  if (!kokoro) throw new Error('The voice model is not loaded.');
  const phonemes = await kokoroPhonemes(normalizeEnglish(text), lang === 'en-gb');
  if (!phonemes) return { audio: new Float32Array(0), sampleRate: ENGINES.kokoro.sampleRate };
  const { input_ids } = kokoro.tokenizer(phonemes, { truncation: true });
  const n = input_ids.dims.at(-1) as number;
  const data = await voiceData('kokoro', voice);
  const offset = 256 * Math.min(Math.max(n - 2, 0), 509);
  const run = async (k: Kokoro) => {
    const { waveform } = await k.model({ input_ids, style: new Tensor('float32', data.slice(offset, offset + 256), [1, 256]), speed: new Tensor('float32', [speed], [1]) });
    return waveform.data as Float32Array;
  };
  let audio: Float32Array;
  try {
    audio = await run(kokoro);
  } catch (e) {
    if (kokoro.device !== 'webgpu') throw e;
    // Some GPUs and drivers fail at run time: carry on with the processor.
    console.warn('[tts] WebGPU failed, retrying with WebAssembly', e);
    await kokoro.model.dispose?.();
    kokoro = await createKokoro('wasm');
    post({ type: 'ready', engine: 'kokoro', device: 'wasm' });
    audio = await run(kokoro);
  }
  return { audio, sampleRate: ENGINES.kokoro.sampleRate };
}

// ---------------------------------------------------------------------------
// Supertonic
// ---------------------------------------------------------------------------

type Synth = ((text: string, opts: Record<string, unknown>) => Promise<{ audio: Float32Array; sampling_rate: number }>) & { dispose?: () => Promise<void> };

let supertonic: { tts: Synth; device: Device } | null = null;

async function createSupertonic(device: Device) {
  const tts = (await pipeline('text-to-speech', ENGINES.supertonic.repo, { device, dtype: 'fp32', progress_callback: progress('supertonic') })) as unknown as Synth;
  return { tts, device };
}

async function speakSupertonic(text: string, voice: string, lang: LangId, speed: number, steps: number): Promise<{ audio: Float32Array; sampleRate: number }> {
  if (!supertonic) throw new Error('The voice model is not loaded.');
  const tag = supertonicLang(lang);
  const prepared = tag === 'en' ? normalizeEnglish(text) : text.trim();
  const style = await voiceData('supertonic', voice);
  const run = async () => {
    // The pipeline reshapes the embeddings, so give it its own copy.
    const out = await supertonic!.tts(`<${tag}>${prepared}</${tag}>`, { speaker_embeddings: style.slice(), num_inference_steps: steps, speed });
    return { audio: out.audio, sampleRate: out.sampling_rate };
  };
  try {
    return await run();
  } catch (e) {
    if (supertonic.device !== 'webgpu') throw e;
    console.warn('[tts] WebGPU failed, retrying with WebAssembly', e);
    await supertonic.tts.dispose?.();
    supertonic = await createSupertonic('wasm');
    post({ type: 'ready', engine: 'supertonic', device: 'wasm' });
    return run();
  }
}

// ---------------------------------------------------------------------------
// Messages
// ---------------------------------------------------------------------------

async function load(engine: Engine, preferGpu: boolean) {
  const current = engine === 'kokoro' ? kokoro : supertonic;
  if (current && (preferGpu || current.device === 'wasm')) {
    post({ type: 'ready', engine, device: current.device });
    return;
  }
  await dispose(engine);
  const devices: Device[] = preferGpu && (await gpuAvailable()) ? ['webgpu', 'wasm'] : ['wasm'];
  for (const device of devices) {
    try {
      if (engine === 'kokoro') kokoro = await createKokoro(device);
      else supertonic = await createSupertonic(device);
      post({ type: 'ready', engine, device });
      return;
    } catch (e) {
      if (device === 'wasm') throw e;
      console.warn(`[tts] ${engine} on WebGPU failed, using WebAssembly`, e);
    }
  }
}

async function dispose(engine: Engine) {
  if (engine === 'kokoro' && kokoro) {
    await kokoro.model.dispose?.().catch(() => {});
    kokoro = null;
  } else if (engine === 'supertonic' && supertonic) {
    await supertonic.tts.dispose?.().catch(() => {});
    supertonic = null;
  }
}

// One request at a time, in order: models aren't re-entrant.
let queue: Promise<void> = Promise.resolve();

scope.onmessage = (e: MessageEvent<TtsRequest>) => {
  const msg = e.data;
  queue = queue.then(async () => {
    try {
      if (msg.type === 'load') await load(msg.engine, msg.preferGpu);
      else if (msg.type === 'dispose') await dispose(msg.engine);
      else {
        const started = performance.now();
        const r = msg.engine === 'kokoro' ? await speakKokoro(msg.text, msg.voice, msg.lang, msg.speed) : await speakSupertonic(msg.text, msg.voice, msg.lang, msg.speed, msg.steps);
        const audio = r.audio instanceof Float32Array ? r.audio : Float32Array.from(r.audio);
        const copy = audio.buffer.byteLength === audio.byteLength ? audio : audio.slice();
        post({ type: 'audio', id: msg.id, audio: copy, sampleRate: r.sampleRate, ms: performance.now() - started }, [copy.buffer]);
      }
    } catch (err) {
      post({ type: 'error', id: msg.type === 'speak' ? msg.id : undefined, engine: msg.engine, message: String((err as Error)?.message ?? err) });
    }
  });
};
