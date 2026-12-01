import { useEffect, useState } from 'react';
import { Gauge } from 'lucide-react';
import { Button, Field, Notice, Range, Segmented, useWebMcpTools } from '@framelumo/ui';
import { decodeAudio, formatDuration, pickAudioCodec, planesToSample, probe, resampleSpeed, stripExtension, timeStretch, FORMAT_MAP, type MediaInfo } from '@framelumo/media';
import { AudioSampleSource, Quality, type VideoSample } from 'mediabunny';
import { containerFor, convertFile, type ExtraAudio } from '../shared/convert';
import { FileHeader, FilePicker, HeroText, JobError, JobProgress, ResultPanel, ToolPage, useJob, useMediaFile } from '../shared/ToolPage';

/** The tool for AI agents (WebMCP), loaded only in browsers that support it. */
const loadAgent = () => import('../shared/agent');

type Sound = 'natural' | 'pitch' | 'mute';
const PRESETS = [0.25, 0.5, 0.75, 1.25, 1.5, 2, 4, 8];
const RATE = 48000;
/** Longest sound (in seconds of output) processed in memory. */
const MAX_AUDIO_SECONDS = 45 * 60;

/** Re-times a video to `speed`; the sound keeps its pitch ("natural"), changes it ("pitch") or goes ("mute"). */
export function speedJob(file: File, info: MediaInfo, speed: number, sound: Sound, r: { onProgress: (p: number) => void; signal: AbortSignal }): Promise<File> {
  const format = containerFor(file.name);
  const fps = Math.min(60, info.video?.fps || 30);
  const fmt = FORMAT_MAP[format];
  const keepAudio = sound !== 'mute';
  // Sound is decoded and re-timed up front (40 % of the progress), then encoded with the picture.
  const audioShare = keepAudio ? 0.4 : 0;
  return convertFile(
    file,
    `${stripExtension(file.name)}-${speed}x.${format}`,
    format,
    async () => ({
      tracks: 'primary',
      trim: { start: info.startTime },
      video: {
        forceTranscode: true,
        quality: new Quality('high'),
        // Room in the MP4 index for every output frame (slow motion has more frames than the source).
        maximumPacketCount: Math.ceil((info.duration / speed) * fps) + 32,
        // Re-time frames onto the output's frame grid: fast-forward drops frames, slow motion repeats them.
        process: (() => {
          let slot = 0;
          return (sample: VideoSample) => {
            const end = (sample.timestamp + Math.max(sample.duration, 0.001)) / speed;
            const out: VideoSample[] = [];
            while (slot / fps < end - 1e-6) {
              const frame = out.length ? sample.clone() : sample;
              frame.setTimestamp(slot / fps);
              frame.setDuration(1 / fps);
              out.push(frame);
              slot++;
            }
            return out.length ? out : null;
          };
        })(),
      },
      audio: { discard: true },
    }),
    { ...r, onProgress: (p) => r.onProgress(audioShare + p * (1 - audioShare)) },
    keepAudio
      ? async (): Promise<ExtraAudio | null> => {
          const decoded = await decodeAudio(file, { sampleRate: RATE, channels: 2, startTime: info.startTime, signal: r.signal, onProgress: (p) => r.onProgress(p * audioShare * 0.6) });
          const planes = sound === 'natural' ? timeStretch(decoded.planes, RATE, speed) : resampleSpeed(decoded.planes, speed);
          r.onProgress(audioShare);
          const codec = await pickAudioCodec(fmt.audioCodecs, { numberOfChannels: planes.length, sampleRate: RATE, bitrate: 160_000 });
          if (!codec) return null;
          const source = new AudioSampleSource({ codec, quality: new Quality({ bitrate: 160_000 }) });
          const frames = planes[0].length;
          return {
            source,
            maxPackets: Math.ceil(frames / 960) + 64,
            feed: async () => {
              for (let off = 0; off < frames; off += RATE) {
                const chunk = planes.map((p) => p.subarray(off, Math.min(frames, off + RATE)));
                const s = planesToSample(chunk, RATE, off / RATE);
                await source.add(s);
                s.close();
              }
              source.close();
            },
          };
        }
      : undefined,
  );
}

export default function Speed() {
  const media = useMediaFile();
  const job = useJob();
  const [speed, setSpeed] = useState(2);
  const [sound, setSound] = useState<Sound>('natural');
  const { file, info } = media;

  useEffect(() => job.clear(), [speed, sound, file]);

  const outDuration = info ? info.duration / speed : 0;
  const hasAudio = !!info?.audio;
  const soundTooLong = hasAudio && sound !== 'mute' && Math.max(info!.duration, outDuration) > MAX_AUDIO_SECONDS;
  const effectiveSound: Sound = !hasAudio || soundTooLong ? 'mute' : sound;

  const run = () => file && info && job.start((r) => speedJob(file, info, speed, effectiveSound, r));

  useWebMcpTools(loadAgent, (w) => [
    w.quickTool<{ file?: string; url?: string; download?: boolean; speed: number; sound?: Sound }>({
      description: 'Speeds a video up or slows it down (0.25× to 16×) and saves it to My files. sound: natural (voices keep their pitch), pitch (changes with speed, like a tape) or mute.',
      properties: { speed: { type: 'number', minimum: 0.25, maximum: 16, description: '2 = twice as fast, 0.5 = half speed.' }, sound: { type: 'string', enum: ['natural', 'pitch', 'mute'] } },
      required: ['speed'],
      execute: async (a, { signal }) => {
        if (a.speed === 1) throw new w.ToolError('A speed of 1 changes nothing.');
        const f = await w.agentFile(a, ['video'], signal);
        const i = await probe(f);
        if (!i.video) throw new w.ToolError(`"${f.name}" has no video in it.`);
        const tooLong = !!i.audio && Math.max(i.duration, i.duration / a.speed) > MAX_AUDIO_SECONDS;
        const sound: Sound = !i.audio || tooLong ? 'mute' : (a.sound ?? 'natural');
        await media.open([f]);
        setSpeed(a.speed);
        setSound(sound);
        await w.settle();
        return w.finish(await job.start((r) => speedJob(f, i, a.speed, sound, r)), 'video-tools/change-video-speed', a.download, { sound });
      },
    }),
  ]);

  return (
    <ToolPage page="change-video-speed" required={['video-decode', 'video-encode']} library={media.library}>
      {!file ? (
        <>
          <HeroText title={<>Speed up or slow down a video</>} text="Make a time-lapse, skip through a long tutorial or slow down the best moment. Voices can keep their natural pitch." />
          <FilePicker onFiles={(f) => void media.open(f)} dragging={media.dragging} library={media.library} page="change-video-speed" />
        </>
      ) : (
        <div className="vt-work">
          <FileHeader file={file} info={info} onClose={() => (job.clear(), media.reset())} disabled={job.running} />
          {media.error && <JobError message={media.error} />}
          {info && (
            <div className="fl-panel fl-panel-pad vt-narrow">
              <Field label="Speed" aside={`${speed}× · ${formatDuration(info.duration)} → ${formatDuration(outDuration)}`}>
                <div className="vt-chips">
                  {PRESETS.map((s) => (
                    <button key={s} type="button" className={`vt-chip${speed === s ? ' is-on' : ''}`} onClick={() => setSpeed(s)} disabled={job.running}>
                      {s}×
                    </button>
                  ))}
                </div>
                <Range label="Speed" min={-2} max={4} step={0.01} value={Math.log2(speed)} onChange={(v) => setSpeed(Math.round(Math.pow(2, v) * 100) / 100)} disabled={job.running} />
              </Field>
              <Field label="Sound" hint={!hasAudio ? 'This video has no sound.' : soundTooLong ? 'This video is too long to re-time its sound in the browser; it will be silent.' : effectiveSound === 'natural' ? 'Voices keep their pitch, like a podcast app.' : effectiveSound === 'pitch' ? 'Higher when faster, deeper when slower, like a tape.' : 'The result has no sound.'}>
                <Segmented<Sound>
                  label="Sound"
                  value={effectiveSound}
                  onChange={setSound}
                  options={[
                    { value: 'natural', label: 'Natural pitch', disabled: !hasAudio || soundTooLong },
                    { value: 'pitch', label: 'Change pitch', disabled: !hasAudio || soundTooLong },
                    { value: 'mute', label: 'No sound' },
                  ]}
                />
              </Field>
              {speed > 4 && effectiveSound === 'natural' && <Notice>At very high speeds a time-lapse usually sounds better without sound.</Notice>}
              <div className="vt-gap">
                {job.running ? (
                  <JobProgress value={job.progress ?? 0} label="Changing the speed" onCancel={job.cancel} />
                ) : (
                  <Button variant="primary" size="lg" block icon={<Gauge />} disabled={speed === 1} onClick={() => void run()}>
                    Make it {speed}×
                  </Button>
                )}
              </div>
            </div>
          )}
          {job.error && <JobError message={job.error} />}
          {job.result && <ResultPanel file={job.result} from="video-tools/change-video-speed" />}
        </div>
      )}
    </ToolPage>
  );
}
