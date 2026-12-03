/**
 * Renders the mix: every song that sounds at a moment is a "deck" that reads its file at the
 * planned position and rate (resampled like a record, or time-stretched to keep the key), goes
 * through its EQ, filter, volume and echo, and is added to the master, which a look-ahead limiter
 * keeps under -1 dBFS. The same code plays the mix live (in a worker, a moment ahead of the
 * speakers) and renders the exported file, so what you hear is what you get.
 *
 * Pure TypeScript: the files come from a `Source` that hands over decoded samples synchronously
 * (the worker decodes what `needs()` asks for before calling `render()`).
 */
import { Limiter } from '@framelumo/media/audio';
import { DjEq, DjFilter, Echo, INTERP_MARGIN, Stretcher, dbToGain, resampleRun, sincTable, type Planes, type SincTable } from './dsp';
import { EnvCursor, rateAt, sourceAt } from './timeline';
import { EQ_KILL, type Env, type Placement, type Plan } from './types';

export interface Source {
  sampleRate: number;
  channels: number;
  /** Frames [start, start + n) of the file; silence outside it (or where it isn't decoded yet). */
  read(start: number, n: number): Planes;
}

export interface SourceRange {
  id: string;
  /** Frames of the file (at its own sample rate). */
  start: number;
  end: number;
}

/** Frames a new deck renders and throws away first, so its filters have settled. */
const WARMUP = 2048;
/** Frames over which a deck that changes (or goes away) during playback is crossfaded. */
const SPLICE = 1024;
/** While curves move, they are evaluated every SUB frames and followed in straight lines in between. */
const SUB = 64;

const bandGain = (db: number) => (db <= EQ_KILL ? 0 : dbToGain(db));

/** The EQ only runs around the moments it changes the sound; it fades in and out over EQ_FADE seconds. */
const EQ_PAD = 0.05;
const EQ_FADE = 0.02;
const EQ_WARM = 0.1;

/** Stretches of time (merged, sorted) where any of the curves leaves 0. */
function activeSpans(envs: Env[]): [number, number][] {
  const spans: [number, number][] = [];
  for (const { t, v } of envs) {
    const n = t.length;
    if (!n) continue;
    if (v[0] !== 0) spans.push([-Infinity, t[0]]);
    for (let i = 0; i + 1 < n; i++) if (v[i] !== 0 || v[i + 1] !== 0) spans.push([t[i], t[i + 1]]);
    if (v[n - 1] !== 0) spans.push([t[n - 1], Infinity]);
  }
  spans.sort((a, b) => a[0] - b[0]);
  const out: [number, number][] = [];
  for (const [a, b] of spans) {
    const lo = a - EQ_PAD;
    const hi = b + EQ_PAD;
    const last = out[out.length - 1];
    if (last && lo <= last[1] + EQ_FADE * 2 + EQ_WARM) last[1] = Math.max(last[1], hi);
    else out.push([lo, hi]);
  }
  return out;
}

const stereo = (planes: Planes, n: number): Planes => {
  if (planes.length >= 2) return planes.length === 2 ? planes : planes.slice(0, 2);
  const one = planes[0] ?? new Float32Array(n);
  return [one, one.slice()];
};

/** Frames a `Resampled` keeps before the latest read (the stretcher looks back a few thousand). */
const KEEP = 1 << 14;

/**
 * A file's sound as if it were recorded at the mix's sample rate, for the time-stretcher. Its
 * windows overlap and its search reads the same stretch again, so each frame is resampled once
 * and kept for a moment instead of on every read (several times the work otherwise).
 */
export class Resampled {
  private readonly ratio: number;
  private readonly table: SincTable;
  private readonly channels: number;
  private planes: Planes;
  /** Mix frame of planes[c][0], and frames held. */
  private start = 0;
  private held = 0;

  constructor(
    private readonly src: Source,
    mixRate: number,
  ) {
    this.ratio = src.sampleRate / mixRate;
    this.table = sincTable(this.ratio);
    this.channels = Math.min(2, Math.max(1, src.channels));
    this.planes = Array.from({ length: this.channels }, () => new Float32Array(KEEP * 2));
  }

  /** Frames [start, start + n) at the mix rate (fresh arrays, stereo). */
  read(start: number, n: number): Planes {
    // Before what is kept (the stretcher never goes back this far): worked out on its own.
    if (start < this.start) return stereo(this.resample(start, n), n);
    if (start > this.start + this.held) {
      // A jump ahead: start afresh there.
      this.start = start;
      this.held = 0;
    }
    if (start + n > this.start + this.held) this.extend(start, start + n);
    const at = start - this.start;
    return stereo(
      this.planes.map((p) => p.slice(at, at + n)),
      n,
    );
  }

  /** Resamples up to frame `end`, first dropping what is older than KEEP frames before `from`. */
  private extend(from: number, end: number) {
    const drop = Math.max(0, Math.min(this.held, from - KEEP - this.start));
    if (drop > 0) {
      for (const p of this.planes) p.copyWithin(0, drop, this.held);
      this.start += drop;
      this.held -= drop;
    }
    const have = this.start + this.held;
    const need = end - this.start;
    if (need > this.planes[0].length) {
      const size = Math.max(need, this.planes[0].length * 2);
      this.planes = this.planes.map((p) => {
        const q = new Float32Array(size);
        q.set(p.subarray(0, this.held));
        return q;
      });
    }
    const add = end - have;
    const lo = Math.floor(have * this.ratio) - INTERP_MARGIN;
    const hi = Math.ceil(end * this.ratio) + INTERP_MARGIN;
    resampleRun(this.src.read(lo, hi - lo).slice(0, this.channels), lo, have * this.ratio, this.ratio, add, this.table, this.planes, this.held);
    this.held += add;
  }

  private resample(start: number, n: number): Planes {
    const lo = Math.floor(start * this.ratio) - INTERP_MARGIN;
    const hi = Math.ceil((start + n) * this.ratio) + INTERP_MARGIN;
    const data = this.src.read(lo, hi - lo).slice(0, this.channels);
    const out = data.map(() => new Float32Array(n));
    resampleRun(data, lo, start * this.ratio, this.ratio, n, this.table, out, 0);
    return out;
  }
}

class Deck {
  readonly id: string;
  private readonly mixRate: number;
  private stretcher: Stretcher | null = null;
  private eq: DjEq | null = null;
  private filter: DjFilter | null = null;
  private echo: Echo | null = null;
  private vol!: EnvCursor;
  private low!: EnvCursor;
  private mid!: EnvCursor;
  private high!: EnvCursor;
  private filt: EnvCursor | null = null;
  private send: EnvCursor | null = null;
  private eqGains: [number, number, number] | null = null;
  private eqSpans: [number, number][] = [];
  /** The file at the mix rate, for the stretcher (only when the file's rate differs). */
  private resampled: Resampled | null = null;
  private dryCopy: Planes = [new Float32Array(0), new Float32Array(0)];
  private wet: Planes = [new Float32Array(0), new Float32Array(0)];
  /** Next mix frame this deck renders. */
  pos: number;
  /** Frames left of a fade-in (a deck that replaces another one mid-play). */
  fadeLeft = 0;

  constructor(
    public p: Placement,
    mixRate: number,
    private readonly src: Source,
    start: number,
  ) {
    this.id = p.id;
    this.mixRate = mixRate;
    this.update(p);
    const placeStart = Math.ceil(p.start * mixRate);
    // Warm up the filters on the frames just before (unless the song only starts here).
    const from = Math.max(placeStart, start - WARMUP);
    this.pos = from;
    if (p.stretch) this.stretcher = this.makeStretcher(from);
    if (start > from) {
      const scratch: Planes = [new Float32Array(start - from), new Float32Array(start - from)];
      this.render(start - from, scratch);
    }
  }

  /** Takes the curves of a placement (an updated one whose timing is the same). */
  update(p: Placement) {
    this.p = p;
    this.vol = new EnvCursor(p.volume);
    this.low = new EnvCursor(p.low);
    this.mid = new EnvCursor(p.mid);
    this.high = new EnvCursor(p.high);
    this.filt = p.filter ? new EnvCursor(p.filter) : null;
    this.send = p.echo ? new EnvCursor(p.echo.send) : null;
    if (p.eq && !this.eq) this.eq = new DjEq(this.mixRate, 2);
    this.eqSpans = p.eq ? activeSpans([p.low, p.mid, p.high]) : [];
    if (p.filter && !this.filter) this.filter = new DjFilter(this.mixRate, 2);
    if (p.echo && !this.echo) this.echo = new Echo(this.mixRate, 2, p.echo.delay, p.echo.feedback);
  }

  private makeStretcher(from: number): Stretcher {
    const R = this.mixRate;
    return new Stretcher(
      R,
      2,
      from,
      (f) => ({ pos: sourceAt(this.p.segs, f / R) * R, rate: rateAt(this.p.segs, f / R) }),
      (start, n) => this.readAtMixRate(start, n),
    );
  }

  /** Frames of the file as if it were recorded at the mix's sample rate. */
  private readAtMixRate(start: number, n: number): Planes {
    if (this.src.sampleRate === this.mixRate) return stereo(this.src.read(start, n), n);
    this.resampled ??= new Resampled(this.src, this.mixRate);
    return this.resampled.read(start, n);
  }

  /** The dry sound of frames [pos, pos + n) (before EQ and volume). */
  private fetch(n: number): Planes {
    if (this.stretcher) return this.stretcher.pull(n);
    const R = this.mixRate;
    const sr = this.src.sampleRate;
    const segs = this.p.segs;
    const t0 = this.pos / R;
    const t1 = (this.pos + n) / R;
    const p0 = sourceAt(segs, t0) * sr;
    // Playing at its own speed, lined up with the mix's frames: a straight copy.
    if (sr === R && rateAt(segs, t0) === 1 && rateAt(segs, t1) === 1) {
      const r0 = Math.round(p0);
      if (Math.abs(p0 - r0) < 1e-6) return stereo(this.src.read(r0, n), n);
    }
    // Exact positions every SUB frames, straight lines in between (the rate changes slowly).
    const pos = new Float64Array(Math.ceil(n / SUB) + 1);
    for (let j = 0; j < pos.length; j++) pos[j] = j === 0 ? p0 : sourceAt(segs, Math.min(this.pos + j * SUB, this.pos + n) / R) * sr;
    const p1 = pos[pos.length - 1];
    const lo = Math.floor(Math.min(p0, p1)) - INTERP_MARGIN;
    const hi = Math.ceil(Math.max(p0, p1)) + INTERP_MARGIN;
    const data = this.src.read(lo, hi - lo);
    const table = sincTable(Math.abs(p1 - p0) / n);
    const out = data.map(() => new Float32Array(n));
    for (let j = 0, s = 0; s < n; j++, s += SUB) {
      const m = Math.min(SUB, n - s);
      resampleRun(data, lo, pos[j], (pos[j + 1] - pos[j]) / m, m, table, out, s);
    }
    return stereo(out, n);
  }

  private eqAt(t: number): [number, number, number] {
    return [bandGain(this.low.at(t)), bandGain(this.mid.at(t)), bandGain(this.high.at(t))];
  }

  /** How much of the EQ'd sound to use at t (0 = the dry sound, where every band is at 0 dB). */
  private eqWeight(t: number): number {
    for (const [a, b] of this.eqSpans) {
      if (t < a - EQ_FADE) return 0;
      if (t <= b + EQ_FADE) return t < a ? (t - (a - EQ_FADE)) / EQ_FADE : t > b ? 1 - (t - b) / EQ_FADE : 1;
    }
    return 0;
  }

  /** True when the EQ has to run in [t0, t1] (including settling before it fades in). */
  private eqRunning(t0: number, t1: number): boolean {
    for (const [a, b] of this.eqSpans) if (t1 >= a - EQ_FADE - EQ_WARM && t0 <= b + EQ_FADE) return true;
    return false;
  }

  private applyEq(dry: Planes, n: number, t0: number, t1: number) {
    const eq = this.eq!;
    if (!this.eqRunning(t0, t1)) {
      this.eqGains = null;
      return;
    }
    const R = this.mixRate;
    const [L, Rt] = dry;
    const w0 = this.eqWeight(t0);
    const w1 = this.eqWeight(t1);
    const blend = !(w0 === 1 && w1 === 1 && this.eqWeight((t0 + t1) / 2) === 1);
    if (blend) {
      if (this.dryCopy[0].length < n) this.dryCopy = [new Float32Array(n), new Float32Array(n)];
      this.dryCopy[0].set(L.subarray(0, n));
      this.dryCopy[1].set(Rt.subarray(0, n));
    }
    if (this.low.flat(t0, t1) && this.mid.flat(t0, t1) && this.high.flat(t0, t1)) {
      const g = this.eqAt(t0);
      eq.process(dry, n, this.eqGains ?? g, g);
      this.eqGains = g;
    } else {
      for (let s = 0; s < n; s += SUB) {
        const m = Math.min(SUB, n - s);
        const a = this.eqGains ?? this.eqAt(t0 + s / R);
        const b = this.eqAt(t0 + (s + m) / R);
        eq.process([L.subarray(s, s + m), Rt.subarray(s, s + m)], m, a, b);
        this.eqGains = b;
      }
    }
    if (!blend) return;
    const [dL, dR] = this.dryCopy;
    for (let s = 0; s < n; s += SUB) {
      const m = Math.min(SUB, n - s);
      const wa = this.eqWeight(t0 + s / R);
      const dw = (this.eqWeight(t0 + (s + m) / R) - wa) / m;
      for (let i = 0; i < m; i++) {
        const k = s + i;
        const w = wa + dw * i;
        L[k] = dL[k] + (L[k] - dL[k]) * w;
        Rt[k] = dR[k] + (Rt[k] - dR[k]) * w;
      }
    }
  }

  /** Renders the next `n` frames and adds them (times `fade`, which moves from fade[0] to fade[1]) to `out`. */
  render(n: number, out: Planes, fade: [number, number] = [1, 1]) {
    const R = this.mixRate;
    const dry = this.fetch(n);
    const [L, Rt] = dry;
    const t0 = this.pos / R;
    const t1 = (this.pos + n) / R;

    if (this.eq) this.applyEq(dry, n, t0, t1);
    if (this.filter && this.filt) {
      if (this.filt.flat(t0, t1)) this.filter.process(dry, 0, n, this.filt.at(t0));
      else
        for (let s = 0; s < n; s += SUB) {
          const m = Math.min(SUB, n - s);
          this.filter.process(dry, s, m, this.filt.at(t0 + (s + m / 2) / R));
        }
    }

    // Echo: the send takes the sound after EQ and filter, before the fader.
    let wet: Planes | null = null;
    if (this.echo && this.send) {
      if (this.wet[0].length < n) this.wet = [new Float32Array(n), new Float32Array(n)];
      wet = [this.wet[0].subarray(0, n), this.wet[1].subarray(0, n)];
      wet[0].fill(0);
      wet[1].fill(0);
      for (let s = 0; s < n; s += SUB) {
        const m = Math.min(SUB, n - s);
        const a = this.send.at(t0 + s / R);
        const b = this.send.at(t0 + (s + m) / R);
        this.echo.process([L.subarray(s, s + m), Rt.subarray(s, s + m)], [wet[0].subarray(s, s + m), wet[1].subarray(s, s + m)], m, a, b);
      }
    }

    const g = this.p.gain;
    const [oL, oR] = out;
    const df = (fade[1] - fade[0]) / n;
    if (!wet && df === 0 && this.vol.flat(t0, t1)) {
      const v = this.vol.at(t0) * g * fade[0];
      if (v !== 0)
        for (let k = 0; k < n; k++) {
          oL[k] += L[k] * v;
          oR[k] += Rt[k] * v;
        }
    } else {
      for (let s = 0; s < n; s += SUB) {
        const m = Math.min(SUB, n - s);
        const va = this.vol.at(t0 + s / R) * g;
        const vb = this.vol.at(t0 + (s + m) / R) * g;
        const dv = (vb - va) / m;
        for (let i = 0; i < m; i++) {
          const k = s + i;
          const f = fade[0] + df * k;
          const v = (va + dv * i) * f;
          oL[k] += L[k] * v;
          oR[k] += Rt[k] * v;
          if (wet) {
            oL[k] += wet[0][k] * g * f;
            oR[k] += wet[1][k] * g * f;
          }
        }
      }
    }
    this.pos += n;
  }
}

/** True when two placements play the same part of the file at the same moments. */
function sameTiming(a: Placement, b: Placement, t: number): boolean {
  if (a.stretch !== b.stretch || a.id !== b.id) return false;
  if (Math.abs(a.start - b.start) > 1e-6) return false;
  for (const dt of [0, 0.5, 2, 8, 30]) {
    if (Math.abs(sourceAt(a.segs, t + dt) - sourceAt(b.segs, t + dt)) > 1e-7) return false;
    if (Math.abs(rateAt(a.segs, t + dt) - rateAt(b.segs, t + dt)) > 1e-9) return false;
  }
  if (!!a.echo !== !!b.echo || (a.echo && b.echo && (a.echo.delay !== b.echo.delay || a.echo.feedback !== b.echo.feedback))) return false;
  return true;
}

export interface RendererOptions {
  /** Keep peaks under -1 dBFS with a look-ahead limiter. */
  limiter: boolean;
}

export class Renderer {
  private plan: Plan;
  private decks = new Map<string, Deck>();
  private fading: { deck: Deck; left: number }[] = [];
  /** Songs whose deck was replaced; their new deck fades in. */
  private replaced = new Set<string>();
  private limiter: Limiter | null = null;
  private primed = false;
  /** Next output frame. */
  private out = 0;

  constructor(
    plan: Plan,
    private readonly sources: (id: string) => Source | null,
    private opts: RendererOptions,
  ) {
    this.plan = plan;
    this.seek(0);
  }

  get sampleRate(): number {
    return this.plan.sampleRate;
  }

  /** The next frame `render` returns. */
  get position(): number {
    return this.out;
  }

  /** Frames of the whole mix. */
  get length(): number {
    return Math.ceil(this.plan.duration * this.plan.sampleRate);
  }

  /** The limiter's look-ahead: the decks run this far ahead of the output. */
  private get latency(): number {
    return this.limiter?.latency ?? 0;
  }

  /** Starts again at `frame` (nothing of what played before carries over). */
  seek(frame: number) {
    this.out = Math.max(0, Math.round(frame));
    this.decks.clear();
    this.fading = [];
    this.replaced.clear();
    this.limiter = this.opts.limiter ? new Limiter(this.plan.sampleRate, 2, -1, 0.005, 0.1) : null;
    this.primed = !this.limiter;
  }

  /** Turns the limiter on or off (from the current position on). */
  setOptions(opts: RendererOptions) {
    if (opts.limiter === this.opts.limiter) return;
    this.opts = opts;
    this.seek(this.out);
  }

  /** Uses a changed plan from the current position on; songs whose timing changed are crossfaded. */
  setPlan(plan: Plan) {
    if (plan.sampleRate !== this.plan.sampleRate) {
      this.plan = plan;
      this.seek(this.out);
      return;
    }
    this.plan = plan;
    const t = (this.out + this.latency) / plan.sampleRate;
    const byId = new Map(plan.placements.map((p) => [p.id, p]));
    for (const [id, deck] of this.decks) {
      const next = byId.get(id);
      if (next && sameTiming(deck.p, next, t)) deck.update(next);
      else {
        this.decks.delete(id);
        this.fading.push({ deck, left: SPLICE });
        this.replaced.add(id);
      }
    }
  }

  /** The parts of the files needed to render the next `n` frames. */
  needs(n: number): SourceRange[] {
    const R = this.plan.sampleRate;
    const t0 = (this.out - WARMUP) / R;
    const t1 = (this.out + 2 * this.latency + n + SPLICE) / R;
    const out: SourceRange[] = [];
    const add = (p: Placement) => {
      const src = this.sources(p.id);
      if (!src) return;
      const a = Math.max(t0, p.start);
      const b = Math.min(t1, p.end);
      if (b <= a) return;
      const sr = src.sampleRate;
      const margin = p.stretch ? Math.ceil(sr * 0.12) : INTERP_MARGIN + 2;
      out.push({ id: p.id, start: Math.floor(sourceAt(p.segs, a) * sr) - margin, end: Math.ceil(sourceAt(p.segs, b) * sr) + margin });
    };
    for (const p of this.plan.placements) add(p);
    for (const f of this.fading) add(f.deck.p);
    return out;
  }

  private mixDecks(from: number, n: number): Planes {
    const R = this.plan.sampleRate;
    const bus: Planes = [new Float32Array(n), new Float32Array(n)];
    const end = from + n;
    // Songs that sound in this block get a deck (created at their start, or here after a seek).
    for (const p of this.plan.placements) {
      const ps = Math.ceil(p.start * R);
      const pe = Math.ceil(p.end * R);
      if (pe <= from || ps >= end || this.decks.has(p.id)) continue;
      const src = this.sources(p.id);
      if (!src) continue;
      const deck = new Deck(p, R, src, Math.max(from, ps));
      if (this.replaced.delete(p.id)) deck.fadeLeft = SPLICE;
      this.decks.set(p.id, deck);
    }
    for (const [id, deck] of this.decks) {
      const pe = Math.ceil(deck.p.end * R);
      if (deck.pos >= pe) {
        this.decks.delete(id);
        continue;
      }
      let at = Math.max(0, deck.pos - from);
      let left = Math.min(end, pe) - Math.max(from, deck.pos);
      while (left > 0) {
        let m = left;
        let fade: [number, number] = [1, 1];
        if (deck.fadeLeft > 0) {
          m = Math.min(left, deck.fadeLeft);
          fade = [1 - deck.fadeLeft / SPLICE, 1 - (deck.fadeLeft - m) / SPLICE];
          deck.fadeLeft -= m;
        }
        deck.render(m, [bus[0].subarray(at, at + m), bus[1].subarray(at, at + m)], fade);
        at += m;
        left -= m;
      }
    }
    // Decks being replaced fade out while their replacements fade in.
    this.fading = this.fading.filter((f) => {
      const m = Math.min(n, f.left);
      f.deck.render(m, [bus[0].subarray(0, m), bus[1].subarray(0, m)], [f.left / SPLICE, (f.left - m) / SPLICE]);
      f.left -= m;
      return f.left > 0;
    });
    return bus;
  }

  /** Renders the next `n` frames of the mix (stereo). */
  render(n: number): Planes {
    if (this.limiter) {
      if (!this.primed) {
        // Fill the look-ahead first; what comes out of it then is the delay line's silence.
        this.limiter.process(this.mixDecks(this.out, this.latency));
        this.primed = true;
      }
      const bus = this.mixDecks(this.out + this.latency, n);
      this.out += n;
      return this.limiter.process(bus);
    }
    const bus = this.mixDecks(this.out, n);
    this.out += n;
    // Without the limiter, at least never wrap around.
    for (const p of bus) for (let i = 0; i < n; i++) p[i] = p[i] > 1 ? 1 : p[i] < -1 ? -1 : p[i];
    return bus;
  }
}
