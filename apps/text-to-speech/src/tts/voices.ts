/**
 * The voices on offer. Two open models run on the device:
 *
 * - Kokoro 82M (Apache-2.0, onnx-community/Kokoro-82M-v1.0-ONNX): the most natural English voices,
 *   American and British. Text is turned into phonemes with eSpeak NG first.
 * - Supertonic 2 (OpenRAIL, onnx-community/Supertonic-TTS-2-ONNX): very fast, 44.1 kHz, reads
 *   English, Spanish, French, Portuguese and Korean directly (no phonemizer).
 */

export type Engine = 'kokoro' | 'supertonic';
export type LangId = 'en-us' | 'en-gb' | 'es' | 'fr' | 'pt' | 'ko';

export interface Voice {
  /** Unique id, e.g. "af_heart" (Kokoro) or "supertonic:es:F1". */
  id: string;
  engine: Engine;
  name: string;
  lang: LangId;
  gender: 'female' | 'male';
  /** Short description shown on the card. */
  style?: string;
  /** Quality grade from the model's authors (Kokoro), A best. */
  grade?: string;
  /** Model-side voice name (Kokoro voice file, Supertonic style file). */
  key: string;
}

export const LANGUAGES: { id: LangId; label: string; short: string }[] = [
  { id: 'en-us', label: 'English (US)', short: 'English (US)' },
  { id: 'en-gb', label: 'English (UK)', short: 'English (UK)' },
  { id: 'es', label: 'Spanish', short: 'Español' },
  { id: 'fr', label: 'French', short: 'Français' },
  { id: 'pt', label: 'Portuguese', short: 'Português' },
  { id: 'ko', label: 'Korean', short: '한국어' },
];

export const isLang = (v: unknown): v is LangId => LANGUAGES.some((l) => l.id === v);

const kokoro = (key: string, name: string, lang: LangId, gender: Voice['gender'], grade: string, style?: string): Voice => ({ id: key, key, engine: 'kokoro', name, lang, gender, grade, style });

/** Kokoro voices, best first within each accent (grades from the model card). */
const KOKORO: Voice[] = [
  kokoro('af_heart', 'Heart', 'en-us', 'female', 'A', 'Warm and expressive'),
  kokoro('af_bella', 'Bella', 'en-us', 'female', 'A-', 'Bright and lively'),
  kokoro('af_nicole', 'Nicole', 'en-us', 'female', 'B-', 'Soft, close-mic'),
  kokoro('af_aoede', 'Aoede', 'en-us', 'female', 'C+', 'Calm'),
  kokoro('af_kore', 'Kore', 'en-us', 'female', 'C+', 'Clear'),
  kokoro('af_sarah', 'Sarah', 'en-us', 'female', 'C+', 'Friendly'),
  kokoro('af_alloy', 'Alloy', 'en-us', 'female', 'C', 'Even'),
  kokoro('af_nova', 'Nova', 'en-us', 'female', 'C', 'Crisp'),
  kokoro('af_sky', 'Sky', 'en-us', 'female', 'C-', 'Light'),
  kokoro('am_michael', 'Michael', 'en-us', 'male', 'C+', 'Steady narrator'),
  kokoro('am_fenrir', 'Fenrir', 'en-us', 'male', 'C+', 'Deep'),
  kokoro('am_puck', 'Puck', 'en-us', 'male', 'C+', 'Playful'),
  kokoro('am_echo', 'Echo', 'en-us', 'male', 'D', 'Relaxed'),
  kokoro('am_eric', 'Eric', 'en-us', 'male', 'D', 'Confident'),
  kokoro('am_liam', 'Liam', 'en-us', 'male', 'D', 'Young'),
  kokoro('am_onyx', 'Onyx', 'en-us', 'male', 'D', 'Low'),
  kokoro('bf_emma', 'Emma', 'en-gb', 'female', 'B-', 'Polished'),
  kokoro('bf_isabella', 'Isabella', 'en-gb', 'female', 'C', 'Warm'),
  kokoro('bf_alice', 'Alice', 'en-gb', 'female', 'D', 'Bright'),
  kokoro('bf_lily', 'Lily', 'en-gb', 'female', 'D', 'Gentle'),
  kokoro('bm_george', 'George', 'en-gb', 'male', 'C', 'Classic narrator'),
  kokoro('bm_fable', 'Fable', 'en-gb', 'male', 'C', 'Storyteller'),
  kokoro('bm_lewis', 'Lewis', 'en-gb', 'male', 'D+', 'Deep'),
  kokoro('bm_daniel', 'Daniel', 'en-gb', 'male', 'D', 'Calm'),
];

// Supertonic ships ten unnamed speakers (F1–F5, M1–M5); the names are ours, to tell them apart.
const SUPERTONIC_STYLES: { key: string; name: string; gender: Voice['gender']; style: string }[] = [
  { key: 'F1', name: 'Ava', gender: 'female', style: 'Natural' },
  { key: 'F2', name: 'Bianca', gender: 'female', style: 'Bright' },
  { key: 'F3', name: 'Clara', gender: 'female', style: 'Soft' },
  { key: 'F4', name: 'Daria', gender: 'female', style: 'Clear' },
  { key: 'F5', name: 'Elena', gender: 'female', style: 'Warm' },
  { key: 'M1', name: 'Marco', gender: 'male', style: 'Natural' },
  { key: 'M2', name: 'Nico', gender: 'male', style: 'Deep' },
  { key: 'M3', name: 'Oscar', gender: 'male', style: 'Calm' },
  { key: 'M4', name: 'Pablo', gender: 'male', style: 'Clear' },
  { key: 'M5', name: 'Ruben', gender: 'male', style: 'Warm' },
];

/** Supertonic voices: the same ten speakers in each of its languages. */
const SUPERTONIC: Voice[] = (['en-us', 'es', 'fr', 'pt', 'ko'] as LangId[]).flatMap((lang) =>
  SUPERTONIC_STYLES.map((s) => ({ id: `supertonic:${lang}:${s.key}`, key: s.key, engine: 'supertonic' as const, name: s.name, lang, gender: s.gender, style: s.style })),
);

export const VOICES: Voice[] = [...KOKORO, ...SUPERTONIC];
export const VOICE_MAP: Record<string, Voice> = Object.fromEntries(VOICES.map((v) => [v.id, v]));

/** Voices for a language: Kokoro first for English. */
export const voicesFor = (lang: LangId): Voice[] => VOICES.filter((v) => v.lang === lang);

export const DEFAULT_VOICE: Record<LangId, string> = {
  'en-us': 'af_heart',
  'en-gb': 'bf_emma',
  es: 'supertonic:es:F1',
  fr: 'supertonic:fr:F1',
  pt: 'supertonic:pt:F1',
  ko: 'supertonic:ko:F1',
};

/** Supertonic's language tag for a voice. */
export const supertonicLang = (lang: LangId): string => (lang === 'en-us' || lang === 'en-gb' ? 'en' : lang);

export const ENGINES: Record<Engine, { label: string; repo: string; sampleRate: number; cpu: { dtype: string; mb: number }; gpu: { dtype: string; mb: number }; license: string; blurb: string }> = {
  kokoro: { label: 'Kokoro', repo: 'onnx-community/Kokoro-82M-v1.0-ONNX', sampleRate: 24000, cpu: { dtype: 'q8', mb: 92 }, gpu: { dtype: 'fp32', mb: 326 }, license: 'Apache-2.0', blurb: 'Most natural English' },
  supertonic: { label: 'Supertonic 2', repo: 'onnx-community/Supertonic-TTS-2-ONNX', sampleRate: 44100, cpu: { dtype: 'fp32', mb: 262 }, gpu: { dtype: 'fp32', mb: 262 }, license: 'OpenRAIL', blurb: 'Fast, five languages' },
};

/** Voices that sound clearly different, to hand out to the speakers of a dialogue. */
export function castVoices(lang: LangId, count: number): string[] {
  const list = voicesFor(lang);
  const female = list.filter((v) => v.gender === 'female');
  const male = list.filter((v) => v.gender === 'male');
  const out: string[] = [];
  for (let i = 0; out.length < count && i < list.length; i++) {
    const pick = (i % 2 === 0 ? female[Math.floor(i / 2)] : male[Math.floor(i / 2)]) ?? list[i];
    if (pick && !out.includes(pick.id)) out.push(pick.id);
  }
  while (out.length < count) out.push(list[out.length % list.length].id);
  return out;
}

/** A short line each voice reads as its preview. */
export function previewLine(voice: Voice): string {
  switch (voice.lang) {
    case 'es':
      return `Hola, soy ${voice.name}. Así sonará tu texto.`;
    case 'fr':
      return `Bonjour, je suis ${voice.name}. Voici comment votre texte va sonner.`;
    case 'pt':
      return `Olá, eu sou ${voice.name}. É assim que o seu texto vai soar.`;
    case 'ko':
      return `안녕하세요, 저는 ${voice.name}입니다. 이렇게 읽어 드릴게요.`;
    default:
      return `Hi, I'm ${voice.name}. This is how your text will sound.`;
  }
}
