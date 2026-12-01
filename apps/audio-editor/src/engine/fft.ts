/**
 * Spectra of short windows of audio for the spectrogram: a Hann window and a real FFT (one complex
 * FFT of half the size, then split), with each bin's level in dB packed into a byte. Pure
 * TypeScript, so it runs in the spectrogram worker and in tests.
 */

/** Lowest level a byte can hold, in dB. */
export const DB_FLOOR = -127.5;

/** A stored byte as dB: 0.5 dB steps from -127.5 dB (byte 0) to 0 dB (byte 255). */
export const byteToDb = (b: number): number => b / 2 + DB_FLOOR;

export class SpectrumAnalyzer {
  /** Frequency bins per spectrum (half the window size). */
  readonly bins: number;
  private readonly half: number;
  private readonly window: Float32Array;
  private readonly re: Float64Array;
  private readonly im: Float64Array;
  private readonly rev: Uint32Array;
  /** Twiddles of the half-size FFT: cos/sin(2π t / half). */
  private readonly cos: Float64Array;
  private readonly sin: Float64Array;
  /** Split twiddles: cos/sin(2π k / size). */
  private readonly wc: Float64Array;
  private readonly ws: Float64Array;
  /** |X| of a full-scale sine centred on a bin (Hann window sums to size/2). */
  private readonly ref2: number;

  constructor(readonly size: number) {
    if (size < 8 || size & (size - 1)) throw new Error('The FFT size must be a power of two');
    const half = size / 2;
    this.half = half;
    this.bins = half;
    this.window = Float32Array.from({ length: size }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / size));
    this.re = new Float64Array(half);
    this.im = new Float64Array(half);
    const bits = Math.log2(half);
    this.rev = new Uint32Array(half);
    for (let i = 0; i < half; i++) {
      let r = 0;
      for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
      this.rev[i] = r;
    }
    this.cos = Float64Array.from({ length: half / 2 }, (_, t) => Math.cos((2 * Math.PI * t) / half));
    this.sin = Float64Array.from({ length: half / 2 }, (_, t) => Math.sin((2 * Math.PI * t) / half));
    this.wc = Float64Array.from({ length: half }, (_, k) => Math.cos((2 * Math.PI * k) / size));
    this.ws = Float64Array.from({ length: half }, (_, k) => Math.sin((2 * Math.PI * k) / size));
    this.ref2 = (size / 4) ** 2;
  }

  /**
   * The spectrum of `input[offset .. offset + size)` (samples outside the array count as silence),
   * written as `bins` bytes into `out` from `outOffset`. Bin k is k × sampleRate / size Hz.
   */
  analyze(input: Float32Array, offset: number, out: Uint8Array, outOffset: number): void {
    const H = this.half;
    const { re, im, window: w, rev, cos, sin, wc, ws } = this;
    const n = input.length;
    // Even samples as the real part, odd ones as the imaginary part, windowed, bit-reversed.
    for (let k = 0; k < H; k++) {
      const i0 = offset + 2 * k;
      const i1 = i0 + 1;
      const r = rev[k];
      re[r] = i0 >= 0 && i0 < n ? input[i0] * w[2 * k] : 0;
      im[r] = i1 >= 0 && i1 < n ? input[i1] * w[2 * k + 1] : 0;
    }
    // In-place radix-2 FFT of size H.
    for (let len = 2; len <= H; len <<= 1) {
      const halfLen = len >> 1;
      const step = H / len;
      for (let i = 0; i < H; i += len) {
        for (let j = 0, t = 0; j < halfLen; j++, t += step) {
          const c = cos[t];
          const s = sin[t];
          const p = i + j;
          const q = p + halfLen;
          // (re + i·im)·e^(-iθ)
          const tr = re[q] * c + im[q] * s;
          const ti = im[q] * c - re[q] * s;
          re[q] = re[p] - tr;
          im[q] = im[p] - ti;
          re[p] += tr;
          im[p] += ti;
        }
      }
    }
    // Split into the spectrum of the real signal: X[k] = E[k] + e^(-2πik/size)·O[k].
    const scale = 2 / Math.LN10;
    for (let k = 0; k < H; k++) {
      const m = k === 0 ? 0 : H - k;
      const zr = re[k];
      const zi = im[k];
      const cr = re[m];
      const ci = -im[m];
      const er = (zr + cr) / 2;
      const ei = (zi + ci) / 2;
      const or = (zi - ci) / 2;
      const oi = -(zr - cr) / 2;
      const xr = er + or * wc[k] + oi * ws[k];
      const xi = ei + oi * wc[k] - or * ws[k];
      const p2 = (xr * xr + xi * xi) / this.ref2;
      // 10·log10(p2), in half-dB steps above the floor.
      const v = p2 > 1e-14 ? Math.round((Math.log(p2) * (scale * 5) - DB_FLOOR) * 2) : 0;
      out[outOffset + k] = v < 0 ? 0 : v > 255 ? 255 : v;
    }
  }
}
