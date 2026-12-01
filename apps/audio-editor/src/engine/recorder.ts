/**
 * Microphone recording as raw samples (no lossy encoding): an AudioWorklet copies what the
 * microphone hears into blocks. Also reports the input level, so the meter works before and during
 * recording.
 */
import { BlockWriter } from './blocks';
import type { Block } from './doc';

const WORKLET = `
class FramelumoRecorder extends AudioWorkletProcessor {
  constructor() {
    super();
    this.size = 4096;
    this.buf = null;
    this.n = 0;
    this.port.onmessage = (e) => { if (e.data === 'flush') this.flush(); };
  }
  flush() {
    if (!this.buf || !this.n) return;
    const out = this.buf.map((b) => b.slice(0, this.n));
    this.port.postMessage(out, out.map((o) => o.buffer));
    this.n = 0;
  }
  process(inputs) {
    const input = inputs[0];
    if (!input || !input.length) return true;
    const len = input[0].length;
    if (!this.buf || this.buf.length !== input.length) {
      this.flush();
      this.buf = input.map(() => new Float32Array(this.size));
      this.n = 0;
    }
    if (this.n + len > this.size) this.flush();
    for (let c = 0; c < input.length; c++) this.buf[c].set(input[c], this.n);
    this.n += len;
    return true;
  }
}
registerProcessor('framelumo-recorder', FramelumoRecorder);
`;

export interface MicDevice {
  id: string;
  label: string;
}

export async function listMicrophones(): Promise<MicDevice[]> {
  const all = await navigator.mediaDevices.enumerateDevices().catch(() => [] as MediaDeviceInfo[]);
  return all.filter((d) => d.kind === 'audioinput').map((d, i) => ({ id: d.deviceId, label: d.label || `Microphone ${i + 1}` }));
}

export class MicRecorder {
  private writer: BlockWriter | null = null;
  private stopped = false;
  /** Input peak level (0..1) since the last read. */
  private peak = 0;
  /** Peak per ~50 ms while recording, for the live waveform. */
  readonly history: number[] = [];
  private histPeak = 0;
  private histCount = 0;
  recording = false;

  private constructor(
    private readonly ctx: AudioContext,
    private readonly stream: MediaStream,
    private readonly node: AudioWorkletNode,
    readonly channels: number,
  ) {
    node.port.onmessage = (e: MessageEvent<Float32Array[]>) => this.onChunk(e.data);
  }

  get sampleRate(): number {
    return this.ctx.sampleRate;
  }

  /** Recorded length in seconds. */
  get seconds(): number {
    return (this.writer?.frames ?? 0) / this.ctx.sampleRate;
  }

  static async open(deviceId: string | null, voiceProcessing: boolean): Promise<MicRecorder> {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        deviceId: deviceId ? { exact: deviceId } : undefined,
        echoCancellation: voiceProcessing,
        noiseSuppression: voiceProcessing,
        autoGainControl: voiceProcessing,
        channelCount: { ideal: 2 },
      },
    });
    const track = stream.getAudioTracks()[0];
    const channels = Math.min(2, Math.max(1, track?.getSettings().channelCount ?? 1));
    const ctx = new AudioContext({ latencyHint: 'interactive' });
    try {
      const url = URL.createObjectURL(new Blob([WORKLET], { type: 'text/javascript' }));
      try {
        await ctx.audioWorklet.addModule(url);
      } finally {
        URL.revokeObjectURL(url);
      }
      const src = ctx.createMediaStreamSource(stream);
      const node = new AudioWorkletNode(ctx, 'framelumo-recorder', { numberOfInputs: 1, numberOfOutputs: 0, channelCount: channels, channelCountMode: 'explicit' });
      src.connect(node);
      await ctx.resume();
      return new MicRecorder(ctx, stream, node, channels);
    } catch (e) {
      stream.getTracks().forEach((t) => t.stop());
      void ctx.close();
      throw e;
    }
  }

  private onChunk(planes: Float32Array[]) {
    let p = 0;
    for (const ch of planes)
      for (let i = 0; i < ch.length; i++) {
        const v = Math.abs(ch[i]);
        if (v > p) p = v;
      }
    if (p > this.peak) this.peak = p;
    if (!this.recording || !this.writer || this.stopped) return;
    this.writer.write(planes);
    if (p > this.histPeak) this.histPeak = p;
    this.histCount += planes[0]?.length ?? 0;
    if (this.histCount >= this.ctx.sampleRate * 0.05) {
      this.history.push(this.histPeak);
      this.histPeak = 0;
      this.histCount = 0;
    }
  }

  /** Input peak since the last call (0..1). */
  level(): number {
    const p = this.peak;
    this.peak *= 0.6;
    return p;
  }

  start() {
    this.writer ??= new BlockWriter(this.channels, this.ctx.sampleRate, this.ctx.sampleRate * 60);
    this.recording = true;
  }

  pause() {
    this.node.port.postMessage('flush');
    this.recording = false;
  }

  /** Ends the recording and returns its blocks (at the microphone's sample rate). */
  async finish(): Promise<Block[]> {
    this.node.port.postMessage('flush');
    // Let the last chunk arrive.
    await new Promise((r) => setTimeout(r, 120));
    this.recording = false;
    this.stopped = true;
    const blocks = this.writer?.finish() ?? [];
    this.close();
    return blocks;
  }

  close() {
    this.stopped = true;
    this.stream.getTracks().forEach((t) => t.stop());
    try {
      this.node.disconnect();
    } catch {
      /* ignore */
    }
    void this.ctx.close().catch(() => {});
  }
}
