/// <reference lib="webworker" />
/**
 * The mixer's engine, off the main thread: opens the songs, renders the mix a moment ahead of the
 * speakers and hands it to the audio worklet, and renders exports block by block for the page to
 * encode. Mixing and the limiter run here, so the page stays smooth; the songs are decoded in two
 * decoder workers of their own, so decoding goes on while this one renders.
 */
import type { Block, EngineMessage, EngineRequest, Played } from './protocol';
import { Renderer } from './render';
import { CHUNK, DecoderLink, FileSource, LocalDecoder, RemoteDecoder, ensureRanges, rangesReady, type ChunkDecoder } from './source';
import type { Plan } from './types';

declare const self: DedicatedWorkerGlobalScope;

const post = (m: EngineMessage, transfer: Transferable[] = []) => self.postMessage(m, transfer);
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

// ---------------------------------------------------------------------------
// Files
// ---------------------------------------------------------------------------

const sources = new Map<string, FileSource>();
const lookup = (id: string) => sources.get(id) ?? null;

/** Decoder workers: two, so the two songs of a transition decode side by side. */
const DECODERS = 2;
const links: DecoderLink[] = [];
let nextLink = 0;

function decoderLink(): DecoderLink | null {
  const working = links.filter((l) => !l.broken);
  if (working.length < DECODERS && typeof Worker !== 'undefined') {
    try {
      const link = new DecoderLink(new Worker(new URL('./decoder.worker.ts', import.meta.url), { type: 'module', name: 'mixer-decoder' }));
      links.push(link);
      working.push(link);
    } catch {
      /* no workers here: decode in this one */
    }
  }
  return working.length ? working[nextLink++ % working.length] : null;
}

async function openDecoder(file: Blob): Promise<ChunkDecoder> {
  const link = decoderLink();
  if (link) {
    try {
      return await RemoteDecoder.open(link, file);
    } catch (e) {
      // A file the browser can't read fails here as well, with the same message; a decoder worker
      // that didn't start is left out from now on.
      if (!link.broken) throw e;
    }
  }
  return LocalDecoder.open(file);
}

async function open(id: string, file: Blob) {
  const src = new FileSource(await openDecoder(file));
  const old = sources.get(id);
  sources.set(id, src);
  src.onError = (e) => post({ ev: 'file-error', id, error: message(e) });
  if (old) void old.close();
  return src.info;
}

// ---------------------------------------------------------------------------
// Playback
// ---------------------------------------------------------------------------

/** Frames rendered per step. */
const BLOCK = 2048;
/** Sound queued in the worklet (seconds): enough to ride out a slow moment, short enough that edits are heard soon. */
const QUEUE = 0.3;
/** How far ahead the songs are decoded while playing (seconds). */
const PREFETCH = 8;

let plan: Plan | null = null;
let limiter = false;
let port: MessagePort | null = null;
let renderer: Renderer | null = null;
let playing = false;
let epoch = 0;
let sent = 0;
let played = 0;
let pumping = false;
let buffering = false;
let wake: (() => void) | null = null;

function poke() {
  const w = wake;
  wake = null;
  w?.();
}

const sleep = (ms: number) =>
  new Promise<void>((resolve) => {
    const t = setTimeout(() => {
      wake = null;
      resolve();
    }, ms);
    wake = () => {
      clearTimeout(t);
      resolve();
    };
  });

function setBuffering(on: boolean) {
  if (on === buffering) return;
  buffering = on;
  post({ ev: 'buffering', on });
}

async function pump() {
  if (pumping) return;
  pumping = true;
  try {
    while (playing && renderer && port) {
      const r = renderer;
      if (sent - played >= QUEUE * r.sampleRate) {
        await sleep(40);
        continue;
      }
      const e = epoch;
      const left = r.length - r.position;
      if (left <= 0) {
        post({ ev: 'end', epoch: e, frame: r.position });
        playing = false;
        break;
      }
      const n = Math.min(BLOCK, left);
      const needs = r.needs(n);
      if (!rangesReady(needs, lookup)) {
        // About to run dry: say so (the page shows it) while the decoder catches up.
        if (sent - played < BLOCK * 2) setBuffering(true);
        try {
          await ensureRanges(needs, lookup);
        } catch (err) {
          console.warn('[mixer] decoding failed', err);
        }
        if (e !== epoch || r !== renderer || !playing) continue;
      }
      setBuffering(false);
      const frame = r.position;
      const [L, R] = r.render(n);
      port.postMessage({ epoch: e, frame, L, R } satisfies Block, [L.buffer, R.buffer]);
      sent += n;
      void prefetch();
    }
  } finally {
    pumping = false;
    setBuffering(false);
  }
}

let prefetching = false;

/** Decodes the next seconds in the background, a chunk at a time so playback's own requests get in between. */
async function prefetch() {
  if (prefetching || !renderer) return;
  prefetching = true;
  const r = renderer;
  const e = epoch;
  try {
    const far = PREFETCH * r.sampleRate;
    for (let step = CHUNK; step < far + CHUNK; step += CHUNK) {
      if (e !== epoch || r !== renderer || !playing) break;
      const needs = r.needs(Math.min(step, far));
      if (rangesReady(needs, lookup)) continue;
      await ensureRanges(needs, lookup);
    }
  } catch (err) {
    console.warn('[mixer] decoding ahead failed', err);
  } finally {
    prefetching = false;
  }
}

function onPlayed(p: Played) {
  if (p.epoch !== epoch) return;
  played = p.played;
  poke();
}

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------

interface Job {
  inflight: number;
  canceled: boolean;
  wake: (() => void) | null;
}

const jobs = new Map<number, Job>();
/** Frames per exported block. */
const EXPORT_BLOCK = 1 << 15;
/** Blocks handed to the page and not yet encoded. */
const IN_FLIGHT = 4;
/** Blocks decoded ahead of the one being rendered (the decoders work meanwhile). */
const DECODE_AHEAD = 16;

async function runExport(id: number, p: Plan, withLimiter: boolean, from: number, to: number) {
  const job: Job = { inflight: 0, canceled: false, wake: null };
  jobs.set(id, job);
  try {
    const r = new Renderer(p, lookup, { limiter: withLimiter });
    r.seek(from);
    for (let f = from; f < to && !job.canceled; ) {
      const n = Math.min(EXPORT_BLOCK, to - f);
      await ensureRanges(r.needs(n), lookup);
      if (job.canceled) break;
      const planes = r.render(n);
      post({ ev: 'chunk', job: id, frame: f, planes }, planes.map((x) => x.buffer));
      f += n;
      job.inflight++;
      // Decode the next blocks while this one is encoded and the next one rendered.
      void ensureRanges(r.needs(EXPORT_BLOCK * DECODE_AHEAD), lookup).catch(() => {});
      while (job.inflight >= IN_FLIGHT && !job.canceled) await new Promise<void>((resolve) => (job.wake = resolve));
    }
    if (!job.canceled) post({ ev: 'done', job: id });
  } catch (e) {
    post({ ev: 'failed', job: id, error: message(e) });
  } finally {
    jobs.delete(id);
  }
}

// ---------------------------------------------------------------------------

async function handle(m: EngineRequest): Promise<unknown> {
  switch (m.op) {
    case 'open':
      return open(m.id, m.file);
    case 'close': {
      const src = sources.get(m.id);
      sources.delete(m.id);
      await src?.close();
      return;
    }
    case 'plan':
      plan = m.plan;
      limiter = m.limiter;
      if (renderer) {
        renderer.setOptions({ limiter });
        renderer.setPlan(plan);
        void prefetch();
      }
      return;
    case 'port':
      port = m.port;
      port.onmessage = (e: MessageEvent<Played>) => onPlayed(e.data);
      return;
    case 'play':
      if (!plan) throw new Error('Nothing to play yet.');
      epoch = m.epoch;
      sent = 0;
      played = 0;
      if (!renderer) renderer = new Renderer(plan, lookup, { limiter });
      else {
        renderer.setOptions({ limiter });
        renderer.setPlan(plan);
      }
      renderer.seek(m.frame);
      playing = true;
      poke();
      void pump();
      return;
    case 'stop':
      playing = false;
      epoch++;
      poke();
      return;
    case 'export':
      void runExport(m.job, m.plan, m.limiter, m.from, m.to);
      return;
    case 'ack': {
      const job = jobs.get(m.job);
      if (job) {
        job.inflight--;
        job.wake?.();
        job.wake = null;
      }
      return;
    }
    case 'cancel': {
      const job = jobs.get(m.job);
      if (job) {
        job.canceled = true;
        job.wake?.();
      }
      return;
    }
  }
}

self.onmessage = async (e: MessageEvent<EngineRequest & { call?: number }>) => {
  const { call } = e.data;
  try {
    const value = await handle(e.data);
    if (call) post({ re: call, ok: true, value });
  } catch (err) {
    if (call) post({ re: call, ok: false, error: message(err) });
    else console.warn('[mixer]', err);
  }
};
