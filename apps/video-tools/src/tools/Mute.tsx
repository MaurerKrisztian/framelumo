import { VolumeX } from 'lucide-react';
import { Button, Notice, useWebMcpTools } from '@framelumo/ui';
import { stripExtension } from '@framelumo/media';
import { containerFor, convertFile } from '../shared/convert';
import { FileHeader, FilePicker, HeroText, JobError, JobProgress, ResultPanel, ToolPage, useJob, useMediaFile } from '../shared/ToolPage';

/** The tool for AI agents (WebMCP), loaded only in browsers that support it. */
const loadAgent = () => import('../shared/agent');

/** The video without its sound track (the picture is copied, not re-encoded). */
export function muteJob(file: File, r: { onProgress: (p: number) => void; signal: AbortSignal }): Promise<File> {
  const format = containerFor(file.name);
  return convertFile(file, `${stripExtension(file.name)}-muted.${format}`, format, async () => ({ tracks: 'primary', video: {}, audio: { discard: true }, copy: { shiftTolerance: 0.1 } }), r);
}

export default function Mute() {
  const media = useMediaFile();
  const job = useJob();
  const { file, info } = media;

  const run = () => file && job.start((r) => muteJob(file, r));

  useWebMcpTools(loadAgent, (w) => [
    w.quickTool<{ file?: string; url?: string; download?: boolean }>({
      description: 'Removes the sound from a video (without re-encoding the picture) and saves the silent video to My files.',
      properties: {},
      execute: async (a, { signal }) => {
        const f = await w.agentFile(a, ['video'], signal);
        await media.open([f]);
        await w.settle();
        return w.finish(await job.start((r) => muteJob(f, r)), 'video-tools/mute-video', a.download);
      },
    }),
  ]);

  return (
    <ToolPage page="mute-video" library={media.library}>
      {!file ? (
        <>
          <HeroText title={<>Remove the sound from a video</>} text="Drop a video and get the same video without its audio track. The picture is copied as it is, so it is done in seconds with no loss in quality." />
          <FilePicker onFiles={(f) => void media.open(f)} dragging={media.dragging} library={media.library} page="mute-video" />
        </>
      ) : (
        <div className="vt-work">
          <FileHeader file={file} info={info} onClose={() => (job.clear(), media.reset())} disabled={job.running} />
          {media.error && <JobError message={media.error} />}
          {info && !info.audio && <Notice title="This video is already silent">It has no sound track, so there is nothing to remove.</Notice>}
          {info && info.audio && !job.result && (
            <div className="fl-panel fl-panel-pad vt-narrow">
              {job.running ? (
                <JobProgress value={job.progress ?? 0} label="Removing the sound" onCancel={job.cancel} />
              ) : (
                <Button variant="primary" size="lg" block icon={<VolumeX />} onClick={() => void run()}>
                  Remove the sound
                </Button>
              )}
            </div>
          )}
          {job.error && <JobError message={job.error} />}
          {job.result && <ResultPanel file={job.result} from="video-tools/mute-video" note="The picture was copied without re-encoding." />}
        </div>
      )}
    </ToolPage>
  );
}
