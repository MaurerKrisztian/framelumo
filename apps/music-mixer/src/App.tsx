import { useCallback, useEffect } from 'react';
import { AppShell, BrowserSupport, DropOverlay, Toaster, toast, useBeforeUnload, useIncomingFiles, useWebMcpTools, type LibraryImport } from '@framelumo/ui';
import { filterMedia } from '@framelumo/media/tools';
import { pageTitle } from '@framelumo/media/site';
import type { Picked } from './files';
import { mixer, useMixer } from './store';
import { useSongDrop } from './ui/drop';
import { Landing } from './ui/Landing';
import { MixerView } from './ui/MixerView';

const ACCENT: [string, string] = ['#2dd4bf', '#f59e0b'];

/** The tools for AI agents (WebMCP), loaded only in browsers that support it. */
const loadAgentTools = () => import('./webmcp');

export function App() {
  const hasMix = useMixer((s) => !!s.project?.tracks.length);
  const name = useMixer((s) => s.project?.name ?? null);
  const exporting = useMixer((s) => s.exporting);

  const addSongs = useCallback((songs: Picked[]) => {
    if (!songs.length) {
      toast('Those files aren’t songs the mixer can read.', { tone: 'error' });
      return;
    }
    void mixer.add(songs);
  }, []);
  const addFiles = useCallback(
    (files: File[]) => {
      const audio = filterMedia(files, ['audio', 'video']);
      addSongs(audio.map((file) => ({ file })));
    },
    [addSongs],
  );

  const library: LibraryImport = { accept: ['audio'], onFiles: addFiles, multiple: true };
  const dragging = useSongDrop(addSongs, exporting);
  useIncomingFiles((r) => addFiles(r.files));
  useBeforeUnload(exporting, 'The mix is still being exported.');
  useWebMcpTools(loadAgentTools, (m) => m.mixerTools(mixer));

  useEffect(() => {
    void mixer.loadMixes();
    void mixer.restoreLast();
    const save = () => void mixer.save();
    window.addEventListener('pagehide', save);
    return () => window.removeEventListener('pagehide', save);
  }, []);

  useEffect(() => {
    document.documentElement.classList.toggle('mx-wide', hasMix);
  }, [hasMix]);

  useEffect(() => {
    document.title = hasMix && name ? `${name} · Music Mixer · Framelumo` : pageTitle;
  }, [hasMix, name]);

  return (
    <AppShell title="Music Mixer" icon="./favicon.svg" accent={ACCENT} tool="music-mixer" library={exporting ? undefined : library}>
      <DropOverlay visible={dragging} label={hasMix ? 'Drop to add songs' : 'Drop songs to start a mix'} />
      <BrowserSupport required={['audio-decode']} optional={['storage']} />
      {hasMix ? <MixerView onAdd={addSongs} /> : <Landing onAdd={addSongs} library={library} />}
      <Toaster />
    </AppShell>
  );
}
