// Dev harness for the video export: times an export of the demo track, describes the file it made
// (packets, key frames, timing) and can hash every frame handed to the encoders and measure the
// picture quality against the frames as rendered. Open /dev/export-bench.html and call, e.g.:
//
//   await bench({ preset: 'mainstage', w: 1920, h: 1080, fps: 60, format: 'mp4', quality: 'high', start: 20, end: 40 })
//   await bench({ ...same, frames: true })   // frames.setSha: must not change when the export is optimised
//   await quality({ ...same })               // PSNR of the last export against the rendered frames
//
// Headless Chrome draws WebGL in software unless it gets a GPU (e.g. --enable-gpu --use-angle=vulkan
// --enable-features=Vulkan), and the export then measures the renderer rather than the encoder.
import { ALL_FORMATS, BlobSource, EncodedPacketSink, Input, VideoSampleSink } from 'mediabunny';
import { computeEnvelopes, DEFAULT_SYNC, interpret, type Envelopes, type Interpretation } from '../src/audio/analysis';
import { decodeAudioFile, monoMix } from '../src/audio/decode';
import { DEFAULT_REACT, FeatureExtractor, type ReactOptions } from '../src/audio/features';
import { Engine } from '../src/engine/engine';
import { exportVideo } from '../src/export/exporter';
import { createDefaultProject, deepMerge } from '../src/project/defaults';
import { ensureFont, fontsVersion, fontWeight } from '../src/project/fonts';
import { applyPreset, PRESETS } from '../src/project/presets';
import type { Project } from '../src/project/types';
import demoUrl from '../src/assets/demo.mp3';

interface BenchOptions {
    preset: string;
    w: number;
    h: number;
    fps: number;
    format: 'mp4' | 'webm';
    quality: 'standard' | 'high' | 'max';
    start: number;
    end: number;
    /** Merged into the preset (e.g. lyrics, an intro). */
    patch?: unknown;
}

let buffer: AudioBuffer;
let env: Envelopes;
let interp: Interpretation;
let last: Blob | null = null;
const images = { background: null, logo: null, watermark: null };

function project(o: BenchOptions): Project {
    const preset = PRESETS.find((x) => x.id === o.preset);
    if (!preset) throw new Error(`no preset ${o.preset}`);
    let p = createDefaultProject();
    p.meta = { artist: 'Bench', title: 'Export' };
    p = applyPreset(p, preset);
    return o.patch ? (deepMerge(p, o.patch) as Project) : p;
}

function react(p: Project): ReactOptions {
    return {
        ...DEFAULT_REACT,
        kickDecay: p.sync.kickDecay,
        spectrumRelease: p.spectrum.release,
        spectrum: { bars: Math.max(8, Math.min(256, Math.round(p.spectrum.bars))), minHz: p.spectrum.minHz, maxHz: p.spectrum.maxHz, gainDb: p.spectrum.gainDb, rangeDb: Math.max(10, p.spectrum.rangeDb), tiltDb: p.spectrum.tiltDb },
    };
}

const hex = (b: ArrayBuffer) => Array.from(new Uint8Array(b), (x) => x.toString(16).padStart(2, '0')).join('');
const sha = async (data: Uint8Array | string) => hex(await crypto.subtle.digest('SHA-256', typeof data === 'string' ? new TextEncoder().encode(data) : data)).slice(0, 16);

/** Packets of each track: counts, key frames, timing and a hash of the data. */
async function describe(blob: Blob, fps: number) {
    const input = new Input({ source: new BlobSource(blob), formats: ALL_FORMATS });
    const out: Record<string, unknown> = {};
    for (const track of [await input.getPrimaryVideoTrack(), await input.getPrimaryAudioTrack()]) {
        if (!track) continue;
        const parts: Uint8Array[] = [];
        const keys: number[] = [];
        let off = 0;
        for await (const pk of new EncodedPacketSink(track).packets()) {
            if (track.type === 'video') {
                if (pk.type === 'key') keys.push(parts.length);
                if (Math.abs(pk.timestamp - parts.length / fps) > 0.5 / fps) off++;
            }
            parts.push(pk.data);
        }
        const all = new Uint8Array(parts.reduce((n, p) => n + p.byteLength, 0));
        parts.reduce((o, p) => (all.set(p, o), o + p.byteLength), 0);
        out[track.type] = { codec: await track.getCodecParameterString(), packets: parts.length, bytes: all.byteLength, keyFrames: keys.length, firstKeys: keys.slice(0, 6).join(','), mistimed: off, sha: await sha(all), duration: await track.computeDuration() };
    }
    input.dispose();
    return out;
}

// Hashes of the frames handed to the encoders: VideoFrames made from a canvas of the export size.
let captured: string[] | null = null;
let captureSize = '';
function fnv(px: Uint8Array): string {
    const u = new Uint32Array(px.buffer, px.byteOffset, px.byteLength >> 2);
    let a = 0x811c9dc5;
    let b = 0x1234567;
    for (let i = 0; i < u.length; i++) {
        a = Math.imul(a ^ u[i], 16777619);
        b = Math.imul(b + u[i], 2246822519) ^ (b >>> 13);
    }
    return (a >>> 0).toString(16).padStart(8, '0') + (b >>> 0).toString(16).padStart(8, '0');
}
(window as unknown as { VideoFrame: unknown }).VideoFrame = new Proxy(VideoFrame, {
    construct(target, args: unknown[]) {
        const src = args[0];
        if (captured && src instanceof HTMLCanvasElement && `${src.width}x${src.height}` === captureSize) {
            const gl = src.getContext('webgl2')!;
            const px = new Uint8Array(src.width * src.height * 4);
            gl.readPixels(0, 0, src.width, src.height, gl.RGBA, gl.UNSIGNED_BYTE, px);
            captured.push(fnv(px));
        }
        return Reflect.construct(target, args);
    },
});

/**
 * Exports the range and describes the result. `frames`: hash every frame handed to an encoder
 * (slow; setSha is the same for any export that encodes the same pictures, in any order).
 * `toDisk`: stream into a file (in the origin's private storage). `abortAfter`: cancel after ms.
 */
async function bench(o: BenchOptions & { frames?: boolean; toDisk?: boolean; abortAfter?: number }) {
    const p = project(o);
    await ensureFont(p.text.font);
    await document.fonts.ready;
    const ac = new AbortController();
    if (o.abortAfter) setTimeout(() => ac.abort(), o.abortAfter);
    let file: FileSystemFileHandle | null = null;
    if (o.toDisk) file = await (await navigator.storage.getDirectory()).getFileHandle(`bench.${o.format}`, { create: true });
    captured = o.frames ? [] : null;
    captureSize = `${o.w}x${o.h}`;
    const t0 = performance.now();
    let renderFps = 0;
    try {
        const res = await exportVideo(
            p,
            { width: o.w, height: o.h, fps: o.fps, format: o.format, quality: o.quality, start: o.start, end: o.end, audioFadeOut: 0, fileName: `bench.${o.format}`, writable: file ? await file.createWritable() : undefined },
            { buffer, env, interp, images, react: react(p), fontWeight, fontsVersion, previewCanvas: null },
            (pr) => void (pr.stage === 'rendering' && (renderFps = pr.renderFps)),
            ac.signal,
        );
        const seconds = (performance.now() - t0) / 1000;
        last = file ? await file.getFile() : res.blob!;
        const frames = captured;
        return {
            seconds,
            fps: Math.round((o.end - o.start) * o.fps) / seconds,
            renderFps,
            bytes: last.size,
            frames: frames && { n: frames.length, distinct: new Set(frames).size, setSha: await sha([...new Set(frames)].sort().join(',')) },
            out: await describe(last, o.fps),
        };
    } catch (e) {
        return { error: String(e), seconds: (performance.now() - t0) / 1000 };
    } finally {
        captured = null;
    }
}

/** PSNR (RGB, dB) of the last export against the frames as rendered, per frame, summarised. */
async function quality(o: BenchOptions) {
    if (!last) throw new Error('run bench() first');
    const p = project(o);
    await ensureFont(p.text.font);
    await document.fonts.ready;
    const canvas = document.createElement('canvas');
    const engine = new Engine(canvas, { preserveDrawingBuffer: true, loseContextOnDispose: true, fontWeight, fontsVersion });
    engine.setSize(o.w, o.h);
    engine.reset(1234);
    const fe = new FeatureExtractor({ channels: Array.from({ length: buffer.numberOfChannels }, (_, i) => buffer.getChannelData(i)), sampleRate: buffer.sampleRate, duration: buffer.duration });
    fe.setAnalysis(env, interp);
    const r = react(p);
    const dt = 1 / o.fps;
    // the exporter's pre-roll
    let frame = 0;
    for (let t = o.start - Math.min(o.start, 3); t < o.start - dt / 2; t += dt) engine.render(p, fe.compute(t, dt, r), { time: t, dt, rangeStart: o.start, rangeEnd: o.end, frame: frame++ }, images);
    const input = new Input({ source: new BlobSource(last), formats: ALL_FORMATS });
    const decoded = new VideoSampleSink((await input.getPrimaryVideoTrack())!).samples();
    const ctx = new OffscreenCanvas(o.w, o.h).getContext('2d', { willReadFrequently: true })!;
    const src = new Uint8Array(o.w * o.h * 4);
    const gl = engine.gl;
    const n = Math.round((o.end - o.start) * o.fps);
    const psnr: number[] = [];
    for (let i = 0; i < n; i++) {
        const t = o.start + i * dt;
        engine.render(p, fe.compute(t, dt, r), { time: t, dt, rangeStart: o.start, rangeEnd: o.end, frame: frame++ }, images);
        gl.readPixels(0, 0, o.w, o.h, gl.RGBA, gl.UNSIGNED_BYTE, src);
        const { value: sample, done } = await decoded.next();
        if (done || !sample) throw new Error(`the file has only ${i} frames`);
        sample.draw(ctx, 0, 0);
        sample.close();
        const dec = ctx.getImageData(0, 0, o.w, o.h).data;
        let se = 0;
        const row = o.w * 4;
        for (let y = 0; y < o.h; y++) {
            const a = y * row;
            const b = (o.h - 1 - y) * row; // readPixels rows go bottom-up
            for (let x = 0; x < row; x += 4) {
                const d0 = dec[a + x] - src[b + x];
                const d1 = dec[a + x + 1] - src[b + x + 1];
                const d2 = dec[a + x + 2] - src[b + x + 2];
                se += d0 * d0 + d1 * d1 + d2 * d2;
            }
        }
        psnr.push(se === 0 ? 99 : 10 * Math.log10((255 * 255 * o.w * o.h * 3) / se));
    }
    await decoded.return(undefined);
    input.dispose();
    engine.dispose();
    const sorted = [...psnr].sort((a, b) => a - b);
    const round = (x: number) => Math.round(x * 1000) / 1000;
    return { frames: n, mean: round(psnr.reduce((a, b) => a + b, 0) / n), min: round(sorted[0]), p5: round(sorted[Math.floor(n * 0.05)]), median: round(sorted[n >> 1]), perFrame: psnr.map(round) };
}

function glInfo(): string {
    const gl = document.createElement('canvas').getContext('webgl2');
    const ext = gl?.getExtension('WEBGL_debug_renderer_info');
    return gl ? String(gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER)) : 'no WebGL2';
}

const log = (m: string) => void ((document.getElementById('log') as HTMLElement).textContent += m + '\n');

(async () => {
    buffer = await decodeAudioFile(await (await fetch(demoUrl)).blob());
    env = computeEnvelopes(monoMix(buffer), buffer.sampleRate);
    interp = interpret(env, DEFAULT_SYNC);
    Object.assign(window, { bench, quality, glInfo, presets: PRESETS.map((x) => x.id), duration: buffer.duration, ready: true });
    log(`ready: demo track ${buffer.duration.toFixed(1)} s, ${interp.bpm} BPM, ${navigator.hardwareConcurrency} threads, ${glInfo()}`);
})().catch((e) => log('ERROR ' + (e as Error).message));
