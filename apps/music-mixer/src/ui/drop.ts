/**
 * Page-wide dropping of songs and folders. Unlike the shared drop hook it keeps the browser's file
 * handles (Chrome, Edge), so the mixer can open the same files again on the next visit.
 */
import { useEffect, useRef, useState } from 'react';
import { readDrop, type Picked } from '../files';

const hasFiles = (e: DragEvent) => !!e.dataTransfer && [...e.dataTransfer.types].includes('Files');

export function useSongDrop(onSongs: (songs: Picked[]) => void, disabled = false): boolean {
  const [over, setOver] = useState(false);
  const cb = useRef({ onSongs, disabled });
  cb.current = { onSongs, disabled };
  useEffect(() => {
    let depth = 0;
    const enter = (e: DragEvent) => {
      if (!hasFiles(e) || cb.current.disabled) return;
      e.preventDefault();
      depth++;
      setOver(true);
    };
    const overFn = (e: DragEvent) => {
      if (!hasFiles(e) || cb.current.disabled) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    };
    const leave = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth = Math.max(0, depth - 1);
      if (!depth) setOver(false);
    };
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      setOver(false);
      if (cb.current.disabled || !e.dataTransfer) return;
      void readDrop(e.dataTransfer).then((songs) => cb.current.onSongs(songs));
    };
    window.addEventListener('dragenter', enter);
    window.addEventListener('dragover', overFn);
    window.addEventListener('dragleave', leave);
    window.addEventListener('drop', drop);
    return () => {
      window.removeEventListener('dragenter', enter);
      window.removeEventListener('dragover', overFn);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('drop', drop);
    };
  }, []);
  return over;
}
