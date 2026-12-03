// Encodes a video on several encoders at once ("lanes"). A browser's software H.264 or VP9
// encoder takes one frame at a time and spends much of it waiting on its own threads, so one
// encoder leaves most of the processor idle; two side by side get through about 1.5 times as many
// frames.
//
// - The video is cut into stretches of a few seconds, each starting on a frame that is a key frame
//   anyway (every keyFrameInterval seconds, as with one encoder). The lanes take turns.
// - Frames carry state from one to the next (particles, trails, smoothing), so a stretch can only
//   start from the exact state at its start. A "scout" works that out ahead of the lanes with
//   Engine.advance, which moves the state on exactly as rendering would but draws only the
//   trails, and hands each lane a copy. Every frame is the one a single pass renders, to the pixel.
// - Each lane's encoder sees its stretches as one steady stream, with key frames where a single
//   encoder makes them. Its packets are put back into frame order and written to the file.
// - The streams are joined only if every encoder describes its stream identically (the same
//   decoder configuration), which is known before anything is written. Otherwise JoinFailed is
//   thrown and the video is made again on one encoder.

import { CanvasSource, Mp4OutputFormat, NullTarget, Output, Quality, WebMOutputFormat, type EncodedPacket, type EncodedVideoPacketSource, type VideoCodec } from 'mediabunny';
import type { FeatureExtractor, ReactOptions } from '../audio/features';
import type { Engine, EngineImages, RenderState } from '../engine/engine';
import type { Project } from '../project/types';

/** Seconds of video per stretch (rounded to whole key frame intervals). */
export const STRETCH_SECONDS = 2;

/**
 * Seconds a lane encodes (and throws away) before its first stretch, so its rate control has
 * settled when the stretch starts, as one encoder's would have (the first lane starts at the start).
 */
export const WARM_UP_SECONDS = 0.5;

/** The encoders' streams can't be joined into one track (never seen); export on one encoder instead. */
export class JoinFailed extends Error {}

export interface Stretch {
    /** First frame (a key frame). */
    start: number;
    /** One past the last frame. */
    end: number;
}

/**
 * Which frames an encoder makes key frames, exactly as mediabunny decides with one encoder: the
 * first frame, then the first frame of every keyFrameInterval seconds of `i * dt`.
 */
export function keyFrameFlags(totalFrames: number, dt: number, keyFrameInterval: number): Uint8Array {
    const key = new Uint8Array(totalFrames);
    let last = -1;
    for (let i = 0; i < totalFrames; i++) {
        const m = Math.floor((i * dt) / keyFrameInterval);
        if (m !== last) key[i] = 1;
        last = m;
    }
    return key;
}

/** Cuts the frames into stretches of about `seconds`, each starting on a key frame. */
export function planStretches(key: Uint8Array, keyFrameInterval: number, seconds = STRETCH_SECONDS): Stretch[] {
    const every = Math.max(1, Math.round(seconds / keyFrameInterval));
    const starts: number[] = [];
    let keys = 0;
    for (let i = 0; i < key.length; i++) if (key[i] && keys++ % every === 0) starts.push(i);
    return starts.map((start, k) => ({ start, end: k + 1 < starts.length ? starts[k + 1] : key.length }));
}

export interface LaneJob {
    engine: Engine;
    canvas: HTMLCanvasElement;
    project: Project;
    images: EngineImages;
    react: ReactOptions;
    /** Feature extractor in the state at the first exported frame (after the pre-roll). */
    extractor: FeatureExtractor;
    /** The engine's own state is the scout's; it must be at the first exported frame too. */
    start: number;
    end: number;
    fps: number;
    totalFrames: number;
    /** Frame number of the first exported frame (the pre-roll counts too). */
    firstFrame: number;
    keyFrameInterval: number;
    lanes: number;
    codec: VideoCodec;
    bitrate: number;
    format: 'mp4' | 'webm';
    /** Where the packets go, in order. */
    out: EncodedVideoPacketSource;
    /** Called after packets went into the file, with the number of frames in it so far. */
    onWritten: (frames: number) => Promise<void>;
    /**
     * Called a few times a second right after a frame of the stretch being written was rendered,
     * while the canvas still shows it (the lanes take turns on the canvas).
     */
    onPreview?: () => void;
    /** Throws when the export was cancelled. */
    checkCancelled: () => void;
}

interface Snapshot {
    state: RenderState;
    fe: FeatureExtractor;
}

interface Pending {
    /** -1 while warming up (the packet is not used). */
    stretch: number;
    frame: number;
    /** The frame's timestamp on the lane's own timeline. */
    local: number;
}

interface Lane {
    output: Output;
    source: CanvasSource;
    /** Stretch being rendered (-1 between stretches), with its state. */
    stretch: number;
    /** The lane's next stretch: lane k renders stretches k, k + lanes, k + 2 * lanes... */
    turn: number;
    snap: Snapshot | null;
    next: number;
    /** Frames handed to this lane's encoder so far (its own timeline). */
    sent: number;
    busy: Promise<void> | null;
    pending: Pending[];
    /** Decoder configuration of its stream, once known. */
    config: string | null;
    finished: boolean;
}

function bytesOf(d: AllowSharedBufferSource): Uint8Array {
    return d instanceof ArrayBuffer || (typeof SharedArrayBuffer !== 'undefined' && d instanceof SharedArrayBuffer) ? new Uint8Array(d) : new Uint8Array((d as ArrayBufferView).buffer, (d as ArrayBufferView).byteOffset, (d as ArrayBufferView).byteLength);
}

function configKey(c: VideoDecoderConfig): string {
    return JSON.stringify([c.codec, c.codedWidth, c.codedHeight, c.colorSpace ?? null, c.description ? Array.from(bytesOf(c.description)) : null]);
}

// MessageChannel yields are not throttled like timers in background tabs.
const channel = typeof MessageChannel !== 'undefined' ? new MessageChannel() : null;
const yieldTask = () =>
    new Promise<void>((resolve) => {
        if (!channel) return void setTimeout(resolve, 0);
        channel.port1.onmessage = () => resolve();
        channel.port2.postMessage(0);
    });

/** Renders and encodes the whole range on job.lanes encoders and writes the packets to job.out in order. */
export async function encodeOnLanes(job: LaneJob): Promise<void> {
    const { engine, project, totalFrames } = job;
    const dt = 1 / job.fps;
    const key = keyFrameFlags(totalFrames, dt, job.keyFrameInterval);
    const stretches = planStretches(key, job.keyFrameInterval);
    // Where each lane starts rendering a stretch: the first stretch of every lane but the first a
    // little early, to warm its encoder up.
    const warm = Math.round(WARM_UP_SECONDS * job.fps);
    const from = stretches.map((st, j) => (j > 0 && j < job.lanes ? Math.max(stretches[j - 1].start + 1, st.start - warm) : st.start));
    const trails = project.fx.trails > 0.001;
    const info = (i: number) => ({ time: job.start + i * dt, dt, rangeStart: job.start, rangeEnd: job.end, frame: job.firstFrame + i });

    // Packets waiting for the stretches before theirs, per stretch.
    const waiting: EncodedPacket[][] = stretches.map(() => []);
    let firstMeta: EncodedVideoChunkMetadata | undefined;
    let reference: string | null = null;
    let failure: unknown = null;
    // Something happened (a packet came, an encoder took a frame, an error): the loop looks again.
    let woken = false;
    let wake: (() => void) | null = null;
    const nudge = () => {
        woken = true;
        const w = wake;
        wake = null;
        w?.();
    };
    const fail = (e: unknown) => {
        failure ??= e;
        nudge();
    };

    const lanes: Lane[] = [];
    try {
        for (let k = 0; k < job.lanes; k++) {
            // A throwaway output: the lane's encoder runs inside it, its packets are taken from here.
            const output = new Output({ format: job.format === 'mp4' ? new Mp4OutputFormat({ fastStart: 'fragmented' }) : new WebMOutputFormat(), target: new NullTarget() });
            const lane: Lane = { output, source: null as unknown as CanvasSource, stretch: -1, turn: k, snap: null, next: 0, sent: 0, busy: null, pending: [], config: null, finished: false };
            lane.source = new CanvasSource(job.canvas, {
                codec: job.codec,
                quality: new Quality({ bitrate: job.bitrate }),
                keyFrameInterval: job.keyFrameInterval,
                onEncodedPacket: (packet, meta) => {
                    const p = lane.pending.shift();
                    // One packet per frame, in order (no frames are dropped or reordered).
                    if (!p || Math.abs(packet.timestamp - p.local) > dt / 4) return fail(new JoinFailed('A video encoder skipped or reordered frames.'));
                    if (meta?.decoderConfig) {
                        const k = configKey(meta.decoderConfig);
                        reference ??= k;
                        if (k !== reference) return fail(new JoinFailed('The video encoders made streams with different settings.'));
                        if (p.stretch === 0 && p.frame === 0) firstMeta = meta;
                    }
                    if (lane.config === null) {
                        if (!meta?.decoderConfig) return fail(new JoinFailed('A video encoder did not describe its stream.'));
                        lane.config = reference;
                    }
                    if (p.stretch >= 0) waiting[p.stretch].push(packet.clone({ timestamp: p.frame * dt, duration: dt }));
                    nudge();
                },
            });
            output.addVideoTrack(lane.source, { frameRate: job.fps });
            await output.start();
            lanes.push(lane);
        }

        // The scout: the engine's own state and the given extractor, at frame `scoutAt`.
        const scout: Snapshot = { state: engine.state, fe: job.extractor };
        let scoutAt = 0;
        const ready = new Map<number, Snapshot>();
        let nextSnap = 0;
        const spare: RenderState[] = [];
        /** Moves the scout on for up to `ms` milliseconds; true if it did anything. */
        const scoutAhead = (ms: number): boolean => {
            const until = performance.now() + ms;
            let did = false;
            // A start waiting for each lane is enough: the scout is much faster than rendering.
            while (nextSnap < stretches.length && ready.size < job.lanes && performance.now() < until) {
                did = true;
                if (scoutAt === from[nextSnap]) {
                    const state = spare.pop() ?? engine.createState();
                    engine.copyState(scout.state, state, trails);
                    ready.set(nextSnap++, { state, fe: scout.fe.clone() });
                    continue;
                }
                const fi = info(scoutAt);
                engine.advance(project, scout.fe.compute(fi.time, dt, job.react), fi, scout.state);
                scoutAt++;
            }
            return did;
        };

        let lastPreview = 0;
        let head = 0; // first stretch not completely in the file
        let headWritten = 0;
        let written = 0;

        /** Renders the lane's next frame and gives it to its encoder; false if it can't now. */
        const feed = (lane: Lane): boolean => {
            if (lane.busy || lane.finished) return false;
            if (lane.stretch < 0) {
                if (lane.turn >= stretches.length) {
                    // Nothing left for this lane: let its encoder finish (the last packets come out).
                    lane.finished = true;
                    lane.source.close();
                    lane.busy = lane.output.finalize().then(() => {
                        lane.busy = null;
                        nudge();
                    }, fail);
                    return true;
                }
                // Don't run too far ahead of what is in the file (its packets wait in memory).
                if (lane.turn > head + job.lanes) return false;
                const snap = ready.get(lane.turn);
                if (!snap) return false;
                ready.delete(lane.turn);
                lane.stretch = lane.turn;
                lane.turn += job.lanes;
                lane.snap = snap;
                lane.next = from[lane.stretch];
            }
            const i = lane.next;
            const snap = lane.snap!;
            const fi = info(i);
            engine.render(project, snap.fe.compute(fi.time, dt, job.react), fi, job.images, snap.state);
            if (job.onPreview && lane.stretch === head && performance.now() - lastPreview > 250) {
                lastPreview = performance.now();
                job.onPreview();
            }
            const local = lane.sent * dt;
            lane.pending.push({ stretch: i < stretches[lane.stretch].start ? -1 : lane.stretch, frame: i, local });
            const added = lane.source.add(local, dt, { keyFrame: key[i] === 1 });
            lane.sent++;
            lane.next++;
            if (lane.next >= stretches[lane.stretch].end) {
                spare.push(snap.state);
                lane.snap = null;
                lane.stretch = -1;
            }
            lane.busy = added.then(() => {
                lane.busy = null;
                nudge();
            }, fail);
            return true;
        };

        /** Writes the packets that are next in frame order. */
        const write = async () => {
            // Nothing goes into the file before every lane's stream is known to match (each lane has
            // a stretch, and the first one of each only waits for the scout).
            if (lanes.some((l, k) => l.config === null && k < stretches.length)) return;
            const before = written;
            while (head < stretches.length) {
                const list = waiting[head];
                while (headWritten < list.length) {
                    await job.out.add(list[headWritten], written === 0 ? firstMeta : undefined);
                    headWritten++;
                    written++;
                }
                if (headWritten < stretches[head].end - stretches[head].start) break;
                waiting[head] = [];
                head++;
                headWritten = 0;
            }
            if (written > before) await job.onWritten(written);
        };

        for (;;) {
            woken = false;
            job.checkCancelled();
            if (failure) throw failure;
            let fed = false;
            for (const lane of lanes) fed = feed(lane) || fed;
            await write();
            if (failure) throw failure;
            if (head >= stretches.length && lanes.every((l) => l.finished && !l.busy)) break;
            // The scout keeps ahead: a little each round, more while the encoders are full.
            const scouted = scoutAhead(fed ? 1 : 3);
            if (fed) {
                // Let the encoders take the frames (and hand back packets) before the next round.
                await yieldTask();
                continue;
            }
            if (scouted) continue;
            if (!woken) await new Promise<void>((resolve) => (wake = resolve));
        }
        if (written !== totalFrames) throw new JoinFailed(`Expected ${totalFrames} frames, got ${written}.`);
    } finally {
        for (const l of lanes) if (!l.finished || l.busy) await l.output.cancel().catch(() => undefined);
    }
}
