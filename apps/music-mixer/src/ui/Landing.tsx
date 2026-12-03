import { useState } from 'react';
import { AudioLines, Disc3, FolderOpen, Gauge, HardDrive, Infinity as InfinityIcon, KeyRound, ListMusic, Lock, Trash2, Upload } from 'lucide-react';
import { Button, LibraryDialog, type LibraryImport } from '@framelumo/ui';
import { READABLE_TEXT } from '../accept';
import { canPickFolder, canRemember, pickFolder, pickSongs, type Picked } from '../files';
import { mixer, useMixer } from '../store';
import { formatLength } from './format';

export function Landing({ onAdd, library }: { onAdd: (songs: Picked[]) => void; library: LibraryImport }) {
  const mixes = useMixer((s) => s.mixes);
  const [libraryOpen, setLibraryOpen] = useState(false);
  const choose = async () => onAdd(await pickSongs());
  const folder = async () => {
    const songs = await pickFolder();
    if (songs.length) onAdd(songs);
  };
  return (
    <div className="mx-landing">
      <div className="fl-hero">
        <h2>
          Mix your songs into <span className="fl-grad">one seamless set</span>
        </h2>
        <p>Drop in a playlist. Tempo, beats and key are found for you, songs are put in a smooth order and blended on the beat, like a DJ would. Export hours of music in minutes, right in your browser.</p>
      </div>
      <div
        className="fl-drop mx-drop"
        role="button"
        tabIndex={0}
        onClick={() => void choose()}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            void choose();
          }
        }}
      >
        <div className="fl-drop-icon">
          <Disc3 />
        </div>
        <div>
          <div className="fl-drop-title">Drop songs or a folder here</div>
          <div className="fl-drop-hint">or click to choose · add as many as you like</div>
        </div>
        <span className="fl-btn fl-btn-primary fl-btn-lg" aria-hidden="true">
          <Upload /> Choose songs
        </span>
        <div className="fl-drop-formats">Reads {READABLE_TEXT}</div>
      </div>
      <div className="mx-landing-or">
        {canPickFolder() && (
          <Button variant="secondary" icon={<FolderOpen />} onClick={() => void folder()}>
            Add a whole folder
          </Button>
        )}
        <Button variant="ghost" icon={<HardDrive />} onClick={() => setLibraryOpen(true)}>
          From My files
        </Button>
      </div>
      <LibraryDialog open={libraryOpen} onClose={() => setLibraryOpen(false)} from="music-mixer" importTo={library} />
      {!!mixes?.length && (
        <section className="mx-saved fl-panel" aria-label="Your mixes">
          <div className="fl-panel-head">
            <h3>Your mixes</h3>
            <span className="fl-dim">{canRemember() ? 'Songs open again from where they are on your device.' : 'Point at the songs again to reopen a mix.'}</span>
          </div>
          <ul>
            {mixes.map((m) => (
              <li key={m.id}>
                <button type="button" className="mx-saved-open" onClick={() => void mixer.openMix(m.id)}>
                  <ListMusic aria-hidden="true" />
                  <span className="mx-saved-name">{m.name}</span>
                  <span className="fl-dim fl-num">
                    {m.songs} {m.songs === 1 ? 'song' : 'songs'}
                    {m.duration > 0 && ` · ${formatLength(m.duration)}`}
                  </span>
                  <span className="fl-faint mx-saved-date">{new Date(m.updatedAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}</span>
                </button>
                <Button
                  variant="ghost"
                  size="sm"
                  iconOnly
                  icon={<Trash2 />}
                  title={`Delete “${m.name}”`}
                  onClick={() => {
                    if (confirm(`Delete the mix “${m.name}”? The songs themselves stay where they are.`)) void mixer.deleteMix(m.id);
                  }}
                />
              </li>
            ))}
          </ul>
        </section>
      )}
      <ul className="fl-features">
        <li className="fl-feature">
          <Gauge aria-hidden="true" />
          <div>
            <h3>Beat-matched for you</h3>
            <p>Tempo and downbeats are detected in every song, and each transition lines the beats up bar for bar, then glides back to the song’s own tempo.</p>
          </div>
        </li>
        <li className="fl-feature">
          <AudioLines aria-hidden="true" />
          <div>
            <h3>DJ transitions</h3>
            <p>Blend, bass swap, filter sweep, echo out, cut or a gap. The mixer picks one for every pair of songs; change any of them with a click.</p>
          </div>
        </li>
        <li className="fl-feature">
          <KeyRound aria-hidden="true" />
          <div>
            <h3>Smooth order, even loudness</h3>
            <p>One click orders the songs by tempo and harmonic key (Camelot). Every song is brought to the same loudness, and a limiter keeps the peaks clean.</p>
          </div>
        </li>
        <li className="fl-feature">
          <InfinityIcon aria-hidden="true" />
          <div>
            <h3>Hours long, minutes to export</h3>
            <p>Songs are streamed from your disk, never loaded whole, so a two-hour set exports as MP3, WAV, M4A, OGG or FLAC in a few minutes, with a tracklist and CUE sheet.</p>
          </div>
        </li>
        <li className="fl-feature">
          <ListMusic aria-hidden="true" />
          <div>
            <h3>Remembers your mixes</h3>
            <p>Mixes save themselves. Come back later and they open again with the songs read from where they are on your device; nothing is copied.</p>
          </div>
        </li>
        <li className="fl-feature">
          <Lock aria-hidden="true" />
          <div>
            <h3>Private</h3>
            <p>Everything runs on your device. Your music is never uploaded, and the mixer works offline once it has loaded.</p>
          </div>
        </li>
      </ul>
    </div>
  );
}
