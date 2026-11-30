/**
 * Mixes the microphone and the shared tab/system sound into one track with Web Audio, and measures
 * the microphone level for the meter.
 */
export class AudioMixer {
  readonly context: AudioContext;
  private destination: MediaStreamAudioDestinationNode;
  private nodes: AudioNode[] = [];

  constructor(sources: MediaStreamTrack[]) {
    this.context = new AudioContext({ sampleRate: 48000, latencyHint: 'interactive' });
    this.destination = this.context.createMediaStreamDestination();
    this.destination.channelCount = 2;
    for (const track of sources) {
      const src = this.context.createMediaStreamSource(new MediaStream([track]));
      const gain = this.context.createGain();
      gain.gain.value = 1;
      src.connect(gain).connect(this.destination);
      this.nodes.push(src, gain);
    }
  }

  get track(): MediaStreamAudioTrack {
    return this.destination.stream.getAudioTracks()[0] as MediaStreamAudioTrack;
  }

  async resume() {
    if (this.context.state === 'suspended') await this.context.resume();
  }

  close() {
    for (const n of this.nodes) n.disconnect();
    this.destination.stream.getTracks().forEach((t) => t.stop());
    void this.context.close().catch(() => {});
  }
}

/** Live level (0..1) of an audio track, for a meter. Call `stop()` when done. */
export function watchLevel(track: MediaStreamTrack, onLevel: (level: number) => void): { stop(): void } {
  const ctx = new AudioContext();
  const src = ctx.createMediaStreamSource(new MediaStream([track]));
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 1024;
  src.connect(analyser);
  const data = new Float32Array(analyser.fftSize);
  let raf = 0;
  let level = 0;
  const tick = () => {
    analyser.getFloatTimeDomainData(data);
    let peak = 0;
    for (let i = 0; i < data.length; i++) peak = Math.max(peak, Math.abs(data[i]));
    // Fast attack, slow release, on a perceptual (dB-like) scale.
    const target = Math.min(1, Math.max(0, (20 * Math.log10(peak + 1e-6) + 60) / 60));
    level = target > level ? target : level * 0.92 + target * 0.08;
    onLevel(level);
    raf = requestAnimationFrame(tick);
  };
  raf = requestAnimationFrame(tick);
  void ctx.resume().catch(() => {});
  return {
    stop() {
      cancelAnimationFrame(raf);
      src.disconnect();
      void ctx.close().catch(() => {});
    },
  };
}
