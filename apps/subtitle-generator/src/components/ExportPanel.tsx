import { useRef, useState } from 'react';
import { Clapperboard, Copy, Download, Layers, Volume2 } from 'lucide-react';
import { Button, Dialog, OpenInMenu, ProgressBar, SaveToLibraryButton, toast, useHandoffSupported, useObjectUrl } from '@framelumo/ui';
import { copyText, downloadFile, formatBytes, formatDuration, isAbortError, sendToTool, stripExtension, type ConvertProgress, type MediaInfo } from '@framelumo/media';
import { burnInSubtitles, downloadSubtitles, embedSubtitles, subtitleText } from '../export';
import type { CaptionLook } from '@framelumo/whisper';
import type { Cue } from '../store';

export function ExportPanel({ file, info, cues, look }: { file: File; info: MediaInfo; cues: Cue[]; look: CaptionLook }) {
  const [job, setJob] = useState<'burn' | 'embed' | null>(null);
  const empty = !cues.some((c) => c.text.trim());
  const canHandOff = useHandoffSupported();
  // The subtitles go to Text to Speech as an SRT file, where each line is spoken on its cue.
  const voiceOver = () =>
    void sendToTool('text-to-speech', new File([subtitleText(cues, 'srt')], `${stripExtension(info.name)}.srt`, { type: 'application/x-subrip' }), { from: 'subtitle-generator', newTab: true }).catch((e: Error) =>
      toast(e.message, { tone: 'error' }),
    );
  return (
    <div className="sg-export">
      <div className="fl-section-title">Download subtitles</div>
      <div className="sg-export-row">
        <Button variant="primary" icon={<Download />} disabled={empty} onClick={() => downloadSubtitles(cues, 'srt', info.name)} title="SubRip: works with YouTube, Premiere, VLC and most players">
          SRT
        </Button>
        <Button variant="secondary" icon={<Download />} disabled={empty} onClick={() => downloadSubtitles(cues, 'vtt', info.name)} title="WebVTT: for websites and HTML5 video">
          VTT
        </Button>
        <Button variant="secondary" icon={<Download />} disabled={empty} onClick={() => downloadSubtitles(cues, 'txt', info.name)} title="Plain-text transcript">
          Transcript
        </Button>
        <Button
          variant="ghost"
          icon={<Copy />}
          disabled={empty}
          onClick={async () => {
            const ok = await copyText(subtitleText(cues, 'txt'));
            toast(ok ? 'Transcript copied' : 'Could not copy', { tone: ok ? 'success' : 'error' });
          }}
        >
          Copy text
        </Button>
        {canHandOff && (
          <Button variant="ghost" icon={<Volume2 />} disabled={empty} onClick={voiceOver} title="Read the subtitles aloud with an AI voice, each line on its cue (Text to Speech)">
            Voice-over
          </Button>
        )}
      </div>
      {info.video && (
        <>
          <div className="fl-section-title" style={{ marginTop: 18 }}>
            Video with subtitles
          </div>
          <div className="sg-export-row">
            <Button variant="secondary" icon={<Clapperboard />} disabled={empty} onClick={() => setJob('burn')} title="Draw the captions into the picture, in the style shown in the preview">
              Burn into video (MP4)
            </Button>
            <Button variant="ghost" icon={<Layers />} disabled={empty} onClick={() => setJob('embed')} title="Add the subtitles as a track players can turn on and off. No re-encoding.">
              Add as track (MKV)
            </Button>
          </div>
          <p className="fl-hint">Burned-in captions show everywhere, including Instagram, TikTok and WhatsApp. A subtitle track keeps the video untouched and takes seconds.</p>
        </>
      )}
      {job && <RenderDialog kind={job} file={file} info={info} cues={cues} look={look} onClose={() => setJob(null)} />}
    </div>
  );
}

function RenderDialog({ kind, file, info, cues, look, onClose }: { kind: 'burn' | 'embed'; file: File; info: MediaInfo; cues: Cue[]; look: CaptionLook; onClose: () => void }) {
  const [progress, setProgress] = useState<ConvertProgress | null>(null);
  const [result, setResult] = useState<File | null>(null);
  const [error, setError] = useState<string | null>(null);
  const controller = useRef<AbortController | null>(null);
  const url = useObjectUrl(result);
  const running = !!progress && !result && !error;

  const start = async () => {
    const ctrl = new AbortController();
    controller.current = ctrl;
    setError(null);
    setProgress({ progress: 0, bytes: 0, speed: 0, eta: null });
    try {
      const run = { onProgress: setProgress, signal: ctrl.signal };
      const out = kind === 'burn' ? await burnInSubtitles(file, info, cues, look, run) : await embedSubtitles(file, info, cues, run);
      setResult(out);
    } catch (e) {
      if (isAbortError(e)) setProgress(null);
      else setError((e as Error)?.message ?? String(e));
    }
  };

  const close = () => {
    controller.current?.abort();
    onClose();
  };

  return (
    <Dialog
      open
      onClose={close}
      wide={!!result}
      title={kind === 'burn' ? 'Burn subtitles into the video' : 'Add subtitles as a track'}
      footer={
        result ? (
          <>
            <span className="fl-dim" style={{ marginRight: 'auto' }}>
              {result.name} · {formatBytes(result.size)}
            </span>
            <SaveToLibraryButton size="md" file={result} from="subtitle-generator" />
            {kind === 'burn' && <OpenInMenu file={result} from="subtitle-generator" save={false} />}
            <Button variant="primary" icon={<Download />} onClick={() => downloadFile(result, result.name)}>
              Download
            </Button>
          </>
        ) : running ? (
          <Button variant="secondary" onClick={() => controller.current?.abort()}>
            Cancel
          </Button>
        ) : (
          <>
            <Button variant="ghost" onClick={close}>
              Close
            </Button>
            <Button variant="primary" onClick={() => void start()}>
              {kind === 'burn' ? 'Create video' : 'Create MKV'}
            </Button>
          </>
        )
      }
    >
      {result ? (
        <div className="sg-result">
          {kind === 'burn' && url ? <video src={url} controls playsInline /> : <p>Open the MKV in VLC or another player and turn on the subtitle track.</p>}
        </div>
      ) : running ? (
        <div className="sg-render-progress">
          <ProgressBar value={progress!.progress} label="Export progress" />
          <div className="fl-dim fl-num">
            {Math.round(progress!.progress * 100)}%
            {progress!.speed > 0.05 && ` · ${progress!.speed.toFixed(1)}× speed`}
            {progress!.eta !== null && ` · ${formatDuration(progress!.eta)} left`}
          </div>
        </div>
      ) : (
        <div className="sg-render-intro">
          {kind === 'burn' ? (
            <p>
              The video is re-encoded as MP4 with the captions drawn in the style shown in the preview. The sound is kept as it is. This takes roughly{' '}
              {formatDuration(Math.max(5, info.duration / 4))} on most computers.
            </p>
          ) : (
            <p>The video and sound are copied without re-encoding into an MKV file with a subtitle track. It takes a few seconds and keeps the original quality.</p>
          )}
          {error && <p className="sg-error">{error}</p>}
        </div>
      )}
    </Dialog>
  );
}
