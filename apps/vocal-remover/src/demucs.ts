/**
 * The signal processing around HT-Demucs (Hybrid Transformer Demucs, Meta AI, MIT license):
 * the spectrogram going in, the spectrogram coming out turned back into sound, and how 7.8-second
 * pieces of a long song are blended into one.
 *
 * The ONNX model leaves the short-time Fourier transforms out of its graph (they don't export well),
 * so they are done here exactly like `torch.stft` / `torch.istft` with `normalized=True`, a periodic
 * Hann window and HT-Demucs's own padding (`_spec` / `_ispec` in demucs/htdemucs.py). The steps
 * follow demucs-web (MIT) by timcsy; the FFT does both stereo channels at once (two real signals in
 * one complex transform), which halves the work.
 *
 * No DOM use: runs in the worker, and in tests.
 */

export const SAMPLE_RATE = 44100;
export const NFFT = 4096;
export const HOP = 1024;
/** Samples per model run: 7.8 s, the length HT-Demucs was trained on. */
export const SEGMENT = 343980;
export const BINS = NFFT / 2; // the Nyquist bin is dropped
export const FRAMES = Math.ceil(SEGMENT / HOP); // 336
/** Pieces overlap by a quarter and are blended with triangular weights, as in demucs.apply. */
export const STRIDE = Math.round(SEGMENT * 0.75);
export const STEMS = ['drums', 'bass', 'other', 'vocals'] as const;
export type Stem = (typeof STEMS)[number];

const PAD = (HOP / 2) * 3; // 1536
const PAD_RIGHT = PAD + FRAMES * HOP - SEGMENT; // 1620
const CENTER = NFFT / 2;
/** Frames of the padded signal: the model sees frames 2 … 337. */
const ALL_FRAMES = (SEGMENT + PAD + PAD_RIGHT) / HOP + 1; // 340
const FRAME_OFFSET = 2;
const ISTFT_LENGTH = (ALL_FRAMES - 1) * HOP + NFFT;

// ---------------------------------------------------------------------------
// FFT (radix-2, in place, size 4096)
// ---------------------------------------------------------------------------

const LOG2 = Math.log2(NFFT);
const REV = new Uint32Array(NFFT);
for (let i = 0; i < NFFT; i++) {
  let r = 0;
  for (let b = 0, x = i; b < LOG2; b++, x >>= 1) r = (r << 1) | (x & 1);
  REV[i] = r;
}
const COS = new Float64Array(NFFT / 2);
const SIN = new Float64Array(NFFT / 2);
for (let k = 0; k < NFFT / 2; k++) {
  COS[k] = Math.cos((2 * Math.PI * k) / NFFT);
  SIN[k] = Math.sin((2 * Math.PI * k) / NFFT);
}

/** In-place complex FFT of `re`/`im` (size NFFT). `inverse` conjugates the twiddles (no 1/N). */
function fft(re: Float64Array, im: Float64Array, inverse: boolean) {
  for (let i = 0; i < NFFT; i++) {
    const j = REV[i];
    if (j > i) {
      let t = re[i];
      re[i] = re[j];
      re[j] = t;
      t = im[i];
      im[i] = im[j];
      im[j] = t;
    }
  }
  const sign = inverse ? 1 : -1;
  for (let size = 2; size <= NFFT; size <<= 1) {
    const half = size >> 1;
    const step = NFFT / size;
    for (let i = 0; i < NFFT; i += size) {
      for (let j = 0, k = 0; j < half; j++, k += step) {
        const wr = COS[k];
        const wi = sign * SIN[k];
        const a = i + j;
        const b = a + half;
        const xr = re[b] * wr - im[b] * wi;
        const xi = re[b] * wi + im[b] * wr;
        re[b] = re[a] - xr;
        im[b] = im[a] - xi;
        re[a] += xr;
        im[a] += xi;
      }
    }
  }
}

/** Periodic Hann window, as `torch.hann_window(NFFT)`. */
const WINDOW = new Float64Array(NFFT);
for (let i = 0; i < NFFT; i++) WINDOW[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / NFFT);

/** 1 / Σ window² of the overlap-add, over the part of the iSTFT output that is kept. */
const INV_WSUM = (() => {
  const sum = new Float64Array(ISTFT_LENGTH);
  for (let f = 0; f < ALL_FRAMES; f++) for (let i = 0; i < NFFT; i++) sum[f * HOP + i] += WINDOW[i] * WINDOW[i];
  const out = new Float64Array(SEGMENT);
  for (let i = 0; i < SEGMENT; i++) {
    const s = sum[CENTER + PAD + i];
    out[i] = s > 1e-10 ? 1 / s : 0;
  }
  return out;
})();

// ---------------------------------------------------------------------------
// Spectrogram in
// ---------------------------------------------------------------------------

/** `torch.nn.functional.pad(x, (left, right), mode='reflect')` for one channel. */
function reflectPad(x: Float32Array | Float64Array, left: number, right: number): Float64Array {
  const n = x.length;
  const out = new Float64Array(left + n + right);
  for (let i = 0; i < left; i++) out[i] = x[Math.min(left - i, n - 1)];
  out.set(x, left);
  for (let i = 0; i < right; i++) out[left + n + i] = x[Math.max(0, n - 2 - i)];
  return out;
}

const scratchRe = new Float64Array(NFFT);
const scratchIm = new Float64Array(NFFT);

/**
 * The model's `mag` input for one 7.8 s piece: the complex spectrogram of each channel as
 * [L.real, L.imag, R.real, R.imag] × 2048 bins × 336 frames (not normalised: the model does that).
 * `left`/`right` hold exactly SEGMENT samples.
 */
export function spectrogram(left: Float32Array, right: Float32Array): Float32Array {
  // HT-Demucs pads by 1.5 hops (reflect), then torch.stft(center=True) pads by NFFT/2 (reflect).
  const l = reflectPad(reflectPad(left, PAD, PAD_RIGHT), CENTER, CENTER);
  const r = reflectPad(reflectPad(right, PAD, PAD_RIGHT), CENTER, CENTER);
  const plane = BINS * FRAMES;
  const out = new Float32Array(4 * plane);
  const scale = 1 / Math.sqrt(NFFT);
  for (let f = 0; f < FRAMES; f++) {
    const start = (f + FRAME_OFFSET) * HOP;
    // Two real signals in one transform: z = l + i·r.
    for (let i = 0; i < NFFT; i++) {
      scratchRe[i] = l[start + i] * WINDOW[i];
      scratchIm[i] = r[start + i] * WINDOW[i];
    }
    fft(scratchRe, scratchIm, false);
    for (let k = 0; k < BINS; k++) {
      const nk = k === 0 ? 0 : NFFT - k;
      const zr = scratchRe[k];
      const zi = scratchIm[k];
      const cr = scratchRe[nk];
      const ci = -scratchIm[nk];
      // L = (Z(k) + conj Z(N-k)) / 2, R = (Z(k) − conj Z(N-k)) / 2i
      const idx = k * FRAMES + f;
      out[idx] = ((zr + cr) / 2) * scale;
      out[plane + idx] = ((zi + ci) / 2) * scale;
      out[2 * plane + idx] = ((zi - ci) / 2) * scale;
      out[3 * plane + idx] = (-(zr - cr) / 2) * scale;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// Sound out
// ---------------------------------------------------------------------------

/**
 * Turns one stem's spectrogram from the model (`freq`, [L.re, L.im, R.re, R.im] × bins × frames,
 * already summed over the stems wanted) back into SEGMENT samples per channel, as HT-Demucs's
 * `_ispec`: two empty frames on each side, the Nyquist bin back as zero, `torch.istft`, and the
 * 1.5-hop padding cut off again. Adds the result to `outL`/`outR`.
 */
const ACC = new Float64Array(2 * ISTFT_LENGTH);

export function addInverse(spec: Float32Array, outL: Float32Array, outR: Float32Array) {
  const plane = BINS * FRAMES;
  const acc = ACC;
  acc.fill(0);
  const scale = Math.sqrt(NFFT) / NFFT; // istft(normalized=True) and the 1/N of the inverse FFT
  for (let f = 0; f < FRAMES; f++) {
    // Pack both channels: Z(k) = L(k) + i·R(k), with each spectrum's Hermitian half filled in.
    scratchRe.fill(0);
    scratchIm.fill(0);
    for (let k = 0; k < BINS; k++) {
      const idx = k * FRAMES + f;
      const lr = spec[idx];
      const li = spec[plane + idx];
      const rr = spec[2 * plane + idx];
      const ri = spec[3 * plane + idx];
      scratchRe[k] = lr - ri;
      scratchIm[k] = li + rr;
      if (k > 0) {
        // conj(L(k)) + i·conj(R(k)) at N−k
        scratchRe[NFFT - k] = lr + ri;
        scratchIm[NFFT - k] = -li + rr;
      }
    }
    fft(scratchRe, scratchIm, true);
    const start = (f + FRAME_OFFSET) * HOP;
    for (let i = 0; i < NFFT; i++) {
      const w = WINDOW[i] * scale;
      acc[start + i] += scratchRe[i] * w;
      acc[ISTFT_LENGTH + start + i] += scratchIm[i] * w;
    }
  }
  const from = CENTER + PAD;
  for (let i = 0; i < SEGMENT; i++) {
    outL[i] += acc[from + i] * INV_WSUM[i];
    outR[i] += acc[ISTFT_LENGTH + from + i] * INV_WSUM[i];
  }
}

// ---------------------------------------------------------------------------
// Blending pieces
// ---------------------------------------------------------------------------

/** Triangular weights over a piece (demucs.apply with transition_power = 1). */
export const BLEND = (() => {
  const w = new Float32Array(SEGMENT);
  const half = Math.floor(SEGMENT / 2);
  for (let i = 0; i < SEGMENT; i++) w[i] = (i < half ? i + 1 : SEGMENT - i) / half;
  return w;
})();

/** Number of model runs for a track of `frames` samples. */
export const pieceCount = (frames: number): number => Math.max(1, Math.ceil(Math.max(0, frames - SEGMENT) / STRIDE) + 1);
