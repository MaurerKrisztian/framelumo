/**
 * Checks for the browser features the tools rely on, so a tool can explain up front what won't
 * work instead of failing halfway through a job. No Mediabunny here: plain feature detection.
 */
import { storageSupported } from './storage';

export type Capability =
  /** WebCodecs video encoding (H.264, VP9 or AV1 at 720p). */
  | 'video-encode'
  /** WebCodecs video decoding. */
  | 'video-decode'
  /** WebCodecs audio decoding (encoders fall back to WebAssembly). */
  | 'audio-decode'
  /** Origin Private File System, for large files and passing files between tools. */
  | 'storage'
  /** WebGPU, for fast on-device AI. */
  | 'webgpu'
  /** WebAssembly with SIMD, for AI and audio processing on the CPU. */
  | 'wasm-simd'
  | 'offscreen-canvas'
  | 'screen-capture'
  | 'webp-encode'
  | 'avif-encode'
  /** WebGL 2, for drawing and image processing on the graphics card. */
  | 'webgl2';

export interface SupportIssue {
  capability: Capability;
  /** Required features block the tool; optional ones only make it slower or limit options. */
  required: boolean;
  title: string;
  message: string;
}

const MESSAGES: Record<Capability, { title: string; required: string; optional: string }> = {
  'video-encode': {
    title: 'Your browser can’t encode video',
    required: 'This tool needs WebCodecs video encoding. Use a recent Chrome, Edge or Safari, or Firefox 130 or newer.',
    optional: 'Saving as video isn’t available in this browser. Use a recent Chrome, Edge or Safari for video output.',
  },
  'video-decode': {
    title: 'Your browser can’t decode video',
    required: 'This tool needs WebCodecs to read video frames. Use a recent Chrome, Edge, Firefox or Safari.',
    optional: 'Video files can’t be previewed frame by frame in this browser.',
  },
  'audio-decode': {
    title: 'Your browser can’t decode audio',
    required: 'This tool needs WebCodecs audio decoding. Use a recent Chrome, Edge, Firefox or Safari.',
    optional: 'Some audio formats may not open in this browser. WAV files always work.',
  },
  storage: {
    title: 'On-device storage is unavailable',
    required: 'This tool needs the browser’s file storage (it may be turned off in private windows). Open the tool in a normal window.',
    optional: 'Large files are kept in memory and files can’t be passed between tools (private windows often turn storage off).',
  },
  webgpu: {
    title: 'No GPU acceleration',
    required: 'This tool needs WebGPU. Use a recent Chrome or Edge.',
    optional: 'The AI runs on your processor instead of the graphics card, so it is slower. Chrome or Edge with WebGPU is fastest.',
  },
  'wasm-simd': {
    title: 'Your browser is too old',
    required: 'This tool needs WebAssembly SIMD. Update your browser to a recent version.',
    optional: 'Processing runs in a slower mode. Updating your browser makes it faster.',
  },
  'offscreen-canvas': {
    title: 'Your browser is missing OffscreenCanvas',
    required: 'This tool draws video frames with OffscreenCanvas. Use a recent Chrome, Edge, Firefox or Safari.',
    optional: 'Some previews may be slower in this browser.',
  },
  'screen-capture': {
    title: 'Screen recording isn’t available',
    required: 'This browser can’t capture the screen. Use Chrome, Edge or Firefox on a computer.',
    optional: 'Screen capture isn’t available here; camera and microphone may still work.',
  },
  'webp-encode': {
    title: 'WebP output isn’t available',
    required: 'This browser can’t create WebP images. Use a recent Chrome, Edge, Firefox or Safari.',
    optional: 'This browser can’t create WebP images, so that format is turned off.',
  },
  webgl2: {
    title: 'Graphics acceleration is off',
    required: 'This tool needs WebGL 2 to draw with your graphics card. Turn on hardware acceleration in your browser’s settings, or update the browser.',
    optional: 'Previews are slower without WebGL 2. Turning on hardware acceleration in the browser settings helps.',
  },
  'avif-encode': {
    title: 'AVIF output isn’t available',
    required: 'This browser can’t create AVIF images. Use a recent Chrome or Edge.',
    optional: 'This browser can’t create AVIF images, so that format is turned off. Chrome and Edge can.',
  },
};

const SIMD_PROBE = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11]);

async function canEncodeImage(type: string): Promise<boolean> {
  try {
    const canvas = document.createElement('canvas');
    canvas.width = 2;
    canvas.height = 2;
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, 0.8));
    return blob?.type === type;
  } catch {
    return false;
  }
}

async function videoEncodeSupported(): Promise<boolean> {
  if (typeof VideoEncoder === 'undefined' || typeof VideoFrame === 'undefined') return false;
  for (const codec of ['avc1.42001f', 'vp09.00.10.08', 'av01.0.04M.08']) {
    try {
      const r = await VideoEncoder.isConfigSupported({ codec, width: 1280, height: 720, bitrate: 2_000_000, framerate: 30 });
      if (r.supported) return true;
    } catch {
      /* try the next codec */
    }
  }
  return false;
}

const cache = new Map<Capability, Promise<boolean>>();

/** True when the browser has the capability. Results are cached. */
export function hasCapability(c: Capability): Promise<boolean> {
  let hit = cache.get(c);
  if (hit) return hit;
  hit = (async () => {
    try {
      switch (c) {
        case 'video-encode':
          return await videoEncodeSupported();
        case 'video-decode':
          return typeof VideoDecoder !== 'undefined';
        case 'audio-decode':
          return typeof AudioDecoder !== 'undefined';
        case 'storage':
          return await storageSupported();
        case 'webgpu': {
          const gpu = (navigator as Navigator & { gpu?: { requestAdapter(): Promise<unknown> } }).gpu;
          return !!(gpu && (await gpu.requestAdapter()));
        }
        case 'wasm-simd':
          return typeof WebAssembly !== 'undefined' && WebAssembly.validate(SIMD_PROBE);
        case 'offscreen-canvas':
          return typeof OffscreenCanvas !== 'undefined';
        case 'screen-capture':
          return !!navigator.mediaDevices?.getDisplayMedia;
        case 'webp-encode':
          return await canEncodeImage('image/webp');
        case 'avif-encode':
          return await canEncodeImage('image/avif');
        case 'webgl2': {
          const canvas = document.createElement('canvas');
          const gl = canvas.getContext('webgl2');
          gl?.getExtension('WEBGL_lose_context')?.loseContext();
          return !!gl;
        }
      }
    } catch {
      return false;
    }
  })();
  cache.set(c, hit);
  return hit;
}

/** Lists the missing features, required ones first. Empty when everything is there. */
export async function checkSupport(required: Capability[], optional: Capability[] = []): Promise<SupportIssue[]> {
  const all = [...required.map((c) => ({ c, required: true })), ...optional.filter((c) => !required.includes(c)).map((c) => ({ c, required: false }))];
  const results = await Promise.all(all.map(async ({ c, required: req }) => ({ c, req, ok: await hasCapability(c) })));
  return results
    .filter((r) => !r.ok)
    .map((r) => ({ capability: r.c, required: r.req, title: MESSAGES[r.c].title, message: r.req ? MESSAGES[r.c].required : MESSAGES[r.c].optional }));
}
