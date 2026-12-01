import { useEffect, useMemo, useState } from 'react';
import { Download, RotateCcw, Share2, Trash2 } from 'lucide-react';
import { Button, Notice, OpenInList, OpenInMenu, useObjectUrl } from '@framelumo/ui';
import { canShareFile, downloadFile, formatBytes, formatDuration, shareFile } from '@framelumo/media';
import { fileName } from '../recorder/library';
import { closeReview, remove, rename, useSession, type Review as ReviewData } from '../session';

export function Review({ review }: { review: ReviewData }) {
  const { error } = useSession();
  const { meta, file } = review;
  const url = useObjectUrl(file);
  const [name, setName] = useState(meta.name);
  const [confirmDelete, setConfirmDelete] = useState(false);
  useEffect(() => setName(meta.name), [meta.name]);
  const outName = fileName({ name, ext: meta.ext });
  const named = useMemo(() => new File([file], outName, { type: file.type }), [file, outName]);
  // Other tools read the recording straight from on-device storage instead of a copy.
  const stored = ['recordings', `${meta.id}.${meta.ext}`];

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
          <div className="sr-next">
            {/* Recordings are already in My files, so there is nothing to save. */}
            <OpenInList file={named} from="screen-recorder" path={stored} save={false} />
            <OpenInMenu file={named} from="screen-recorder" path={stored} group="quick" label="Quick tools" variant="ghost" block save={false} />
          </div>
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
          <p className="fl-hint">Recordings stay in this browser, in My files, until you delete them: every Framelumo tool can open them. Download to keep a copy elsewhere.</p>
        </div>
      </div>
    </div>
  );
}
