import { useEffect, useState } from 'react';
import { Download, Film, HardDrive, Trash2 } from 'lucide-react';
import { Button } from '@framelumo/ui';
import { downloadFile, formatBytes, formatDuration, storageEstimate } from '@framelumo/media';
import { fileName, openRecording } from '../recorder/library';
import { openReview, remove, useSession } from '../session';

export function Library() {
  const { recordings } = useSession();
  const [usage, setUsage] = useState<{ usage: number; quota: number } | null>(null);
  useEffect(() => void storageEstimate().then(setUsage), [recordings]);
  if (!recordings.length) return null;
  const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  return (
    <section className="sr-library" aria-labelledby="sr-lib-title">
      <div className="sr-library-head">
        <h2 id="sr-lib-title">Your recordings</h2>
        {usage && usage.quota > 0 && (
          <span className="fl-faint sr-usage" title="Space this site uses on your device, out of what the browser allows">
            <HardDrive aria-hidden="true" />
            {formatBytes(usage.usage)} of {formatBytes(usage.quota)} used
          </span>
        )}
      </div>
      <ul className="sr-library-list">
        {recordings.map((r) => (
          <li key={r.id} className="sr-item">
            <button type="button" className="sr-item-open" onClick={() => void openReview(r)} title="Open">
              <span className="sr-item-thumb">{r.thumb ? <img src={r.thumb} alt="" /> : <Film aria-hidden="true" />}</span>
              <span className="sr-item-text">
                <strong>{r.name}</strong>
                <span className="fl-faint">
                  {date.format(r.createdAt)} · {formatDuration(r.duration)} · {formatBytes(r.size)}
                </span>
              </span>
            </button>
            <Button
              size="sm"
              variant="ghost"
              iconOnly
              icon={<Download />}
              title="Download"
              onClick={async () => {
                const f = await openRecording(r);
                if (f) downloadFile(f, fileName(r));
              }}
            />
            <DeleteButton onDelete={() => void remove(r)} />
          </li>
        ))}
      </ul>
    </section>
  );
}

function DeleteButton({ onDelete }: { onDelete: () => void }) {
  const [armed, setArmed] = useState(false);
  useEffect(() => {
    if (!armed) return;
    const id = setTimeout(() => setArmed(false), 3000);
    return () => clearTimeout(id);
  }, [armed]);
  return armed ? (
    <Button size="sm" variant="danger" onClick={onDelete}>
      Delete?
    </Button>
  ) : (
    <Button size="sm" variant="ghost" iconOnly icon={<Trash2 />} title="Delete" onClick={() => setArmed(true)} />
  );
}
