/**
 * The OCR models (PaddleOCR, Apache-2.0): ONNX exports published by PaddlePaddle on Hugging Face,
 * pinned to a revision. Text is found by a PP-OCRv6 detection model (the medium one for "best",
 * which finds small, faint and tightly packed text the small one misses) and read by a recognition
 * model for the chosen script: PP-OCRv6 small for Latin-script languages, Chinese and Japanese
 * (the medium one reads accented letters worse, four times slower), and PP-OCRv5 models for other
 * scripts. Two small classifiers turn sideways pages and upside-down lines around. No DOM use: the
 * worker imports it.
 */
import type { DetOptions } from './det';

const HF = 'https://huggingface.co/PaddlePaddle';
const file = (repo: string, rev: string, name: string) => `${HF}/${repo}/resolve/${rev}/${name}`;

export interface ModelFile {
  /** The ONNX model. */
  url: string;
  /** Download size in MB (shown before the first download). */
  mb: number;
}

export interface RecModel extends ModelFile {
  /** The model's `inference.yml`: holds the characters it knows. */
  config: string;
}

export type Quality = 'standard' | 'best';
export const isQuality = (v: unknown): v is Quality => v === 'standard' || v === 'best';

/** Text detection, per quality. */
export const DET: Record<Quality, ModelFile & { options: DetOptions }> = {
  standard: {
    url: file('PP-OCRv6_small_det_onnx', '28fe5895c24fd108c19eb3e8479f4ab385fbfc62', 'inference.onnx'),
    mb: 9.9,
    options: { thresh: 0.2, boxThresh: 0.45, unclipRatio: 1.4 },
  },
  best: {
    url: file('PP-OCRv6_medium_det_onnx', '61323801669c338b7891481ec7bac61ce31b576a', 'inference.onnx'),
    mb: 62,
    options: { thresh: 0.2, boxThresh: 0.45, unclipRatio: 1.4 },
  },
};

/** Upright or upside down, per line of text. */
export const TEXTLINE: ModelFile = { url: file('PP-LCNet_x0_25_textline_ori_onnx', 'aea1f18d97338aaf84b463f90192f2820524a00a', 'inference.onnx'), mb: 1 };

/** 0°, 90°, 180° or 270°, per page. */
export const DOC_ORIENTATION: ModelFile = { url: file('PP-LCNet_x1_0_doc_ori_onnx', '7330ab7039123e46af2dc03154b9969aa412c61d', 'inference.onnx'), mb: 6.8 };

export type LangId = 'auto' | 'cyrillic' | 'greek' | 'korean' | 'arabic' | 'devanagari' | 'thai' | 'tamil' | 'telugu';

export interface Lang {
  /** Shown in the language menu. */
  label: string;
  /** Languages it covers, for the menu's hint and for agents. */
  covers: string;
  /** Recognition model per quality (the same for both, so far: "best" finds more text, it reads it alike). */
  rec: Record<Quality, RecModel>;
  /** Read right to left. */
  rtl?: boolean;
}

const v5 = (name: string, rev: string, mb: number): RecModel => {
  const repo = `${name}_PP-OCRv5_mobile_rec_onnx`;
  return { url: file(repo, rev, 'inference.onnx'), config: file(repo, rev, 'inference.yml'), mb };
};
const both = (m: RecModel): Record<Quality, RecModel> => ({ standard: m, best: m });

export const LANGS: Record<LangId, Lang> = {
  auto: {
    label: 'English, European languages, Chinese, Japanese',
    covers:
      'English, Spanish, French, German, Italian, Portuguese, Dutch, Polish, Czech, Slovak, Hungarian, Romanian, Croatian, Slovenian, Serbian (Latin), Bosnian, Albanian, Danish, Norwegian, Swedish, Finnish, Icelandic, Estonian, Latvian, Lithuanian, Irish, Welsh, Maltese, Turkish, Azerbaijani, Uzbek, Indonesian, Malay, Tagalog, Swahili, Afrikaans, Latin, Esperanto, Chinese (simplified and traditional) and Japanese',
    rec: both({
      url: file('PP-OCRv6_small_rec_onnx', 'b8f84f0b80c529de40b4fbb3544b84fa7233a513', 'inference.onnx'),
      config: file('PP-OCRv6_small_rec_onnx', 'b8f84f0b80c529de40b4fbb3544b84fa7233a513', 'inference.yml'),
      mb: 21,
    }),
  },
  cyrillic: {
    label: 'Russian, Ukrainian and other Cyrillic',
    covers: 'Russian, Ukrainian, Belarusian, Bulgarian, Serbian (Cyrillic), Macedonian, Kazakh, Kyrgyz, Mongolian, Tajik and other languages written in Cyrillic, plus English',
    rec: both(v5('cyrillic', '2cef88145434beb8afa9dd82d77d799eb1ad7b29', 8)),
  },
  greek: { label: 'Greek', covers: 'Greek with its accents, plus English', rec: both(v5('el', '8152b89d2ee0e1d4c92decab75fe75e5e3d836b6', 7.8)) },
  korean: { label: 'Korean', covers: 'Korean (Hangul), plus English', rec: both(v5('korean', '5c6f574b8e2230adf4287b33e736d71b9fabd28e', 13.4)) },
  arabic: { label: 'Arabic, Persian, Urdu', covers: 'Arabic, Persian (Farsi), Urdu, Uyghur, Kurdish and Pashto, plus English and numbers', rec: both(v5('arabic', '14aaedcd75825982689ecf5cd64ab33ee083215a', 8)), rtl: true },
  devanagari: { label: 'Hindi, Marathi, Nepali', covers: 'Hindi, Marathi, Nepali, Sanskrit and other languages written in Devanagari, plus English', rec: both(v5('devanagari', '251aec19e36739540d35e2cc943f6aa7503b98e5', 7.9)) },
  thai: { label: 'Thai', covers: 'Thai, plus English', rec: both(v5('th', '1d4adbbafb1034a2fd6618498575b81ea7b69f69', 7.9)) },
  tamil: { label: 'Tamil', covers: 'Tamil, plus English', rec: both(v5('ta', '0db89798af0d5218fad9ea7ace0557526e9077f1', 7.9)) },
  telugu: { label: 'Telugu', covers: 'Telugu, plus English', rec: both(v5('te', 'f1197c83430241c58c64b0952b3a80366d04eeba', 7.9)) },
};

export const LANG_IDS = Object.keys(LANGS) as LangId[];
export const isLangId = (v: unknown): v is LangId => typeof v === 'string' && v in LANGS;

/** The language set that fits the browser's language best (the default one otherwise). */
export function langForLocale(locale: string | undefined): LangId {
  const l = (locale ?? '').toLowerCase().split(/[-_]/)[0];
  if (['ru', 'uk', 'be', 'bg', 'mk', 'kk', 'ky', 'mn', 'tg'].includes(l)) return 'cyrillic';
  if (l === 'sr' && /cyrl/i.test(locale ?? '')) return 'cyrillic';
  if (l === 'el') return 'greek';
  if (l === 'ko') return 'korean';
  if (['ar', 'fa', 'ur', 'ug', 'ps', 'ckb'].includes(l)) return 'arabic';
  if (['hi', 'mr', 'ne', 'sa'].includes(l)) return 'devanagari';
  if (l === 'th') return 'thai';
  if (l === 'ta') return 'tamil';
  if (l === 'te') return 'telugu';
  return 'auto';
}

/** Every file a language and quality needs, for the download size and the "downloaded" check. */
export function modelFiles(lang: LangId, quality: Quality): ModelFile[] {
  return [DET[quality], LANGS[lang].rec[quality], TEXTLINE, DOC_ORIENTATION];
}

/** Total download in MB. */
export const downloadMb = (lang: LangId, quality: Quality) => Math.round(modelFiles(lang, quality).reduce((s, f) => s + f.mb, 0));
