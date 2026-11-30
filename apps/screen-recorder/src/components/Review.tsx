import { useEffect, useState } from 'react';
import { Captions, Download, Minimize2, RotateCcw, Scissors, Share2, Trash2 } from 'lucide-react';
import { Button, Notice, toast, useObjectUrl } from '@framelumo/ui';
import { canShareFile, downloadFile, formatBytes, formatDuration, handoffSupported, sendToTool, shareFile, type ToolSlug } from '@framelumo/media';
import { fileName } from '../recorder/library';
import { closeReview, remove, rename, useSession, type Review as ReviewData } from '../session';

export function Review({ review }: { review: ReviewData }) {
  const { error } = useSession();
  const { meta, file } = review;
  const url = useObjectUrl(file);
  const [name, setName] = useState(meta.name);
  const [canHandoff, setCanHandoff] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  useEffect(() => setName(meta.name), [meta.name]);
  useEffect(() => void handoffSupported().then(setCanHandoff), []);
  const outName = fileName({ name, ext: meta.ext });

  const send = async (slug: ToolSlug, intent?: string) => {
    try {
      await sendToTool(slug, new File([file], outName, { type: file.type }), { from: 'screen-recorder', intent, newTab: true, path: ['recordings', `${meta.id}.${meta.ext}`] });
    } catch (e) {
      toast((e as Error).message, { tone: 'error' });
    }
  };

  return (
    <div className="sr-review">
      {error && (
        <div style={{ marginBottom: 12 }}>
          <Notice tone="warn">{error}</Notice>
        </div>
      )}
      <div className="sr-review-grid">
        <div className="sr-review-player">{url && <video src={url} controls playsInline autoPlay={false} />}</div>
        <div className="sr-review-side fl-panel fl-panel-pad">
          <label className="fl-label" htmlFor="sr-name">
            Name
          </label>
          <input
            id="sr-name"
            className="fl-input"
            value={name}
            onChange={(e) => setName(e.target.value)}
            onBlur={() => name !== meta.name && void rename(meta, name)}
            onKeyDown={(e) => e.key === 'Enter' && (e.currentTarget as HTMLInputElement).blur()}
          />
          <div className="fl-stats sr-review-stats">
            <span>{formatDuration(meta.duration)}</span>
            <span>{formatBytes(meta.size)}</span>
            <span>
              {meta.width}×{meta.height}
            </span>
            <span>{meta.ext.toUpperCase()}</span>
          </div>
          <Button variant="primary" size="lg" block icon={<Download />} onClick={() => downloadFile(file, outName)}>
            Download
          </Button>
          {canShareFile(file) && (
            <Button variant="secondary" block icon={<Share2 />} onClick={() => void shareFile(new File([file], outName, { type: file.type }))}>
              Share
            </Button>
          )}
          {canHandoff && (
            <div className="sr-next">
              <div className="fl-section-title">Next</div>
              <Button variant="secondary" block icon={<Minimize2 />} onClick={() => void send('video-compressor', 'discord')} title="Opens the Video Compressor set to Discord's 20 MB limit">
                Compress for Discord
              </Button>
              <Button variant="secondary" block icon={<Captions />} onClick={() => void send('subtitle-generator')}>
                Add subtitles
              </Button>
              <Button variant="secondary" block icon={<Scissors />} onClick={() => void send('video-editor')}>
                Edit in Video Editor
              </Button>
            </div>
          )}
          <hr className="fl-divider" />
          <div className="fl-btn-row">
            <Button variant="ghost" icon={<RotateCcw />} onClick={closeReview}>
              New recording
            </Button>
            {confirmDelete ? (
              <Button variant="danger" icon={<Trash2 />} onClick={() => void remove(meta)}>
                Delete for good
              </Button>
            ) : (
              <Button variant="ghost" icon={<Trash2 />} onClick={() => setConfirmDelete(true)}>
                Delete
              </Button>
            )}
          </div>
          <p className="fl-hint">Recordings stay in this browser until you delete them. Download to keep a copy elsewhere.</p>
        </div>
      </div>
    </div>
  );
}
