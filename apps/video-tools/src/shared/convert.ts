import type { FormatId } from '@framelumo/media';

export { convertWith as convertFile, type ExtraAudio } from '@framelumo/media';

/** Output container for a source file: keeps MP4/MOV/WebM/MKV, anything else becomes MP4. */
export function containerFor(name: string): Exclude<FormatId, 'gif'> {
  const ext = name.toLowerCase().split('.').pop() ?? '';
  if (ext === 'webm') return 'webm';
  if (ext === 'mkv') return 'mkv';
  if (ext === 'mov') return 'mov';
  return 'mp4';
}
