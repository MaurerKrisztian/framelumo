/**
 * Pure timeline operations. Every function mutates the given project in place, so they are
 * meant to be called on an immer draft (see state/store.ts) or on a fresh copy in tests.
 */
import { createClip, createTrack, MIN_CLIP_DURATION, trackKindForClip, uid } from './defaults';
import { retimeKeyframes } from './keyframes';
import type { Clip, ID, Project, TimeRange, Track, TrackKind } from './types';

export const TIME_EPS = 1e-4;

// ---------------------------------------------------------------------------
// Queries
// ---------------------------------------------------------------------------

export const clipEnd = (c: Clip) => c.start + c.duration;

export function getTrack(p: Project, id: ID): Track | undefined {
  return p.tracks.find((t) => t.id === id);
}

export function trackClips(p: Project, trackId: ID): Clip[] {
  const out: Clip[] = [];
  for (const id in p.clips) {
    const c = p.clips[id];
    if (c.trackId === trackId) out.push(c);
  }
  out.sort((a, b) => a.start - b.start || a.duration - b.duration);
  return out;
}

export function allClips(p: Project): Clip[] {
  return Object.values(p.clips).sort((a, b) => a.start - b.start);
}

export function projectDuration(p: Project): number {
  let end = 0;
  for (const id in p.clips) end = Math.max(end, clipEnd(p.clips[id]));
  return end;
}

/** Source duration available for the clip, Infinity for generated / still content. */
export function sourceDuration(p: Project, clip: Clip): number {
  if ((clip.type === 'video' || clip.type === 'audio') && clip.assetId) {
    const a = p.assets[clip.assetId];
    if (a) return a.duration;
  }
  return Infinity;
}

/** The furthest timeline end the clip may be extended to, based on its source media. */
export function maxClipEnd(p: Project, clip: Clip): number {
  const src = sourceDuration(p, clip);
  if (!isFinite(src)) return Infinity;
  return clip.start + Math.max(0, src - clip.in) / clip.speed;
}

/** Earliest timeline start the clip's head can be extended to (source in-point reaches 0). */
export function minClipStart(clip: Clip): number {
  if (clip.type === 'video' || clip.type === 'audio') return clip.start - clip.in / clip.speed;
  return -Infinity;
}

export function clipsAtTime(p: Project, t: number): Clip[] {
  return Object.values(p.clips).filter((c) => c.start <= t + TIME_EPS && clipEnd(c) > t + TIME_EPS);
}

export function overlaps(a: { start: number; duration: number }, b: { start: number; duration: number }): boolean {
  return a.start < b.start + b.duration - TIME_EPS && b.start < a.start + a.duration - TIME_EPS;
}

/** Previous clip on the same track that ends exactly where this one starts. */
export function adjacentBefore(p: Project, clip: Clip): Clip | null {
  for (const c of trackClips(p, clip.trackId)) {
    if (c.id !== clip.id && Math.abs(clipEnd(c) - clip.start) < 2e-3) return c;
  }
  return null;
}

export function adjacentAfter(p: Project, clip: Clip): Clip | null {
  for (const c of trackClips(p, clip.trackId)) {
    if (c.id !== clip.id && Math.abs(c.start - clipEnd(clip)) < 2e-3) return c;
  }
  return null;
}

/** All unique clip boundaries, sorted. Used for snapping and edit-point navigation. */
export function editPoints(p: Project, excludeIds: ReadonlySet<ID> = new Set()): number[] {
  const pts = new Set<number>([0]);
  for (const id in p.clips) {
    if (excludeIds.has(id)) continue;
    const c = p.clips[id];
    pts.add(round(c.start));
    pts.add(round(clipEnd(c)));
  }
  return [...pts].sort((a, b) => a - b);
}

export function round(t: number): number {
  return Math.round(t * 1e6) / 1e6;
}

// ---------------------------------------------------------------------------
// Tracks
// ---------------------------------------------------------------------------

/**
 * Insert a new track. Video tracks always stay above audio tracks.
 * `nearTrackId` places it adjacent (above for video, below for audio).
 */
export function addTrack(p: Project, kind: TrackKind, nearTrackId?: ID, partial: Partial<Track> = {}): Track {
  const sameKind = p.tracks.filter((t) => t.kind === kind);
  const track = createTrack(kind, {
    name: `${kind === 'video' ? 'Video' : 'Audio'} ${sameKind.length + 1}`,
    ...partial,
  });
  let index: number;
  const near = nearTrackId ? p.tracks.findIndex((t) => t.id === nearTrackId) : -1;
  if (near >= 0 && p.tracks[near].kind === kind) {
    index = kind === 'video' ? near : near + 1;
  } else if (kind === 'video') {
    // Above all existing video tracks (overlays go on top).
    index = 0;
  } else {
    index = p.tracks.length;
  }
  p.tracks.splice(index, 0, track);
  return track;
}

export function removeTrack(p: Project, trackId: ID): void {
  for (const id of Object.keys(p.clips)) if (p.clips[id].trackId === trackId) delete p.clips[id];
  p.tracks = p.tracks.filter((t) => t.id !== trackId);
}

/** Remove tracks that have no clips, keeping at least one track of each kind. */
export function pruneEmptyTracks(p: Project): void {
  const used = new Set(Object.values(p.clips).map((c) => c.trackId));
  for (const kind of ['video', 'audio'] as const) {
    const tracks = p.tracks.filter((t) => t.kind === kind);
    let remaining = tracks.length;
    for (const t of tracks) {
      if (remaining <= 1) break;
      if (!used.has(t.id) && !t.magnetic) {
        p.tracks = p.tracks.filter((x) => x.id !== t.id);
        remaining--;
      }
    }
  }
}

export function firstTrackOfKind(p: Project, kind: TrackKind): Track {
  let t = p.tracks.find((x) => x.kind === kind);
  if (!t) t = addTrack(p, kind);
  return t;
}

/** The magnetic main track if any, else the bottom-most video track. */
export function mainVideoTrack(p: Project): Track {
  const magnetic = p.tracks.find((t) => t.kind === 'video' && t.magnetic);
  if (magnetic) return magnetic;
  const videos = p.tracks.filter((t) => t.kind === 'video');
  if (videos.length) return videos[videos.length - 1];
  return addTrack(p, 'video', undefined, { name: 'Main', magnetic: true, height: 72 });
}

// ---------------------------------------------------------------------------
// Magnetic packing & overlap resolution
// ---------------------------------------------------------------------------

/**
 * Packs the clips of a magnetic track back to back from 0.
 * Clips in `moved` are inserted according to their insertion key (a timeline time, usually the
 * pointer position or the clip centre) relative to the midpoints of the other clips, which gives
 * natural drag-to-reorder behaviour.
 */
export function packMagnetic(p: Project, trackId: ID, moved: ReadonlyMap<ID, number> = new Map()): void {
  const track = getTrack(p, trackId);
  if (!track || !track.magnetic) return;
  const clips = trackClips(p, trackId);
  const fixed = clips.filter((c) => !moved.has(c.id));
  const movedClips = clips
    .filter((c) => moved.has(c.id))
    .sort((a, b) => (moved.get(a.id) ?? a.start) - (moved.get(b.id) ?? b.start));
  const order = [...fixed];
  for (const m of movedClips) {
    const key = moved.get(m.id) ?? m.start;
    let idx = order.findIndex((c) => !moved.has(c.id) && c.start + c.duration / 2 > key);
    if (idx < 0) idx = order.length;
    // Keep moved clips in their relative order.
    while (idx < order.length && moved.has(order[idx].id) && (moved.get(order[idx].id) ?? 0) <= key) idx++;
    order.splice(idx, 0, m);
  }
  let t = 0;
  for (const c of order) {
    c.start = round(t);
    t += c.duration;
  }
}

export function packAllMagnetic(p: Project): void {
  for (const t of p.tracks) if (t.magnetic) packMagnetic(p, t.id);
}

function fitsOnTrack(p: Project, trackId: ID, clip: Clip, ignore: ReadonlySet<ID>): boolean {
  for (const c of trackClips(p, trackId)) {
    if (c.id === clip.id || ignore.has(c.id)) continue;
    if (overlaps(c, clip)) return false;
  }
  return true;
}

/**
 * Makes sure none of the given clips overlap other clips on non-magnetic tracks.
 * Overlapping clips are moved to the nearest track of the same kind with free space,
 * or to a brand new track next to their current one. Nothing is ever deleted.
 */
export function resolveOverlaps(p: Project, clipIds: ID[]): void {
  const settled = new Set<ID>();
  const ids = [...clipIds].sort((a, b) => (p.clips[a]?.start ?? 0) - (p.clips[b]?.start ?? 0));
  for (const id of ids) {
    const clip = p.clips[id];
    if (!clip) continue;
    const track = getTrack(p, clip.trackId);
    if (!track || track.magnetic) {
      settled.add(id);
      continue;
    }
    // Clips of this batch that were not settled yet are ignored (they will be handled in turn).
    const pending = new Set(ids.filter((x) => x !== id && !settled.has(x)));
    if (fitsOnTrack(p, clip.trackId, clip, pending)) {
      settled.add(id);
      continue;
    }
    const kind = track.kind;
    const idx = p.tracks.findIndex((t) => t.id === track.id);
    const candidates = p.tracks
      .map((t, i) => ({ t, d: Math.abs(i - idx) + (kind === 'video' ? (i < idx ? 0 : 0.5) : i > idx ? 0 : 0.5) }))
      .filter(({ t }) => t.kind === kind && t.id !== track.id && !t.magnetic && !t.locked)
      .sort((a, b) => a.d - b.d);
    const target = candidates.find(({ t }) => fitsOnTrack(p, t.id, clip, pending));
    if (target) clip.trackId = target.t.id;
    else clip.trackId = addTrack(p, kind, track.id).id;
    settled.add(id);
  }
}

// ---------------------------------------------------------------------------
// Insert / remove
// ---------------------------------------------------------------------------

export interface InsertOptions {
  /** When the target track is magnetic, insert at this time (clip boundaries are respected). */
  at?: number;
}

/** Adds a clip, packing magnetic tracks and moving it elsewhere if it would overlap. */
export function insertClip(p: Project, clip: Clip, opts: InsertOptions = {}): Clip {
  const track = getTrack(p, clip.trackId);
  if (!track || track.kind !== trackKindForClip(clip.type)) {
    clip.trackId = firstTrackOfKind(p, trackKindForClip(clip.type)).id;
  }
  if (opts.at !== undefined) clip.start = Math.max(0, opts.at);
  clip.start = round(Math.max(0, clip.start));
  p.clips[clip.id] = clip;
  const t = getTrack(p, clip.trackId)!;
  if (t.magnetic) {
    // Inserting in the middle of a clip splits nothing: we insert before/after based on midpoints.
    packMagnetic(p, t.id, new Map([[clip.id, clip.start]]));
  } else {
    resolveOverlaps(p, [clip.id]);
  }
  return clip;
}

/**
 * Removes clips. On magnetic tracks the gap always closes; with `ripple`, later clips on
 * other tracks of the removed clips are shifted left too.
 */
export function removeClips(p: Project, ids: ID[], ripple = false): void {
  const removed = ids.map((id) => p.clips[id]).filter(Boolean) as Clip[];
  const touched = new Set<ID>();
  // Process from right to left so shifting doesn't disturb later removals.
  removed.sort((a, b) => b.start - a.start);
  for (const c of removed) {
    delete p.clips[c.id];
    touched.add(c.trackId);
    const track = getTrack(p, c.trackId);
    if (ripple && track && !track.magnetic) {
      // Only shift if the gap left behind is actually empty on this track.
      const end = clipEnd(c);
      const others = trackClips(p, c.trackId);
      const blocked = others.some((o) => o.start < end - TIME_EPS && clipEnd(o) > c.start + TIME_EPS);
      if (!blocked) {
        for (const o of others) if (o.start >= end - TIME_EPS) o.start = round(o.start - c.duration);
      }
    }
  }
  for (const id of touched) packMagnetic(p, id);
}

// ---------------------------------------------------------------------------
// Split / trim
// ---------------------------------------------------------------------------

/** Splits a clip at timeline time t. Returns the id of the new right-hand clip. */
export function splitClip(p: Project, id: ID, t: number): ID | null {
  const c = p.clips[id];
  if (!c) return null;
  const local = t - c.start;
  if (local < MIN_CLIP_DURATION - TIME_EPS || c.duration - local < MIN_CLIP_DURATION - TIME_EPS) return null;
  const right: Clip = structuredCloneClip(c);
  right.id = uid('c');
  right.start = round(t);
  right.duration = round(c.duration - local);
  right.in = c.in + local * c.speed;
  right.transitionIn = null;
  right.animIn = null;
  right.fadeIn = 0;
  right.fadeOut = c.fadeOut;
  right.keyframes = retimeAll(c.keyframes, local, right.duration);

  c.duration = round(local);
  c.fadeOut = 0;
  c.animOut = null;
  c.keyframes = retimeAll(c.keyframes, 0, c.duration);
  c.fadeIn = Math.min(c.fadeIn, c.duration);
  right.fadeOut = Math.min(right.fadeOut, right.duration);
  p.clips[right.id] = right;
  return right.id;
}

/** Splits every given clip (or every unlocked clip under the playhead) at t. */
export function splitAtTime(p: Project, t: number, ids?: ID[]): ID[] {
  const lockedTracks = new Set(p.tracks.filter((x) => x.locked).map((x) => x.id));
  const targets = (ids && ids.length ? ids.map((id) => p.clips[id]).filter(Boolean) : clipsAtTime(p, t)) as Clip[];
  const created: ID[] = [];
  for (const c of targets) {
    if (lockedTracks.has(c.trackId)) continue;
    if (c.start < t - TIME_EPS && clipEnd(c) > t + TIME_EPS) {
      const r = splitClip(p, c.id, t);
      if (r) created.push(r);
    }
  }
  return created;
}

function retimeAll(kfs: Clip['keyframes'], offset: number, duration: number): Clip['keyframes'] {
  const out: Clip['keyframes'] = {};
  for (const k of Object.keys(kfs) as (keyof Clip['keyframes'])[]) {
    const r = retimeKeyframes(kfs[k], offset, duration);
    if (r && r.length) out[k] = r;
  }
  return out;
}

export function structuredCloneClip(c: Clip): Clip {
  return JSON.parse(JSON.stringify(c)) as Clip;
}

/** Neighbour limits on a non-magnetic track. */
function neighbourLimits(p: Project, clip: Clip): { prevEnd: number; nextStart: number } {
  let prevEnd = 0;
  let nextStart = Infinity;
  for (const o of trackClips(p, clip.trackId)) {
    if (o.id === clip.id) continue;
    if (clipEnd(o) <= clip.start + TIME_EPS) prevEnd = Math.max(prevEnd, clipEnd(o));
    else if (o.start >= clipEnd(clip) - TIME_EPS) nextStart = Math.min(nextStart, o.start);
  }
  return { prevEnd, nextStart };
}

/**
 * Moves one edge of a clip to timeline time `t` (clamped to source media and neighbours).
 * On magnetic tracks the clip keeps its slot and the following clips move (ripple trim).
 */
export function trimClip(p: Project, id: ID, edge: 'start' | 'end', t: number): void {
  const c = p.clips[id];
  if (!c) return;
  const track = getTrack(p, c.trackId);
  const magnetic = !!track?.magnetic;
  const end = clipEnd(c);
  if (edge === 'start') {
    const minStart = magnetic ? minClipStart(c) : Math.max(minClipStart(c), neighbourLimits(p, c).prevEnd, 0);
    const newStart = Math.min(Math.max(t, minStart), end - MIN_CLIP_DURATION);
    const delta = newStart - c.start;
    if (Math.abs(delta) < 1e-9) return;
    c.in = Math.max(0, c.in + delta * c.speed);
    c.keyframes = retimeAll(c.keyframes, delta, end - newStart);
    c.duration = round(end - newStart);
    if (!magnetic) c.start = round(newStart);
  } else {
    const { nextStart } = magnetic ? { nextStart: Infinity } : neighbourLimits(p, c);
    const maxEnd = Math.min(maxClipEnd(p, c), nextStart);
    const newEnd = Math.max(Math.min(t, maxEnd), c.start + MIN_CLIP_DURATION);
    c.duration = round(newEnd - c.start);
    c.keyframes = retimeAll(c.keyframes, 0, c.duration);
  }
  c.fadeIn = Math.min(c.fadeIn, c.duration);
  c.fadeOut = Math.min(c.fadeOut, c.duration - c.fadeIn);
  if (magnetic) packMagnetic(p, c.trackId);
}

/**
 * Ripple trim: removes the part of each clip before (`start`) or after (`end`) time t and
 * shifts the following clips on the same track to close the gap. Like Q / W in pro editors.
 */
export function rippleTrimToTime(p: Project, t: number, edge: 'start' | 'end', ids?: ID[]): void {
  const lockedTracks = new Set(p.tracks.filter((x) => x.locked).map((x) => x.id));
  const targets = (ids && ids.length ? ids.map((id) => p.clips[id]).filter(Boolean) : clipsAtTime(p, t)) as Clip[];
  for (const c of targets) {
    if (lockedTracks.has(c.trackId)) continue;
    if (!(c.start < t - TIME_EPS && clipEnd(c) > t + TIME_EPS)) continue;
    const track = getTrack(p, c.trackId)!;
    const oldEnd = clipEnd(c);
    if (edge === 'start') {
      const removed = t - c.start;
      const followers = trackClips(p, c.trackId).filter((o) => o.id !== c.id && o.start >= oldEnd - TIME_EPS);
      c.in += removed * c.speed;
      c.duration = round(c.duration - removed);
      c.keyframes = retimeAll(c.keyframes, removed, c.duration);
      c.transitionIn = null;
      c.fadeIn = Math.min(c.fadeIn, c.duration);
      if (!track.magnetic) {
        for (const o of followers) o.start = round(o.start - removed);
      }
    } else {
      const removed = oldEnd - t;
      const followers = trackClips(p, c.trackId).filter((o) => o.id !== c.id && o.start >= oldEnd - TIME_EPS);
      c.duration = round(t - c.start);
      c.keyframes = retimeAll(c.keyframes, 0, c.duration);
      c.fadeOut = Math.min(c.fadeOut, c.duration);
      if (!track.magnetic) {
        for (const o of followers) o.start = round(o.start - removed);
      }
    }
    if (track.magnetic) packMagnetic(p, track.id);
  }
}

// ---------------------------------------------------------------------------
// Move
// ---------------------------------------------------------------------------

export interface MovePlan {
  /** Time offset applied to every clip. */
  delta: number;
  /** Track index offset (within the same kind), applied to every clip. */
  trackOffset: number;
}

/** Computes the destination track for a clip given a track-index offset among same-kind tracks. */
export function offsetTrack(p: Project, trackId: ID, offset: number): ID {
  if (!offset) return trackId;
  const track = getTrack(p, trackId);
  if (!track) return trackId;
  const same = p.tracks.filter((t) => t.kind === track.kind);
  const i = same.findIndex((t) => t.id === trackId);
  const j = Math.max(0, Math.min(same.length - 1, i + offset));
  return same[j].id;
}

/**
 * Moves clips by `delta` seconds and optionally to other tracks. Returns the ids that moved.
 * `newTrackFor` lets the caller request dropping onto a brand new track ('new-video' / 'new-audio').
 */
export function moveClips(
  p: Project,
  ids: ID[],
  delta: number,
  trackOffset = 0,
  targetTrackForSingle?: ID | 'new',
): void {
  const clips = ids.map((id) => p.clips[id]).filter(Boolean) as Clip[];
  if (!clips.length) return;
  // Never move a group before 0.
  const minStart = Math.min(...clips.map((c) => c.start));
  if (minStart + delta < 0) delta = -minStart;
  const touchedTracks = new Set<ID>();
  const lockedTracks = new Set(p.tracks.filter((x) => x.locked).map((x) => x.id));
  let newTrack: Track | null = null;
  for (const c of clips) {
    if (lockedTracks.has(c.trackId)) continue;
    touchedTracks.add(c.trackId);
    c.start = round(c.start + delta);
    let dest = c.trackId;
    if (targetTrackForSingle === 'new') {
      if (!newTrack) newTrack = addTrack(p, trackKindForClip(c.type), c.trackId);
      dest = newTrack.id;
    } else if (targetTrackForSingle && clips.length === 1) {
      const t = getTrack(p, targetTrackForSingle);
      if (t && t.kind === trackKindForClip(c.type)) dest = t.id;
    } else if (trackOffset) {
      dest = offsetTrack(p, c.trackId, trackOffset);
    }
    if (!lockedTracks.has(dest)) c.trackId = dest;
    touchedTracks.add(c.trackId);
  }
  // Reordering on magnetic tracks is judged by the centre of the dragged clip.
  const moved = new Map(clips.map((c) => [c.id, c.start + c.duration / 2]));
  for (const tid of touchedTracks) packMagnetic(p, tid, moved);
  resolveOverlaps(
    p,
    clips.map((c) => c.id),
  );
}

// ---------------------------------------------------------------------------
// Range operations
// ---------------------------------------------------------------------------

/** Removes [start, end) from every unlocked track and closes the gap. Markers follow. */
export function rippleDeleteRange(p: Project, range: TimeRange, trackIds?: ID[]): void {
  const { start, end } = range;
  const len = end - start;
  if (len <= TIME_EPS) return;
  const tracks = p.tracks.filter((t) => !t.locked && (!trackIds || trackIds.includes(t.id)));
  for (const track of tracks) {
    // Split at both boundaries so that every clip is either fully inside or outside.
    for (const c of trackClips(p, track.id)) {
      if (c.start < start - TIME_EPS && clipEnd(c) > start + TIME_EPS) splitClip(p, c.id, start);
    }
    for (const c of trackClips(p, track.id)) {
      if (c.start < end - TIME_EPS && clipEnd(c) > end + TIME_EPS) splitClip(p, c.id, end);
    }
    for (const c of trackClips(p, track.id)) {
      if (c.start >= start - TIME_EPS && clipEnd(c) <= end + TIME_EPS) delete p.clips[c.id];
      else if (c.start >= end - TIME_EPS) c.start = round(c.start - len);
    }
    packMagnetic(p, track.id);
  }
  if (!trackIds) {
    p.markers = p.markers
      .filter((m) => m.time < start || m.time >= end)
      .map((m) => (m.time >= end ? { ...m, time: round(m.time - len) } : m));
  }
}

/** Keeps only [start, end) and moves it to the beginning of the timeline. */
export function keepRange(p: Project, range: TimeRange): void {
  const total = projectDuration(p);
  if (range.end < total) rippleDeleteRange(p, { start: range.end, end: total + 1 });
  if (range.start > 0) rippleDeleteRange(p, { start: 0, end: range.start });
}

/** Closes the empty gap on a track at time t (shifts everything after it left). */
export function closeGapAt(p: Project, trackId: ID, t: number): boolean {
  const clips = trackClips(p, trackId);
  let gapStart = 0;
  for (const c of clips) {
    if (c.start > t + TIME_EPS) {
      if (gapStart <= t + TIME_EPS) {
        const len = c.start - gapStart;
        for (const o of clips) if (o.start >= c.start - TIME_EPS) o.start = round(o.start - len);
        return true;
      }
      return false;
    }
    gapStart = Math.max(gapStart, clipEnd(c));
  }
  return false;
}

/** Removes every gap on every non-magnetic track. */
export function closeAllGaps(p: Project, trackId?: ID): void {
  for (const track of p.tracks) {
    if (trackId && track.id !== trackId) continue;
    if (track.locked) continue;
    let t = 0;
    for (const c of trackClips(p, track.id)) {
      c.start = round(t);
      t += c.duration;
    }
  }
}

// ---------------------------------------------------------------------------
// Other edits
// ---------------------------------------------------------------------------

export function setClipSpeed(p: Project, id: ID, speed: number): void {
  const c = p.clips[id];
  if (!c || (c.type !== 'video' && c.type !== 'audio')) return;
  speed = Math.max(0.1, Math.min(16, speed));
  const span = c.duration * c.speed;
  const oldEnd = clipEnd(c);
  const scale = c.speed / speed;
  c.speed = speed;
  c.duration = round(Math.max(MIN_CLIP_DURATION, span / speed));
  // Keep keyframes attached to the same content.
  for (const k of Object.keys(c.keyframes) as (keyof Clip['keyframes'])[]) {
    c.keyframes[k] = c.keyframes[k]?.map((kf) => ({ ...kf, t: kf.t * scale }));
  }
  c.fadeIn = Math.min(c.fadeIn, c.duration);
  c.fadeOut = Math.min(c.fadeOut, c.duration);
  const track = getTrack(p, c.trackId);
  if (track?.magnetic) {
    packMagnetic(p, track.id);
  } else {
    const diff = clipEnd(c) - oldEnd;
    if (diff > 0) {
      // Push following clips so nothing overlaps.
      const followers = trackClips(p, c.trackId).filter((o) => o.id !== c.id && o.start >= oldEnd - TIME_EPS);
      const next = followers[0];
      if (next && next.start < clipEnd(c) - TIME_EPS) {
        const push = clipEnd(c) - next.start;
        for (const o of followers) o.start = round(o.start + push);
      }
    }
  }
}

export function duplicateClips(p: Project, ids: ID[]): ID[] {
  const clips = (ids.map((id) => p.clips[id]).filter(Boolean) as Clip[]).sort((a, b) => a.start - b.start);
  if (!clips.length) return [];
  const groupStart = Math.min(...clips.map((c) => c.start));
  const groupEnd = Math.max(...clips.map(clipEnd));
  const offset = groupEnd - groupStart;
  const created: ID[] = [];
  for (const c of clips) {
    const copy = structuredCloneClip(c);
    copy.id = uid('c');
    copy.start = round(c.start + offset);
    p.clips[copy.id] = copy;
    created.push(copy.id);
  }
  const moved = new Map(created.map((id) => [id, p.clips[id].start]));
  for (const t of new Set(clips.map((c) => c.trackId))) packMagnetic(p, t, moved);
  resolveOverlaps(p, created);
  return created;
}

/** Creates a separate audio clip from a video clip's audio and mutes the original. */
export function detachAudio(p: Project, id: ID): ID | null {
  const c = p.clips[id];
  if (!c || c.type !== 'video' || !c.assetId) return null;
  const asset = p.assets[c.assetId];
  if (!asset?.hasAudio) return null;
  const audioTrack = firstTrackOfKind(p, 'audio');
  const audio = createClip('audio', audioTrack.id, {
    name: c.name,
    assetId: c.assetId,
    start: c.start,
    duration: c.duration,
    in: c.in,
    speed: c.speed,
    volume: c.volume,
    fadeIn: c.fadeIn,
    fadeOut: c.fadeOut,
    keyframes: c.keyframes.volume ? { volume: c.keyframes.volume } : {},
  });
  p.clips[audio.id] = audio;
  resolveOverlaps(p, [audio.id]);
  c.muted = true;
  return audio.id;
}

/** Effective (clamped) transition duration for a clip, 0 if it has none. */
export function transitionDuration(p: Project, clip: Clip): number {
  if (!clip.transitionIn) return 0;
  const prev = adjacentBefore(p, clip);
  const d = clip.transitionIn.duration;
  if (!prev) return Math.min(d, clip.duration);
  return Math.max(0, Math.min(d, clip.duration, prev.duration));
}

/** Bounding range of all clips. */
export function contentRange(p: Project): TimeRange {
  return { start: 0, end: projectDuration(p) };
}
