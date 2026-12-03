/** File types the mixer takes (any audio, and the sound of videos). No Mediabunny here. */
export const AUDIO_EXTENSIONS = ['.mp3', '.wav', '.m4a', '.aac', '.flac', '.ogg', '.oga', '.opus', '.weba', '.aif', '.aiff', '.mp4', '.m4v', '.mov', '.webm', '.mkv'];

export const MEDIA_TYPES = `audio/*,${AUDIO_EXTENSIONS.join(',')}`;

export const READABLE_TEXT = 'MP3, WAV, M4A, AAC, FLAC, OGG and Opus, and the sound of videos';

/** True for files the mixer can try to read (by type or extension). */
export function isAudioFile(f: { name: string; type?: string }): boolean {
  const name = f.name.toLowerCase();
  if (name.startsWith('._')) return false;
  if (f.type?.startsWith('audio/')) return true;
  return AUDIO_EXTENSIONS.some((e) => name.endsWith(e));
}
