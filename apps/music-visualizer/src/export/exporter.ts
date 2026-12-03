// Offline, frame-accurate video export. Frames are rendered one by one at
// exact timestamps (independent of real time), encoded with WebCodecs and
// muxed with mediabunny. Result: smooth 60 fps MP4 (H.264 + AAC) or WebM
// (VP9 + Opus), ready for YouTube.

import {
    AudioBufferSource,
    BufferTarget,
    canEncodeAudio,
    canEncodeVideo,
    CanvasSource,
    EncodedVideoPacketSource,
    Mp4OutputFormat,
    Output,
    Quality,
    StreamTarget,
    WebMOutputFormat,
    type AudioCodec,
    type VideoCodec,
} from 'mediabunny';
import { FeatureExtractor } from '../audio/features';
import { Engine } from '../engine/engine';
import type { Project } from '../project/types';
import { encodeOnLanes, STRETCH_SECONDS } from './lanes';
import { supportsWebCodecs, targetBitrate, type ExportDeps, type ExportProgress, type ExportResult, type ExportSettings } from './settings';

export type { ExportDeps, ExportProgress, ExportResult, ExportSettings } from './settings';

export class ExportCancelled extends Error {
    constructor() {
        super('Export cancelled');
    }
}

let aacRegistered = false;

/** WebAssembly can be switched off by a page's security policy. */
function wasmAllowed(): boolean {
    try {
        return new WebAssembly.Module(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0])) instanceof WebAssembly.Module;
    } catch {
        return false;
    }
}

async function pickCodecs(s: ExportSettings, bitrate: number): Promise<{ video: VideoCodec; audio: AudioCodec }> {
    const vCandidates: VideoCodec[] = s.format === 'mp4' ? ['avc', 'hevc', 'vp9', 'av1'] : ['vp9', 'vp8', 'av1'];
    let video: VideoCodec | null = null;
    for (const c of vCandidates) {
        if (await canEncodeVideo(c, { width: s.width, height: s.height, bitrate })) {
            video = c;
            break;
        }
    }
    if (!video) throw new Error(`This browser cannot encode ${s.width}x${s.height} video in ${s.format.toUpperCase()}. Try a lower resolution or the other format.`);

    const can = async (c: AudioCodec, bitrate: number) => {
        try {
            return await canEncodeAudio(c, { numberOfChannels: 2, sampleRate: 48000, bitrate });
        } catch {
            return false;
        }
    };
    let audio: AudioCodec;
    if (s.format === 'mp4') {
        if (await can('aac', 320_000)) {
            audio = 'aac';
        } else if (wasmAllowed()) {
            // Linux, Firefox, older Safari: no native AAC encoder, use the WASM one.
            if (!aacRegistered) {
                const { registerAacEncoder } = await import('@mediabunny/aac-encoder');
                registerAacEncoder();
                aacRegistered = true;
            }
            audio = 'aac';
        } else if (await can('opus', 256_000)) {
            // WASM blocked (strict page policy): MP4 with Opus audio still plays in browsers and on YouTube.
            audio = 'opus';
        } else {
            throw new Error('This browser cannot encode audio for MP4 here. Choose WebM instead.');
        }
    } else {
        audio = 'opus';
        if (!(await can('opus', 256_000))) throw new Error('This browser cannot encode Opus audio for WebM. Choose MP4 instead.');
    }
    return { video, audio };
}

function sliceAudio(buffer: AudioBuffer, start: number, end: number, fadeOut: number): AudioBuffer {
    const sr = buffer.sampleRate;
    const s0 = Math.max(0, Math.floor(start * sr));
    const s1 = Math.min(buffer.length, Math.ceil(end * sr));
    const len = Math.max(1, s1 - s0);
    const out = new AudioBuffer({ numberOfChannels: Math.min(2, buffer.numberOfChannels) || 1, length: len, sampleRate: sr });
    const fadeInN = s0 > 0 ? Math.min(len, Math.round(0.01 * sr)) : 0;
    const fadeN = Math.min(len, Math.round(Math.max(fadeOut, s1 < buffer.length ? 0.03 : 0) * sr));
    for (let c = 0; c < out.numberOfChannels; c++) {
        const src = buffer.getChannelData(Math.min(c, buffer.numberOfChannels - 1)).subarray(s0, s1);
        const dst = out.getChannelData(c);
        dst.set(src);
        for (let i = 0; i < fadeInN; i++) dst[i] *= i / fadeInN;
        for (let i = 0; i < fadeN; i++) dst[len - 1 - i] *= i / fadeN;
    }
    return out;
}

function audioChunk(full: AudioBuffer, from: number, to: number): AudioBuffer {
    const sr = full.sampleRate;
    const a = Math.min(full.length, Math.round(from * sr));
    const b = Math.min(full.length, Math.round(to * sr));
    const out = new AudioBuffer({ numberOfChannels: full.numberOfChannels, length: Math.max(1, b - a), sampleRate: sr });
    for (let c = 0; c < full.numberOfChannels; c++) out.getChannelData(c).set(full.getChannelData(c).subarray(a, Math.max(a + 1, b)));
    return out;
}

// MessageChannel yields are not throttled like timers in background tabs, so
// an export keeps full speed when the user switches tabs.
const channel = typeof MessageChannel !== 'undefined' ? new MessageChannel() : null;
const yieldToUi = () =>
    new Promise<void>((resolve) => {
        if (!channel) return void setTimeout(resolve, 0);
        channel.port1.onmessage = () => resolve();
        channel.port2.postMessage(0);
    });

type WakeLockLike = { release: () => Promise<void> };
async function requestWakeLock(): Promise<WakeLockLike | null> {
    try {
        const wl = (navigator as unknown as { wakeLock?: { request: (t: 'screen') => Promise<WakeLockLike> } }).wakeLock;
        return wl ? await wl.request('screen') : null;
    } catch {
        return null;
    }
}

/** Seconds between key frames. */
const KEY_FRAME_INTERVAL = 2;

/** WebGL drawn on the processor (no usable graphics card): rendering, not encoding, sets the pace. */
function softwareWebGl(): boolean {
    try {
        const gl = document.createElement('canvas').getContext('webgl2');
        if (!gl) return true;
        const info = gl.getExtension('WEBGL_debug_renderer_info');
        const renderer = String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
        gl.getExtension('WEBGL_lose_context')?.loseContext();
        return /swiftshader|llvmpipe|softpipe|software|basic render/i.test(renderer);
    } catch {
        return true;
    }
}

/**
 * How many encoders make the video side by side (lanes.ts). A software encoder leaves most of the
 * processor idle, so two share the work (three or more add little and keep several cores busy
 * waiting on each other). A hardware encoder is fast on its own (and some allow only a session or
 * two), a short video is not worth it, and without a graphics card rendering is what takes the time.
 */
async function laneCount(s: ExportSettings, codec: VideoCodec, bitrate: number, seconds: number): Promise<number> {
    if (seconds < 4 * STRETCH_SECONDS) return 1;
    if ((navigator.hardwareConcurrency || 1) < 4) return 1;
    const hardware = await canEncodeVideo(codec, { width: s.width, height: s.height, bitrate, hardwareAcceleration: 'prefer-hardware' }).catch(() => true);
    if (hardware || softwareWebGl()) return 1;
    return 2;
}

interface Job {
    project: Project;
    s: ExportSettings;
    deps: ExportDeps;
    onProgress: (p: ExportProgress) => void;
    signal: AbortSignal;
    t0: number;
    fps: number;
    start: number;
    end: number;
    totalFrames: number;
    bitrate: number;
    codecs: { video: VideoCodec; audio: AudioCodec };
}

export async function exportVideo(
    project: Project,
    s: ExportSettings,
    deps: ExportDeps,
    onProgress: (p: ExportProgress) => void,
    signal: AbortSignal,
): Promise<ExportResult> {
    if (!supportsWebCodecs()) throw new Error('WebCodecs is not available in this browser.');
    const t0 = performance.now();
    const fps = s.fps;
    const start = Math.max(0, s.start);
    const end = Math.min(deps.buffer.duration, Math.max(start + 0.5, s.end));
    const totalFrames = Math.max(1, Math.round((end - start) * fps));
    onProgress({ stage: 'preparing', frame: 0, totalFrames, renderFps: 0, etaSeconds: 0, bytes: 0 });

    const bitrate = targetBitrate(s);
    const codecs = await pickCodecs(s, bitrate);
    const lanes = await laneCount(s, codecs.video, bitrate, end - start);
    const wakeLock = await requestWakeLock();
    const baseTitle = document.title;
    const job: Job = { project, s, deps, onProgress, signal, t0, fps, start, end, totalFrames, bitrate, codecs };
    try {
        if (lanes > 1) {
            try {
                return await render(job, lanes);
            } catch (err) {
                if (err instanceof ExportCancelled || signal.aborted) throw err;
                // Not seen in practice: the video is made again on one encoder.
                console.warn('[visualizer] exporting on several encoders failed; exporting on one', err);
                if (s.writable) {
                    try {
                        await s.writable.truncate(0);
                    } catch {
                        throw err;
                    }
                }
            }
        }
        return await render(job, 1);
    } catch (err) {
        if (s.writable) await s.writable.abort().catch(() => undefined);
        throw err;
    } finally {
        document.title = baseTitle;
        void wakeLock?.release().catch(() => undefined);
    }
}

/** Renders, encodes and writes the video, with one encoder or on `lanes` side by side. */
async function render(job: Job, lanes: number): Promise<ExportResult> {
    const { project, s, deps, onProgress, signal, fps, start, end, totalFrames, bitrate, codecs } = job;
    const canvas = document.createElement('canvas');
    canvas.width = s.width;
    canvas.height = s.height;
    const engine = new Engine(canvas, { preserveDrawingBuffer: true, loseContextOnDispose: true, fontWeight: deps.fontWeight, fontsVersion: deps.fontsVersion });
    engine.setSize(s.width, s.height);
    engine.reset(1234);

    let bytes = 0;
    const toDisk = !!s.writable;
    const target = toDisk
        ? new StreamTarget(
              new WritableStream({
                  write: async (chunk) => {
                      bytes = Math.max(bytes, chunk.position + chunk.data.byteLength);
                      await s.writable!.write({ type: 'write', position: chunk.position, data: chunk.data });
                  },
              }),
              { chunked: true },
          )
        : new BufferTarget();
    const format = s.format === 'mp4' ? new Mp4OutputFormat({ fastStart: toDisk ? false : 'in-memory' }) : new WebMOutputFormat();
    const output = new Output({ format, target });

    const videoSource =
        lanes > 1
            ? new EncodedVideoPacketSource(codecs.video)
            : new CanvasSource(canvas, {
                  codec: codecs.video,
                  quality: new Quality({ bitrate }),
                  keyFrameInterval: KEY_FRAME_INTERVAL,
              });
    output.addVideoTrack(videoSource, { frameRate: fps });
    const audioSource = new AudioBufferSource({
        codec: codecs.audio,
        quality: new Quality({ bitrate: codecs.audio === 'aac' ? 320_000 : 256_000 }),
    });
    output.addAudioTrack(audioSource);
    output.setMetadataTags({
        title: project.meta.title || undefined,
        artist: project.meta.artist || undefined,
        comment: 'Made with Framelumo Music Visualizer',
    });

    const audio = sliceAudio(deps.buffer, start, end, s.audioFadeOut);
    let audioDone = 0;
    const AUDIO_STEP = 1;
    /** Adds the audio up to `seconds` (kept about a second ahead of the video in the file). */
    const addAudio = async (seconds: number) => {
        const need = Math.min(end - start, seconds);
        while (audioDone < need - 1e-6) {
            const next = Math.min(end - start, audioDone + AUDIO_STEP);
            await audioSource.add(audioChunk(audio, audioDone, next));
            audioDone = next;
        }
    };
    const fe = new FeatureExtractor({
        channels: Array.from({ length: deps.buffer.numberOfChannels }, (_, i) => deps.buffer.getChannelData(i)),
        sampleRate: deps.buffer.sampleRate,
        duration: deps.buffer.duration,
    });
    fe.setAnalysis(deps.env, deps.interp);
    const dt = 1 / fps;
    const images = deps.images;
    const pv = deps.previewCanvas?.getContext('2d') ?? null;

    const preview = () => {
        if (pv && deps.previewCanvas) pv.drawImage(canvas, 0, 0, deps.previewCanvas.width, deps.previewCanvas.height);
    };
    let renderStart = 0;
    let lastReport = 0;
    /** Progress a few times a second; `frames` are done. */
    const report = async (frames: number) => {
        const now = performance.now();
        if (now - lastReport <= 250 && frames < totalFrames) return;
        lastReport = now;
        const elapsed = (now - renderStart) / 1000;
        const renderFps = frames / Math.max(1e-3, elapsed);
        // With lanes the canvas may show another part of the video now: they preview on their own.
        if (lanes === 1) preview();
        document.title = `${Math.floor((frames / totalFrames) * 100)}% · rendering · Music Visualizer`;
        onProgress({
            stage: 'rendering',
            frame: frames,
            totalFrames,
            renderFps,
            etaSeconds: (totalFrames - frames) / Math.max(0.01, renderFps),
            bytes,
        });
        await yieldToUi();
    };

    try {
        await output.start();
        // pre-roll so particles, trails and smoothing are warmed up at frame 0
        const pre = Math.min(start, 3);
        let frame = 0;
        for (let t = start - pre; t < start - dt / 2; t += dt) {
            const f = fe.compute(t, dt, deps.react);
            const info = { time: t, dt, rangeStart: start, rangeEnd: end, frame: frame++ };
            // On lanes only the state matters here: it is where they start from.
            if (lanes > 1) engine.advance(project, f, info, engine.state);
            else engine.render(project, f, info, images);
        }

        renderStart = performance.now();
        lastReport = renderStart;
        if (videoSource instanceof CanvasSource) {
            for (let i = 0; i < totalFrames; i++) {
                if (signal.aborted) throw new ExportCancelled();
                const t = start + i * dt;
                const f = fe.compute(t, dt, deps.react);
                engine.render(project, f, { time: t, dt, rangeStart: start, rangeEnd: end, frame: frame++ }, images);
                await videoSource.add(i * dt, dt);
                await addAudio((i + 1) * dt + AUDIO_STEP);
                await report(i + 1);
            }
        } else {
            await encodeOnLanes({
                engine,
                canvas,
                project,
                images,
                react: deps.react,
                extractor: fe,
                start,
                end,
                fps,
                totalFrames,
                firstFrame: frame,
                keyFrameInterval: KEY_FRAME_INTERVAL,
                lanes,
                codec: codecs.video,
                bitrate,
                format: s.format,
                out: videoSource,
                onWritten: async (frames) => {
                    await addAudio(frames * dt + AUDIO_STEP);
                    await report(frames);
                },
                onPreview: preview,
                checkCancelled: () => {
                    if (signal.aborted) throw new ExportCancelled();
                },
            });
        }
        await addAudio(end - start);

        onProgress({ stage: 'finalizing', frame: totalFrames, totalFrames, renderFps: 0, etaSeconds: 0, bytes });
        await output.finalize();
        if (toDisk) await s.writable!.close();
        let blob: Blob | null = null;
        if (target instanceof BufferTarget && target.buffer) {
            blob = new Blob([target.buffer], { type: s.format === 'mp4' ? 'video/mp4' : 'video/webm' });
            bytes = blob.size;
        }
        onProgress({ stage: 'done', frame: totalFrames, totalFrames, renderFps: 0, etaSeconds: 0, bytes });
        return {
            blob,
            fileName: s.fileName,
            savedToDisk: toDisk,
            videoCodec: codecs.video,
            audioCodec: codecs.audio,
            bytes,
            seconds: (performance.now() - job.t0) / 1000,
        };
    } catch (err) {
        await output.cancel().catch(() => undefined);
        throw err;
    } finally {
        engine.dispose();
    }
}
