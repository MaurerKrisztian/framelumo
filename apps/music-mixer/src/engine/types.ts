/**
 * The mix as the person edits it (a project), what the analysis learns about each song, and the
 * plan the mixer computes from both: where every song plays on the mix timeline, at what speed, and
 * how its volume, EQ, filter and echo move. Plain data (no browser APIs), so the planner and the
 * renderer run in Node tests, in the page and in the audio worker alike.
 */

/** How tempo is handled across the mix. */
export type TempoMode =
  /** Each song keeps its own tempo; the incoming song is sped up or slowed down to the outgoing one
   * for the length of a transition (so the beats line up), then glides back. */
  | 'match'
  /** Every song plays at one tempo (`MixSettings.bpm`), like a DJ set at a fixed BPM. */
  | 'fixed'
  /** Nothing is sped up or slowed down; transitions are plain crossfades. */
  | 'original';

export type TransitionKind =
  /** Crossfade (equal power). */
  | 'blend'
  /** Crossfade with the basses swapped at the midpoint (the DJ classic: never two bass lines). */
  | 'bass'
  /** The outgoing song is filtered away (high-pass sweep) while the next one opens up. */
  | 'filter'
  /** The outgoing song's last beat echoes away while the next one starts. */
  | 'echo'
  /** A hard cut on the beat. */
  | 'cut'
  /** Fade out, a pause, then the next song (like an album or a playlist). */
  | 'gap';

export interface Transition {
  kind: TransitionKind;
  /** Length in bars when the songs are beat-matched (blend, bass swap, filter). */
  bars: number;
  /** Length in seconds when they are not (and the fade-out before a gap). */
  seconds: number;
  /** Silence between the songs, for 'gap', in seconds. */
  gap: number;
  /** Chosen by the mixer and chosen again when the neighbours change; false once the person edits it. */
  auto: boolean;
}

/** Bass, mid and treble in dB. At or below `EQ_KILL` a band is off. */
export interface Eq {
  low: number;
  mid: number;
  high: number;
}

export const EQ_KILL = -40;

export interface MixTrack {
  id: string;
  /** File name. */
  name: string;
  /** Shown in the tracklist; from the file's tags or its name. */
  title: string;
  artist: string;
  /** Identifies the file (name, size, date) for the analysis cache and for finding it again. */
  fileKey: string;
  size: number;
  /** Where the song starts and ends, in seconds of the file; null = chosen by the mixer. */
  in: number | null;
  out: number | null;
  /** Volume change in dB, on top of the loudness levelling. */
  gain: number;
  eq: Eq;
  /** Corrected tempo and downbeat; null = as detected. */
  bpm: number | null;
  anchor: number | null;
  /** The transition into the next song. */
  next: Transition;
}

export interface MixSettings {
  tempo: TempoMode;
  /** The tempo of the whole mix in 'fixed' mode; null = the median of the songs. */
  bpm: number | null;
  /** Keep the key when a song is sped up or slowed down (otherwise the pitch moves like a record). */
  keyLock: boolean;
  /** Bring every song to the same loudness. */
  level: boolean;
  /** Loudness of the mix in LUFS (-14 for streaming). */
  target: number;
  /** Keep peaks under -1 dBFS. */
  limiter: boolean;
  /** Fade in the first song and fade out the last one, in seconds. */
  fadeIn: number;
  fadeOut: number;
}

export interface Project {
  id: string;
  name: string;
  tracks: MixTrack[];
  settings: MixSettings;
  createdAt: number;
  updatedAt: number;
  /** Length of the mix when it was last saved (for lists), in seconds. */
  duration?: number;
}

// ---------------------------------------------------------------------------
// Analysis
// ---------------------------------------------------------------------------

/** Waveform overview: per bucket the peak of the whole signal and of three frequency bands (0..255). */
export interface Waveform {
  /** Buckets per second. */
  rate: number;
  amp: Uint8Array;
  low: Uint8Array;
  mid: Uint8Array;
  high: Uint8Array;
}

export interface Analysis {
  /** Version of the analyser that made it (older results are analysed again). */
  v: number;
  duration: number;
  sampleRate: number;
  channels: number;
  /** Integrated loudness in LUFS; null when silent. */
  lufs: number | null;
  /** Highest sample, linear. */
  peak: number;
  /** Tempo, or null when there is no steady beat. */
  bpm: number | null;
  /** Time of a downbeat (the first beat of a bar), in seconds. */
  anchor: number;
  /** How steady and clear the beat is, 0..1. */
  beatConfidence: number;
  /** 0..11 = C..B major, 12..23 = C..B minor; null when unclear. */
  key: number | null;
  keyConfidence: number;
  /** First and last audible moment, in seconds. */
  start: number;
  end: number;
  /** Seconds from `start` until the song gets going, and from where it winds down to `end`. */
  intro: number;
  outro: number;
  wave: Waveform;
  tags?: { title?: string; artist?: string; album?: string };
}

// ---------------------------------------------------------------------------
// Plan
// ---------------------------------------------------------------------------

/** A stretch of mix time over which the playback rate changes linearly from r0 to r1. */
export interface RateSeg {
  /** Mix seconds. The last segment of a placement runs on forever (t1 = Infinity). */
  t0: number;
  t1: number;
  r0: number;
  r1: number;
  /** Position in the file (seconds) at t0. */
  s0: number;
}

/** A piecewise-linear curve over mix time; flat before the first and after the last point. */
export interface Env {
  t: number[];
  v: number[];
}

export interface Echo {
  /** How much of the song goes into the echo (0..1). */
  send: Env;
  /** Delay in seconds. */
  delay: number;
  feedback: number;
}

/** One song on the mix timeline. */
export interface Placement {
  /** Track id. */
  id: string;
  /** Position in the project's track list. */
  index: number;
  /** First and last moment it is heard (the echo tail included), in mix seconds. */
  start: number;
  end: number;
  /** The cue points on the mix timeline: where the file's `srcIn` and `srcOut` play. */
  inAt: number;
  outAt: number;
  srcIn: number;
  srcOut: number;
  segs: RateSeg[];
  /** Static gain (loudness levelling and the track's own volume), linear. */
  gain: number;
  /** Volume (linear), EQ bands (dB), filter (-1 low-pass … 0 off … 1 high-pass). */
  volume: Env;
  low: Env;
  mid: Env;
  high: Env;
  /** True when any EQ band leaves 0 dB at some point. */
  eq: boolean;
  filter: Env | null;
  echo: Echo | null;
  /** Time-stretch (keep the key) rather than resample when the rate is not 1. */
  stretch: boolean;
  /** Tempo and downbeat of the file (corrected or detected), for beat grids. */
  bpm: number | null;
  anchor: number;
}

export interface PlannedTransition {
  /** Indexes of the outgoing and incoming placements. */
  from: number;
  to: number;
  kind: TransitionKind;
  /** Mix seconds where the transition starts and ends. */
  start: number;
  end: number;
  /** Beats line up. */
  synced: boolean;
  /** Length as set (bars when synced, else seconds). */
  bars: number;
  seconds: number;
  /** Tempo of the outgoing song at the transition and of the incoming one (as played). */
  fromBpm: number | null;
  toBpm: number | null;
  /** How much the incoming song is sped up (>1) or slowed down to match. */
  ratio: number;
}

export interface Plan {
  sampleRate: number;
  /** Length of the whole mix in seconds. */
  duration: number;
  placements: Placement[];
  transitions: PlannedTransition[];
  /** The tempo every song plays at in 'fixed' mode. */
  bpm: number | null;
}
