import { AudioLines, Clapperboard, Cpu, FolderOpen, Lock, Scissors, Sparkles, Wand2 } from 'lucide-react';
import { useState } from 'react';
import { importFiles } from '../../state/actions';
import { useEditor } from '../../state/store';
import { cls } from '../common/controls';
import { openFilePicker } from '../panels/MediaPanel';

export function EmptyState({ compact }: { compact?: boolean }) {
  const [over, setOver] = useState(false);
  const [sample, setSample] = useState<number | null>(null);
  const importing = useEditor((s) => s.importing);

  const trySample = async () => {
    try {
      setSample(0);
      const { generateSampleVideo } = await import('../../media/sample');
      const file = await generateSampleVideo((p) => setSample(p));
      await importFiles([file], { addToTimeline: true });
    } catch (e) {
      useEditor.getState().toast('error', `Could not create the sample: ${(e as Error).message}`);
    } finally {
      setSample(null);
    }
  };

  return (
    <div
      className="empty-state"
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        if (e.dataTransfer.files.length) void importFiles(e.dataTransfer.files, { addToTimeline: true });
      }}
    >
      <div className={cls('empty-card', over && 'over')}>
        <div className="empty-icon">
          <Clapperboard size={30} />
        </div>
        <h2>{compact ? 'Drag media to the timeline' : 'Drop a video, audio or image to start'}</h2>
        <p>
          {compact
            ? 'Your media is in the library on the left. Drag it onto the timeline, or press + on a clip.'
            : 'Cut, trim, merge and export right here in your browser. Your files never leave your device.'}
        </p>
        <div className="empty-actions">
          <button type="button" className="btn primary large" onClick={() => openFilePicker({ addToTimeline: true })} disabled={importing > 0}>
            <FolderOpen size={17} /> {importing > 0 ? 'Importing…' : 'Open files'}
          </button>
          {!compact && (
            <button type="button" className="btn large" onClick={() => void trySample()} disabled={sample !== null}>
              <Wand2 size={17} /> {sample !== null ? `Creating sample… ${Math.round(sample * 100)}%` : 'Try a sample video'}
            </button>
          )}
        </div>
        {!compact && (
          <div className="feature-row">
            <span className="feature-chip">
              <Lock size={11} /> 100% private
            </span>
            <span className="feature-chip">
              <Cpu size={11} /> GPU accelerated
            </span>
            <span className="feature-chip">
              <Scissors size={11} /> Lossless cutting
            </span>
            <span className="feature-chip">
              <Sparkles size={11} /> Effects & transitions
            </span>
            <span className="feature-chip">
              <AudioLines size={11} /> MP4 · WebM · GIF · MP3 · WAV
            </span>
          </div>
        )}
      </div>
    </div>
  );
}
