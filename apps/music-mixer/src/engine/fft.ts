/** Radix-2 FFT for real signals (a half-size complex FFT plus an unpacking step). */
export class RealFFT {
  readonly size: number;
  private readonly half: number;
  private readonly rev: Uint32Array;
  private readonly cos: Float64Array;
  private readonly sin: Float64Array;
  private readonly ucos: Float64Array;
  private readonly usin: Float64Array;
  private readonly re: Float64Array;
  private readonly im: Float64Array;

  constructor(size: number) {
    if (size < 4 || (size & (size - 1)) !== 0) throw new Error('FFT size must be a power of two');
    this.size = size;
    const h = (this.half = size >> 1);
    const bits = Math.log2(h);
    this.rev = new Uint32Array(h);
    for (let i = 0; i < h; i++) {
      let r = 0;
      for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
      this.rev[i] = r;
    }
    this.cos = new Float64Array(h >> 1 || 1);
    this.sin = new Float64Array(h >> 1 || 1);
    for (let i = 0; i < h >> 1; i++) {
      this.cos[i] = Math.cos((2 * Math.PI * i) / h);
      this.sin[i] = -Math.sin((2 * Math.PI * i) / h);
    }
    this.ucos = new Float64Array(h + 1);
    this.usin = new Float64Array(h + 1);
    for (let k = 0; k <= h; k++) {
      this.ucos[k] = Math.cos((2 * Math.PI * k) / size);
      this.usin[k] = Math.sin((2 * Math.PI * k) / size);
    }
    this.re = new Float64Array(h);
    this.im = new Float64Array(h);
  }

  /**
   * Magnitudes of bins 0..size/2 of `input` (size samples) times `window`, into `out`
   * (size/2 + 1 values).
   */
  magnitudes(input: ArrayLike<number>, offset: number, window: Float64Array, out: Float64Array) {
    const { half: h, re, im, rev } = this;
    for (let i = 0; i < h; i++) {
      const j = rev[i];
      re[j] = input[offset + 2 * i] * window[2 * i];
      im[j] = input[offset + 2 * i + 1] * window[2 * i + 1];
    }
    for (let len = 2; len <= h; len <<= 1) {
      const hl = len >> 1;
      const step = h / len;
      for (let s = 0; s < h; s += len) {
        for (let k = 0; k < hl; k++) {
          const wr = this.cos[k * step];
          const wi = this.sin[k * step];
          const a = s + k;
          const b = a + hl;
          const xr = re[b] * wr - im[b] * wi;
          const xi = re[b] * wi + im[b] * wr;
          re[b] = re[a] - xr;
          im[b] = im[a] - xi;
          re[a] += xr;
          im[a] += xi;
        }
      }
    }
    // Unpack: X[k] = E[k] + e^(-2πik/N)·O[k], from the transform of even (re) and odd (im) samples.
    for (let k = 0; k <= h; k++) {
      const a = k % h;
      const b = (h - k) % h;
      const ar = re[a];
      const ai = im[a];
      const br = re[b];
      const bi = im[b];
      const er = (ar + br) / 2;
      const ei = (ai - bi) / 2;
      const or = (ai + bi) / 2;
      const oi = -(ar - br) / 2;
      const c = this.ucos[k];
      const sn = this.usin[k];
      const xr = er + or * c + oi * sn;
      const xi = ei + oi * c - or * sn;
      out[k] = Math.sqrt(xr * xr + xi * xi);
    }
  }
}

/** Periodic Hann window. */
export function hann(n: number): Float64Array {
  const w = new Float64Array(n);
  for (let i = 0; i < n; i++) w[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n);
  return w;
}
