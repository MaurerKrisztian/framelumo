import { useEffect, useState } from 'react';
import { FlipHorizontal2, FlipVertical2, RotateCcw, RotateCw } from 'lucide-react';
import { Button, Switch } from '@framelumo/ui';
import { stripExtension, videoThumbnail } from '@framelumo/media';
import type { Rotation } from 'mediabunny';
import { containerFor, convertFile } from '../shared/convert';
import { FileHeader, FilePicker, HeroText, JobError, JobProgress, ResultPanel, ToolPage, useJob, useMediaFile } from '../shared/ToolPage';

export default function Rotate() {
  const media = useMediaFile();
  const job = useJob();
  const [rotation, setRotation] = useState<Rotation>(90);
  const [flipH, setFlipH] = useState(false);
  const [flipV, setFlipV] = useState(false);
  const [reencode, setReencode] = useState(false);
  const [thumb, setThumb] = useState<string | null>(null);
  const { file, info } = media;

  useEffect(() => {
    if (!file) return;
    let url: string | null = null;
    void videoThumbnail(file, { width: 640 }).then((b) => {
      if (b) setThumb((url = URL.createObjectURL(b)));
    });
    return () => {
      if (url) URL.revokeObjectURL(url);
      setThumb(null);
    };
  }, [file]);

  // Any change makes the previous result stale.
  useEffect(() => job.clear(), [rotation, flipH, flipV, reencode, file]);

  const flipping = flipH || flipV;
  const lossless = !reencode && !flipping;
  const changed = rotation !== 0 || flipping;
  const turn = (d: number) => setRotation(((((rotation + d) % 360) + 360) % 360) as Rotation);

  const run = () =>
    file &&
    job.start((r) => {
      // A vertical flip is a horizontal flip plus half a turn.
      const rotate = ((rotation + (flipV ? 180 : 0)) % 360) as Rotation;
      const flip = flipH !== flipV;
      const format = containerFor(file.name);
      return convertFile(
        file,
        `${stripExtension(file.name)}-rotated.${format === 'mov' ? 'mov' : format}`,
        format,
        async () => ({
          tracks: 'primary',
          video: { rotate, flip, allowTransformationMetadata: lossless, forceTranscode: !lossless },
          audio: {},
          copy: { shiftTolerance: 0.1 },
        }),
        r,
      );
    });

  return (
    <ToolPage page="rotate-video" library={media.library}>
      {!file ? (
        <>
          <HeroText title={<>Rotate or flip a video</>} text="Turn a sideways phone video upright, or mirror a selfie video. Plain rotations are saved without re-encoding, so they take seconds and keep the full quality." />
          <FilePicker onFiles={(f) => void media.open(f)} dragging={media.dragging} library={media.library} page="rotate-video" />
        </>
      ) : (
        <div className="vt-work">
          <FileHeader file={file} info={info} onClose={media.reset} disabled={job.running} />
          {media.error && <JobError message={media.error} />}
          {info && (
            <div className="vt-split">
              <div className="vt-rot-box fl-panel">
                {thumb && <img src={thumb} alt="Preview of the rotated video" style={{ transform: `scale(${flipH ? -1 : 1}, ${flipV ? -1 : 1}) rotate(${rotation}deg)` }} />}
              </div>
              <div className="vt-controls fl-panel fl-panel-pad">
                <div className="fl-section-title">Rotate</div>
                <div className="fl-btn-row">
                  <Button icon={<RotateCcw />} onClick={() => turn(-90)} disabled={job.running}>
                    Left
                  </Button>
                  <Button icon={<RotateCw />} onClick={() => turn(90)} disabled={job.running}>
                    Right
                  </Button>
                  <span className="vt-angle fl-num">{rotation}°</span>
                </div>
                <div className="fl-section-title vt-gap">Flip</div>
                <div className="fl-btn-row">
                  <Button icon={<FlipHorizontal2 />} variant={flipH ? 'primary' : 'default'} aria-pressed={flipH} onClick={() => setFlipH(!flipH)} disabled={job.running}>
                    Mirror
                  </Button>
                  <Button icon={<FlipVertical2 />} variant={flipV ? 'primary' : 'default'} aria-pressed={flipV} onClick={() => setFlipV(!flipV)} disabled={job.running}>
                    Upside down
                  </Button>
                </div>
                <div className="vt-gap">
                  <Switch
                    checked={reencode || flipping}
                    disabled={flipping || job.running}
                    onChange={setReencode}
                    label="Re-encode the picture"
                    hint={flipping ? 'Needed for flipping.' : 'Off: instant and lossless (a rotation flag). On: works even in apps that ignore that flag.'}
                  />
                </div>
                <div className="vt-gap">
                  {job.running ? (
                    <JobProgress value={job.progress ?? 0} label={lossless ? 'Saving' : 'Re-encoding'} onCancel={job.cancel} />
                  ) : (
                    <Button variant="primary" size="lg" block disabled={!changed} onClick={() => void run()}>
                      {changed ? 'Save rotated video' : 'Choose a rotation'}
                    </Button>
                  )}
                </div>
              </div>
            </div>
          )}
          {job.error && <JobError message={job.error} />}
          {job.result && <ResultPanel file={job.result} from="video-tools/rotate-video" note={lossless ? 'Saved with a rotation flag: the picture was not re-encoded.' : undefined} />}
        </div>
      )}
    </ToolPage>
  );
}
