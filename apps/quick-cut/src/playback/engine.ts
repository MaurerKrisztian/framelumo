/**
 * Real-time preview engine.
 *
 * - The AudioContext clock is the master clock while playing (keeps A/V in sync).
 * - Each visible video clip gets a streaming reader (WebCodecs decoder) that pre-decodes a few
 *   frames ahead and drops late frames; upcoming clips are pre-rolled before their cut.
 * - While paused, exact frames are fetched on demand with request coalescing (scrubbing).
 * - Frames are composited on the GPU by the WebGL2 compositor.
 */
import type { VideoSample, VideoSampleSink } from 'mediabunny';
import { buildAudioSegments, buildScene, clipSourceTime, clipVisibleRange, type SceneLayer } from '../core/scene';
import { projectDuration, trackClips } from '../core/timeline';
import type { Project } from '../core/types';
import { media, videoTs } from '../media/media-manager';
import type { ICompositor, LayerRect } from '../render/compositor';
import { createCompositor } from '../render/create';
import { setFontLoadedCallback } from '../render/text-render';
import { getProject, useEditor, usePlayhead } from '../state/store';
import { AudioEngine } from './audio-engine';

const PREROLL = 1.2;
const compositorByCanvas = new WeakMap<HTMLCanvasElement, ICompositor>();
const FRAME_EPS = 1e-4;

/** Streams frames of one clip during playback. */
class VideoReader {
  private it: AsyncGenerator<VideoSample, void, unknown>;
  private queue: VideoSample[] = [];
  private current: VideoSample | null = null;
  private pumping = false;
  private ended = false;
  private disposed = false;
  private lastTs = -Infinity;
  private lastWall = 0;
  /** Source seconds per wall-clock second (the clip speed while playing). */
  rate = 1;

  constructor(
    sink: VideoSampleSink,
    readonly assetId: string,
    readonly startTs: number,
    private onFrame: () => void,
  ) {
    this.it = sink.samples(startTs);
    void this.pump();
  }

  private async pump() {
    if (this.pumping || this.ended || this.disposed) return;
    this.pumping = true;
    try {
      while (!this.disposed && this.queue.length < 2) {
        const r = await this.it.next();
        if (this.disposed) {
          r.value?.close();
          break;
        }
        if (r.done || !r.value) {
          this.ended = true;
          break;
        }
        this.queue.push(r.value);
        // Drop frames that are already in the past so a slow decoder catches up. The target time is
        // extrapolated from the wall clock so catching up doesn't depend on how often we draw.
        const target = this.target();
        while (this.queue.length >= 2 && this.queue[1].timestamp <= target + FRAME_EPS) {
          this.queue.shift()!.close();
        }
        if (this.current === null) this.onFrame();
      }
    } catch (e) {
      if (!this.disposed) console.warn('[playback] decoder error', e);
      this.ended = true;
    } finally {
      this.pumping = false;
    }
  }

  private target(): number {
    if (!isFinite(this.lastTs)) return this.lastTs;
    return this.lastTs + Math.max(0, (performance.now() - this.lastWall) / 1000) * this.rate;
  }

  frameAt(ts: number): VideoSample | null {
    this.lastTs = ts;
    this.lastWall = performance.now();
    while (this.queue.length && this.queue[0].timestamp <= ts + FRAME_EPS) {
      this.current?.close();
      this.current = this.queue.shift()!;
    }
    if (!this.pumping && !this.ended) void this.pump();
    return this.current;
  }

  /** Whether the reader can't serve `ts` efficiently and should be recreated. */
  needsRestart(ts: number): boolean {
    if (ts < this.startTs - 0.04) return true;
    if (this.current && ts < this.current.timestamp - 0.2) return true;
    const newest = this.queue.length ? this.queue[this.queue.length - 1].timestamp : (this.current?.timestamp ?? this.startTs);
    if (ts > newest + 2.5) return true;
    return false;
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    void this.it.return(undefined);
    this.current?.close();
    this.current = null;
    for (const s of this.queue) s.close();
    this.queue = [];
  }
}

/** Holds the frame shown for a clip while paused. */
interface StillSlot {
  assetId: string;
  sample: VideoSample | null;
  wanted: number;
  inflight: boolean;
}

function covers(s: VideoSample, ts: number): boolean {
  return s.timestamp <= ts + FRAME_EPS && ts < s.timestamp + Math.max(s.duration, 1 / 240) - FRAME_EPS;
}

export class PlaybackEngine {
  private compositor: ICompositor | null = null;
  private canvas: HTMLCanvasElement | null = null;
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private audio: AudioEngine | null = null;
  private readers = new Map<string, VideoReader>();
  private stills = new Map<string, StillSlot>();
  private raf = 0;
  private renderQueued = false;
  private playing = false;
  private startTimeline = 0;
  private startCtx = 0;
  /** Used when the browser keeps the AudioContext suspended (no user gesture yet). */
  private wallClock = false;
  private startWall = 0;
  private lastProject: Project | null = null;
  private rectListeners = new Set<(rects: LayerRect[]) => void>();
  private renderScale = 1;
  private loopRange: { start: number; end: number } | null = null;
  error: string | null = null;

  constructor() {
    useEditor.subscribe((s, prev) => {
      if (s.project !== prev.project) this.onProjectChange(s.project);
      if (s.previewTime !== prev.previewTime) this.requestRender();
    });
    usePlayhead.subscribe((s, prev) => {
      if (s.volume !== prev.volume && this.master) this.master.gain.value = s.volume;
    });
    media.subscribe(() => this.requestRender());
    setFontLoadedCallback(() => this.requestRender());
  }

  attach(canvas: HTMLCanvasElement) {
    if (this.canvas === canvas && this.compositor) return;
    this.detach();
    this.canvas = canvas;
    try {
      // A canvas keeps its context for life, so reuse the compositor if this canvas was seen before
      // (React may unmount/remount the preview, e.g. StrictMode in development).
      let comp = compositorByCanvas.get(canvas);
      if (!comp) {
        comp = createCompositor(canvas);
        compositorByCanvas.set(canvas, comp);
      }
      this.compositor = comp;
      this.error = null;
    } catch (e) {
      this.error = (e as Error).message;
      this.compositor = null;
    }
    this.requestRender();
  }

  detach() {
    // Don't dispose: the canvas' GL context can't be recreated once lost.
    this.compositor = null;
    this.canvas = null;
  }

  /** Output size of the preview canvas in pixels. */
  setOutputSize(w: number, h: number) {
    if (!this.compositor) return;
    const p = getProject();
    this.renderScale = w / p.width;
    this.compositor.setSize(w, h);
    this.requestRender();
  }

  onRects(fn: (rects: LayerRect[]) => void): () => void {
    this.rectListeners.add(fn);
    return () => this.rectListeners.delete(fn);
  }

  get rects(): LayerRect[] {
    return this.compositor?.lastRects ?? [];
  }

  get isPlaying() {
    return this.playing;
  }

  private onProjectChange(p: Project) {
    // Release stills of removed clips.
    for (const [id, slot] of this.stills) {
      if (!p.clips[id]) {
        slot.sample?.close();
        this.stills.delete(id);
        this.compositor?.releaseClip(id);
      }
    }
    if (this.playing && this.audio) {
      this.audio.setSegments(buildAudioSegments(p));
      // Only resync audio when something audible changed.
      if (this.lastProject && audioSignature(this.lastProject) !== audioSignature(p)) this.audio.resync(this.currentTime());
    }
    this.lastProject = p;
    this.requestRender();
  }

  // -------------------------------------------------------------------------
  // Transport
  // -------------------------------------------------------------------------

  private ensureAudio(): AudioContext {
    if (!this.ctx) {
      this.ctx = new AudioContext({ latencyHint: 'interactive' });
      this.master = this.ctx.createGain();
      this.master.gain.value = usePlayhead.getState().volume;
      this.master.connect(this.ctx.destination);
      this.audio = new AudioEngine(this.ctx, this.master);
    }
    return this.ctx;
  }

  private currentTime(): number {
    if (!this.playing || !this.ctx) return usePlayhead.getState().time;
    if (this.wallClock) return this.startTimeline + Math.max(0, (performance.now() - this.startWall) / 1000);
    const latency = (this.ctx.outputLatency || this.ctx.baseLatency || 0) as number;
    return this.startTimeline + Math.max(0, this.ctx.currentTime - this.startCtx - latency);
  }

  async play() {
    if (this.playing) return;
    const p = getProject();
    const dur = projectDuration(p);
    if (dur <= 0) return;
    const ctx = this.ensureAudio();
    if (ctx.state !== 'running') await ctx.resume().catch(() => {});
    const range = useEditor.getState().range;
    const loop = usePlayhead.getState().loop;
    this.loopRange = loop && range && range.end - range.start > 0.05 ? range : null;
    let t = usePlayhead.getState().time;
    const end = this.loopRange ? this.loopRange.end : dur;
    if (t >= end - 0.02) t = this.loopRange ? this.loopRange.start : 0;
    this.startPlayback(t);
  }

  private startPlayback(t: number) {
    const ctx = this.ctx!;
    this.playing = true;
    this.startTimeline = t;
    this.startCtx = ctx.currentTime + 0.06;
    this.wallClock = ctx.state !== 'running';
    this.startWall = performance.now() + 60;
    usePlayhead.getState().set({ playing: true, time: t });
    useEditor.getState().set({ previewTime: null });
    const p = getProject();
    this.audio!.setSegments(buildAudioSegments(p));
    this.audio!.start(
      t,
      (tl) => this.startCtx + (tl - this.startTimeline),
      () => this.currentTime(),
    );
    cancelAnimationFrame(this.raf);
    this.raf = requestAnimationFrame(this.tick);
  }

  pause() {
    if (!this.playing) return;
    const t = this.currentTime();
    this.playing = false;
    cancelAnimationFrame(this.raf);
    this.audio?.stopAll();
    // Keep the last frames as stills so the viewer doesn't flash.
    for (const [id, r] of this.readers) {
      const frame = r.frameAt(-Infinity);
      const slot = this.stills.get(id);
      if (frame) {
        slot?.sample?.close();
        this.stills.set(id, { assetId: r.assetId, sample: frame.clone(), wanted: frame.timestamp, inflight: false });
      }
      r.dispose();
    }
    this.readers.clear();
    usePlayhead.getState().set({ playing: false, time: t });
    this.requestRender();
  }

  toggle() {
    if (this.playing) this.pause();
    else void this.play();
  }

  seek(t: number) {
    const dur = projectDuration(getProject());
    t = Math.max(0, Math.min(t, Math.max(dur, 0)));
    if (this.playing) {
      this.audio?.stopAll();
      for (const r of this.readers.values()) r.dispose();
      this.readers.clear();
      this.startPlayback(t);
    } else {
      usePlayhead.getState().set({ time: t });
      this.requestRender();
    }
  }

  stepFrames(n: number) {
    const p = getProject();
    const fps = p.fps || 30;
    const t = usePlayhead.getState().time;
    const frame = Math.round(t * fps) + n;
    if (this.playing) this.pause();
    this.seek(frame / fps);
  }

  // -------------------------------------------------------------------------
  // Rendering
  // -------------------------------------------------------------------------

  requestRender() {
    if (this.playing || this.renderQueued) return;
    this.renderQueued = true;
    requestAnimationFrame(() => {
      this.renderQueued = false;
      if (!this.playing) this.renderPaused();
    });
  }

  private tick = () => {
    if (!this.playing) return;
    const p = getProject();
    const dur = projectDuration(p);
    let t = this.currentTime();
    const end = this.loopRange ? this.loopRange.end : dur;
    if (t >= end) {
      if (usePlayhead.getState().loop) {
        const start = this.loopRange ? this.loopRange.start : 0;
        this.audio?.stopAll();
        for (const r of this.readers.values()) r.dispose();
        this.readers.clear();
        this.startPlayback(start);
        return;
      }
      this.pause();
      usePlayhead.getState().set({ time: Math.min(end, dur) });
      this.requestRender();
      return;
    }
    usePlayhead.getState().set({ time: t });
    this.audio?.update(t);
    this.renderAt(p, t, true);
    this.prerollUpcoming(p, t);
    this.raf = requestAnimationFrame(this.tick);
  };

  private prerollUpcoming(p: Project, t: number) {
    for (const track of p.tracks) {
      if (track.kind !== 'video' || track.hidden) continue;
      for (const c of trackClips(p, track.id)) {
        if (c.type !== 'video' || !c.assetId || this.readers.has(c.id)) continue;
        const [vs] = clipVisibleRange(p, c);
        if (vs <= t || vs > t + PREROLL) continue;
        const a = media.get(c.assetId);
        if (!a?.videoSink) continue;
        const srcT = videoTs(a, Math.max(0, clipSourceTime(c, vs)));
        this.readers.set(c.id, new VideoReader(a.videoSink, c.assetId, srcT, () => {}));
      }
    }
  }

  private renderAt(p: Project, t: number, playing: boolean) {
    const comp = this.compositor;
    if (!comp) return;
    const layers = buildScene(p, t);
    const visible = new Set<string>();
    const frames = new Map<string, VideoSample | null>();
    for (const layer of layers) {
      if (layer.kind !== 'video' || !layer.assetId) continue;
      visible.add(layer.clip.id);
      frames.set(layer.clip.id, playing ? this.playingFrame(layer) : this.pausedFrame(layer));
    }
    if (playing) {
      // Dispose readers for clips that are neither visible nor pre-rolling.
      for (const [id, r] of this.readers) {
        if (visible.has(id)) continue;
        const c = p.clips[id];
        const keep = c && c.type === 'video' && (() => {
          const [vs, ve] = clipVisibleRange(p, c);
          return vs > t && vs <= t + PREROLL + 0.2 && ve > t;
        })();
        if (!keep) {
          r.dispose();
          this.readers.delete(id);
        }
      }
    }
    // Paused: drop stills that are not visible anymore.
    for (const [id, slot] of this.stills) {
      if (!visible.has(id) && !slot.inflight) {
        slot.sample?.close();
        this.stills.delete(id);
      }
    }
    const rects = comp.render({
      layers,
      projectWidth: p.width,
      projectHeight: p.height,
      background: p.background,
      time: t,
      getVideoFrame: (layer) => frames.get(layer.clip.id) ?? null,
      getImage: (assetId) => media.get(assetId)?.image ?? null,
    });
    for (const l of this.rectListeners) l(rects);
  }

  private playingFrame(layer: SceneLayer): VideoSample | null {
    const a = media.get(layer.assetId);
    if (!a?.videoSink) return null;
    const ts = videoTs(a, layer.sourceTime);
    let r = this.readers.get(layer.clip.id);
    if (r && (r.assetId !== layer.assetId || r.needsRestart(ts))) {
      r.dispose();
      r = undefined;
    }
    if (!r) {
      r = new VideoReader(a.videoSink, layer.assetId!, ts, () => {});
      this.readers.set(layer.clip.id, r);
    }
    r.rate = layer.clip.speed;
    const frame = r.frameAt(ts);
    if (frame) {
      const still = this.stills.get(layer.clip.id);
      if (still) {
        still.sample?.close();
        this.stills.delete(layer.clip.id);
      }
      return frame;
    }
    // Fall back to the paused frame while the decoder spins up.
    return this.stills.get(layer.clip.id)?.sample ?? null;
  }

  private pausedFrame(layer: SceneLayer): VideoSample | null {
    const a = media.get(layer.assetId);
    if (!a?.videoSink) return null;
    const ts = videoTs(a, layer.sourceTime);
    let slot = this.stills.get(layer.clip.id);
    if (!slot || slot.assetId !== layer.assetId) {
      slot?.sample?.close();
      slot = { assetId: layer.assetId!, sample: null, wanted: ts, inflight: false };
      this.stills.set(layer.clip.id, slot);
    }
    slot.wanted = ts;
    if (!(slot.sample && covers(slot.sample, ts)) && !slot.inflight) this.fetchStill(layer.clip.id, slot, a.videoSink);
    return slot.sample;
  }

  private fetchStill(clipId: string, slot: StillSlot, sink: VideoSampleSink) {
    slot.inflight = true;
    const target = slot.wanted;
    sink
      .getSample(target)
      .then((sample) => {
        slot.inflight = false;
        if (this.stills.get(clipId) !== slot) {
          sample?.close();
          return;
        }
        if (sample) {
          slot.sample?.close();
          slot.sample = sample;
        }
        if (!(slot.sample && covers(slot.sample, slot.wanted)) && Math.abs(slot.wanted - target) > FRAME_EPS) {
          this.fetchStill(clipId, slot, sink);
        }
        this.requestRender();
      })
      .catch((e) => {
        slot.inflight = false;
        console.warn('[playback] frame fetch failed', e);
      });
  }

  private renderPaused() {
    const p = getProject();
    const s = useEditor.getState();
    const t = s.previewTime ?? usePlayhead.getState().time;
    this.renderAt(p, t, false);
  }

  /** Renders the current frame at full project resolution to a PNG blob. */
  async snapshot(): Promise<Blob | null> {
    const p = getProject();
    const t = usePlayhead.getState().time;
    const canvas = document.createElement('canvas');
    canvas.width = p.width;
    canvas.height = p.height;
    const comp = createCompositor(canvas, { preserveDrawingBuffer: true });
    try {
      const layers = buildScene(p, t);
      const frames = new Map<string, VideoSample | null>();
      for (const layer of layers) {
        if (layer.kind !== 'video' || !layer.assetId) continue;
        const a = media.get(layer.assetId);
        if (!a?.videoSink) continue;
        frames.set(layer.clip.id, await a.videoSink.getSample(videoTs(a, layer.sourceTime)));
      }
      comp.render({
        layers,
        projectWidth: p.width,
        projectHeight: p.height,
        background: p.background,
        time: t,
        getVideoFrame: (l) => frames.get(l.clip.id) ?? null,
        getImage: (id) => media.get(id)?.image ?? null,
      });
      const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, 'image/png'));
      for (const f of frames.values()) f?.close();
      return blob;
    } finally {
      comp.dispose();
    }
  }

  get scale() {
    return this.renderScale;
  }

  /** 'webgl2' (GPU) or 'canvas2d' (compatibility fallback). */
  get backend(): 'webgl2' | 'canvas2d' | null {
    return this.compositor?.backend ?? null;
  }
}

/** Cheap signature of everything that influences audio, to avoid resyncing on visual-only edits. */
function audioSignature(p: Project): string {
  let s = '';
  for (const t of p.tracks) s += `${t.id}${t.muted ? 1 : 0}${t.kind};`;
  for (const id in p.clips) {
    const c = p.clips[id];
    if (c.type !== 'video' && c.type !== 'audio') continue;
    s += `${id}:${c.trackId}:${c.start}:${c.duration}:${c.in}:${c.speed}:${c.volume}:${c.muted ? 1 : 0}:${c.fadeIn}:${c.fadeOut}:${c.transitionIn?.type ?? ''}${c.transitionIn?.duration ?? ''}:${JSON.stringify(c.keyframes.volume ?? null)};`;
  }
  return s;
}

export const engine = new PlaybackEngine();
