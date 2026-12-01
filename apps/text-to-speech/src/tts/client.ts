/** Main-thread side of the speech worker: loading models, speaking, and their state for the UI. */
import { useSyncExternalStore } from 'react';
import type { Device, TtsRequest, TtsResponse } from './tts.worker';
import type { Engine, LangId } from './voices';

export type { Device };

export type EnginePhase =
  | { phase: 'idle' }
  | { phase: 'loading' }
  | { phase: 'downloading'; loaded: number; total: number }
  | { phase: 'ready'; device: Device }
  | { phase: 'error'; message: string };

type Phases = Record<Engine, EnginePhase>;

let phases: Phases = { kokoro: { phase: 'idle' }, supertonic: { phase: 'idle' } };
const listeners = new Set<() => void>();
const setPhase = (engine: Engine, p: EnginePhase) => {
  phases = { ...phases, [engine]: p };
  listeners.forEach((l) => l());
};

export function useEnginePhases(): Phases {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => phases,
  );
}

export const getPhases = () => phases;

export interface SpeakResult {
  audio: Float32Array;
  sampleRate: number;
  ms: number;
}

class TtsClient {
  private worker: Worker | null = null;
  private pending = new Map<number, { resolve: (r: SpeakResult) => void; reject: (e: Error) => void }>();
  private loading = new Map<Engine, { promise: Promise<Device>; resolve: (d: Device) => void; reject: (e: Error) => void; preferGpu: boolean }>();
  private nextId = 1;

  private ensure(): Worker {
    if (this.worker) return this.worker;
    const w = new Worker(new URL('./tts.worker.ts', import.meta.url), { type: 'module' });
    w.onmessage = (e: MessageEvent<TtsResponse>) => {
      const m = e.data;
      if (m.type === 'download') setPhase(m.engine, { phase: 'downloading', loaded: m.loaded, total: m.total });
      else if (m.type === 'ready') {
        setPhase(m.engine, { phase: 'ready', device: m.device });
        const l = this.loading.get(m.engine);
        l?.resolve(m.device);
        this.loading.delete(m.engine);
      } else if (m.type === 'audio') {
        this.pending.get(m.id)?.resolve({ audio: m.audio, sampleRate: m.sampleRate, ms: m.ms });
        this.pending.delete(m.id);
      } else if (m.type === 'error') {
        const err = new Error(m.message);
        if (m.id !== undefined) {
          this.pending.get(m.id)?.reject(err);
          this.pending.delete(m.id);
        } else if (m.engine) {
          setPhase(m.engine, { phase: 'error', message: m.message });
          this.loading.get(m.engine)?.reject(err);
          this.loading.delete(m.engine);
        }
      }
    };
    w.onerror = (e) => this.failAll(new Error(e.message || 'The voice engine crashed. The device may be out of memory.'));
    this.worker = w;
    return w;
  }

  private failAll(err: Error) {
    for (const p of this.pending.values()) p.reject(err);
    this.pending.clear();
    for (const [engine, l] of this.loading) {
      l.reject(err);
      setPhase(engine, { phase: 'error', message: err.message });
    }
    this.loading.clear();
    this.worker?.terminate();
    this.worker = null;
    for (const e of ['kokoro', 'supertonic'] as Engine[]) if (phases[e].phase === 'ready') setPhase(e, { phase: 'idle' });
  }

  /** Loads a model (once). Resolves with the device it runs on. */
  load(engine: Engine, preferGpu: boolean): Promise<Device> {
    const p = phases[engine];
    if (p.phase === 'ready' && (preferGpu || p.device === 'wasm')) return Promise.resolve(p.device);
    const existing = this.loading.get(engine);
    if (existing && existing.preferGpu === preferGpu) return existing.promise;
    let resolve!: (d: Device) => void;
    let reject!: (e: Error) => void;
    const promise = new Promise<Device>((res, rej) => {
      resolve = res;
      reject = rej;
    });
    this.loading.set(engine, { promise, resolve, reject, preferGpu });
    setPhase(engine, { phase: 'loading' });
    this.ensure().postMessage({ type: 'load', engine, preferGpu } satisfies TtsRequest);
    return promise;
  }

  speak(req: { engine: Engine; text: string; voice: string; lang: LangId; speed: number; steps: number }): Promise<SpeakResult> {
    const w = this.ensure();
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      w.postMessage({ type: 'speak', id, ...req } satisfies TtsRequest);
    });
  }

  /** Stops whatever is running (the models load again on the next request, from the cache). */
  cancel() {
    this.failAll(new DOMException('Canceled', 'AbortError'));
  }
}

export const tts = new TtsClient();

/** True when a model's weights were downloaded before (Transformers.js keeps them in Cache Storage). */
export async function isEngineCached(repo: string): Promise<boolean> {
  try {
    if (typeof caches === 'undefined') return false;
    const cache = await caches.open('transformers-cache');
    return (await cache.keys()).some((r) => r.url.includes(`/${repo}/`) && /\.onnx(_data)?$/.test(r.url));
  } catch {
    return false;
  }
}
