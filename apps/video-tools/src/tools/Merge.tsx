import { useState } from 'react';
import { ArrowDown, ArrowUp, Combine, FilePlus2, X } from 'lucide-react';
import { Button, Field, Segmented, pickFiles, toast, useFileDrop, useIncomingFiles, useWebMcpTools } from '@framelumo/ui';
import {
  abortError,
  codecLabel,
  createSink,
  filterMedia,
  formatBytes,
  formatDuration,
  FORMAT_MAP,
  isAbortError,
  MEDIA_ACCEPT,
  openInput,
  pickAudioCodec,
  pickVideoCodec,
  planesToSample,
  probe,
  bitrateForQuality,
  streamAudio,
  type MediaInfo,
} from '@framelumo/media';
import { AudioSampleSource, CanvasSink, CanvasSource, Output, Quality } from 'mediabunny';
import { FilePicker, HeroText, JobError, JobProgress, ResultPanel, ToolPage, useJob } from '../shared/ToolPage';

/** The tool for AI agents (WebMCP), loaded only in browsers that support it. */
const loadAgent = () => import('../shared/agent');

interface Clip {
  id: number;
  file: File;
  info: MediaInfo | null;
  error: string | null;
}

type SizeChoice = 'first' | '1080' | '720';
type Container = 'mp4' | 'webm';

const RATE = 48000;
let nextId = 1;
const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);

/** Output size: the first clip's size, or a standard size in the first clip's orientation. */
function outputSize(first: MediaInfo, choice: SizeChoice): { width: number; height: number } {
  const v = first.video!;
  if (choice === 'first') {
    const s = Math.min(1, 3840 / Math.max(v.width, v.height));
    return { width: even(v.width * s), height: even(v.height * s) };
  }
  const short = choice === '1080' ? 1080 : 720;
  const long = Math.round((short * 16) / 9);
  return v.height > v.width ? { width: short, height: long } : { width: long, height: short };
}

async function merge(clips: Clip[], size: SizeChoice, container: Container, run: { onProgress: (p: number) => void; signal: AbortSignal }): Promise<File> {
  const infos = clips.map((c) => c.info!);
  const { width, height } = outputSize(infos[0], size);
  const fps = Math.min(60, Math.max(...infos.map((i) => i.video?.fps || 30)));
  const total = infos.reduce((n, i) => n + i.duration, 0);
  const fmt = FORMAT_MAP[container];
  const bitrate = bitrateForQuality(width, height, fps, 'high', 'avc');
  const vCodec = await pickVideoCodec(fmt.videoCodecs, width, height, bitrate);
  if (!vCodec) throw new Error(`Your browser can't encode ${fmt.videoCodecs.map(codecLabel).join(' or ')} video at ${width}×${height}.`);
  const aCodec = await pickAudioCodec(fmt.audioCodecs, { numberOfChannels: 2, sampleRate: RATE, bitrate: 160_000 });

  const name = `merged-${clips.length}-clips.${fmt.ext}`;
  const sink = await createSink(name);
  const output = new Output({ format: fmt.create(sink.kind), target: sink.target });
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext('2d')!;
  const video = new CanvasSource(canvas, { codec: vCodec, quality: new Quality({ bitrate }), keyFrameInterval: 2 });
  output.addVideoTrack(video, { frameRate: fps, maximumPacketCount: Math.ceil(total * fps) + clips.length * 4 + 64 });
  const audio = aCodec ? new AudioSampleSource({ codec: aCodec, quality: new Quality({ bitrate: 160_000 }) }) : null;
  if (audio) output.addAudioTrack(audio, { maximumPacketCount: Math.ceil((total * RATE) / 960) + clips.length * 4 + 64 });

  try {
    await output.start();
    let offset = 0;
    let done = 0;
    for (const clip of clips) {
      if (run.signal.aborted) throw abortError();
      const info = clip.info!;
      const frames = Math.max(1, Math.round(info.duration * fps));
      const clipStart = offset;

      const drawVideo = async () => {
        const input = openInput(clip.file);
        try {
          const track = await input.getPrimaryVideoTrack();
          if (!track) throw new Error(`"${clip.file.name}" has no video.`);
          // Letterbox each clip into the output frame.
          const scale = Math.min(width / info.video!.width, height / info.video!.height);
          const w = even(info.video!.width * scale);
          const h = even(info.video!.height * scale);
          const sinkC = new CanvasSink(track, { width: w, height: h, fit: 'contain', poolSize: 2 });
          const times = Array.from({ length: frames }, (_, i) => info.startTime + i / fps);
          let i = 0;
          for await (const frame of sinkC.canvasesAtTimestamps(times)) {
            if (run.signal.aborted) throw abortError();
            ctx.fillStyle = '#000';
            ctx.fillRect(0, 0, width, height);
            if (frame) ctx.drawImage(frame.canvas as CanvasImageSource, (width - w) / 2, (height - h) / 2, w, h);
            await video.add(clipStart + i / fps, 1 / fps);
            i++;
            done++;
            run.onProgress(Math.min(0.99, done / Math.max(1, total * fps)));
          }
        } finally {
          input.dispose();
        }
      };

      const addAudio = async () => {
        if (!audio) return;
        const want = frames / fps;
        const wantFrames = Math.round(want * RATE);
        let written = 0;
        const push = async (planes: Float32Array[]) => {
          const n = Math.min(planes[0].length, wantFrames - written);
          if (n <= 0) return;
          const s = planesToSample(n < planes[0].length ? planes.map((p) => p.subarray(0, n)) : planes, RATE, clipStart + written / RATE);
          written += n;
          await audio.add(s);
          s.close();
        };
        if (info.audio && info.audio.canDecode) {
          try {
            await streamAudio(clip.file, { sampleRate: RATE, channels: 2, startTime: info.startTime, signal: run.signal, onChunk: push });
          } catch (e) {
            if (isAbortError(e)) throw e;
            console.warn('[merge] sound skipped for', clip.file.name, e);
          }
        }
        // Silence for clips without sound, or to fill up to the clip's length.
        while (written < wantFrames) {
          const n = Math.min(RATE, wantFrames - written);
          await push([new Float32Array(n), new Float32Array(n)]);
        }
      };

      await Promise.all([drawVideo(), addAudio()]);
      offset += frames / fps;
    }
    video.close();
    audio?.close();
    await output.finalize();
    run.onProgress(1);
    return await sink.finish(name, fmt.mime);
  } catch (e) {
    await output.cancel().catch(() => {});
    await sink.discard();
    if (isAbortError(e) || run.signal.aborted) throw abortError();
    throw e;
  }
}

export default function Merge() {
  const [clips, setClips] = useState<Clip[]>([]);
  const [size, setSize] = useState<SizeChoice>('first');
  const [container, setContainer] = useState<Container>('mp4');
  const job = useJob();

  const add = async (files: File[]) => {
    const videos = filterMedia(files, ['video']);
    if (!videos.length) return toast('Choose video files.', { tone: 'error' });
    job.clear();
    const added = videos.map((file) => ({ id: nextId++, file, info: null, error: null }) as Clip);
    setClips((c) => [...c, ...added]);
    for (const clip of added) {
      try {
        const info = await probe(clip.file);
        if (!info.video) throw new Error('No video in this file.');
        if (!info.video.canDecode) throw new Error(`Your browser can’t decode ${codecLabel(info.video.codec)} video.`);
        setClips((c) => c.map((x) => (x.id === clip.id ? { ...x, info } : x)));
      } catch (e) {
        setClips((c) => c.map((x) => (x.id === clip.id ? { ...x, error: (e as Error).message } : x)));
      }
    }
  };

  const library = { accept: ['video' as const], onFiles: (f: File[]) => void add(f), multiple: true };

  useWebMcpTools(loadAgent, (w) => [
    w.quickTool<{ files: string[]; urls?: string[]; download?: boolean; size?: SizeChoice; format?: Container }>({
      description: 'Joins videos (My files keys, in order) into one video and saves it to My files. Different sizes and formats are fine; size picks the output size (first: like the first clip).',
      noFile: true,
      properties: {
        files: { type: 'array', items: { type: 'string' }, minItems: 1, description: 'Keys of the videos in My files, in playing order.' },
        urls: { type: 'array', items: { type: 'string' }, description: 'Or URLs, added after the files.' },
        size: { type: 'string', enum: ['first', '1080', '720'] },
        format: { type: 'string', enum: ['mp4', 'webm'] },
      },
      required: ['files'],
      execute: async (a, { signal }) => {
        const inputs = [...a.files.map((file) => ({ file })), ...(a.urls ?? []).map((url) => ({ url }))];
        if (inputs.length < 2) throw new w.ToolError('Give at least two videos to merge.');
        const files: File[] = [];
        for (const i of inputs) files.push(await w.agentFile(i, ['video'], signal));
        const list: Clip[] = [];
        for (const file of files) {
          const info = await probe(file);
          if (!info.video) throw new w.ToolError(`"${file.name}" has no video in it.`);
          if (!info.video.canDecode) throw new w.ToolError(`Your browser can't decode the video in "${file.name}".`);
          list.push({ id: nextId++, file, info, error: null });
        }
        setClips(list);
        if (a.size) setSize(a.size);
        if (a.format) setContainer(a.format);
        await w.settle();
        return w.finish(await job.start((r) => merge(list, a.size ?? size, a.format ?? container, r)), 'video-tools/merge-videos', a.download);
      },
    }),
  ]);
  const dragging = useFileDrop((f) => void add(f), { accept: MEDIA_ACCEPT, disabled: job.running });
  useIncomingFiles((r) => void add(r.files));

  const move = (i: number, d: number) => {
    job.clear();
    setClips((c) => {
      const next = [...c];
      const [x] = next.splice(i, 1);
      next.splice(i + d, 0, x);
      return next;
    });
  };
  const remove = (id: number) => {
    job.clear();
    setClips((c) => c.filter((x) => x.id !== id));
  };

  const ready = clips.filter((c) => c.info && !c.error);
  const canMerge = ready.length >= 2 && ready.length === clips.length;
  const total = ready.reduce((n, c) => n + c.info!.duration, 0);

  return (
    <ToolPage page="merge-videos" required={['video-decode', 'video-encode']} library={library}>
      {clips.length === 0 ? (
        <>
          <HeroText title={<>Join videos into one</>} text="Add your clips, put them in order and get one video. Clips of different sizes are fitted with black bars, and clips without sound get silence." />
          <FilePicker onFiles={(f) => void add(f)} dragging={dragging} title="Drop the videos here" multiple library={library} page="merge-videos" />
        </>
      ) : (
        <div className="vt-work">
          <div className="fl-panel fl-panel-pad">
            <div className="vt-list-head">
              <strong>
                {clips.length} clip{clips.length === 1 ? '' : 's'}
              </strong>
              <span className="fl-dim"> · {formatDuration(total)} in total</span>
              <Button size="sm" variant="secondary" icon={<FilePlus2 />} onClick={async () => void add(await pickFiles(MEDIA_ACCEPT))} disabled={job.running}>
                Add clips
              </Button>
            </div>
            <ol className="vt-clips">
              {clips.map((c, i) => (
                <li key={c.id} className={c.error ? 'is-error' : undefined}>
                  <span className="vt-clip-n">{i + 1}</span>
                  <span className="vt-clip-body">
                    <span className="vt-clip-name">{c.file.name}</span>
                    <span className="fl-dim">{c.error ?? (c.info ? `${formatDuration(c.info.duration)} · ${c.info.video!.width}×${c.info.video!.height} · ${formatBytes(c.file.size)}${c.info.audio ? '' : ' · no sound'}` : 'Reading…')}</span>
                  </span>
                  <Button size="sm" variant="ghost" iconOnly icon={<ArrowUp />} title="Move up" disabled={i === 0 || job.running} onClick={() => move(i, -1)} />
                  <Button size="sm" variant="ghost" iconOnly icon={<ArrowDown />} title="Move down" disabled={i === clips.length - 1 || job.running} onClick={() => move(i, 1)} />
                  <Button size="sm" variant="ghost" iconOnly icon={<X />} title={`Remove ${c.file.name}`} disabled={job.running} onClick={() => remove(c.id)} />
                </li>
              ))}
            </ol>
            <div className="vt-merge-opts">
              <Field label="Size">
                <Segmented<SizeChoice>
                  label="Output size"
                  value={size}
                  onChange={setSize}
                  options={[
                    { value: 'first', label: 'Like clip 1' },
                    { value: '1080', label: '1080p' },
                    { value: '720', label: '720p' },
                  ]}
                />
              </Field>
              <Field label="Format">
                <Segmented<Container>
                  label="Output format"
                  value={container}
                  onChange={setContainer}
                  options={[
                    { value: 'mp4', label: 'MP4' },
                    { value: 'webm', label: 'WebM' },
                  ]}
                />
              </Field>
            </div>
            <div className="vt-gap">
              {job.running ? (
                <JobProgress value={job.progress ?? 0} label="Merging" onCancel={job.cancel} />
              ) : (
                <Button variant="primary" size="lg" block icon={<Combine />} disabled={!canMerge} onClick={() => void job.start((r) => merge(ready, size, container, r))}>
                  {ready.length < 2 ? 'Add at least two clips' : `Merge ${ready.length} clips`}
                </Button>
              )}
            </div>
          </div>
          {job.error && <JobError message={job.error} />}
          {job.result && <ResultPanel file={job.result} from="video-tools/merge-videos" />}
        </div>
      )}
    </ToolPage>
  );
}
