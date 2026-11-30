/**
 * High-level editor actions shared by toolbar buttons, menus and keyboard shortcuts.
 */
import { createClip, DEFAULT_STILL_DURATION, DEFAULT_TEXT_DURATION, uid } from '../core/defaults';
import { textPresetStyle, type TextPreset } from '../core/presets';
import {
  addTrack,
  clipEnd,
  clipsAtTime,
  closeGapAt,
  detachAudio,
  duplicateClips,
  editPoints,
  firstTrackOfKind,
  getTrack,
  insertClip,
  keepRange,
  mainVideoTrack,
  moveClips,
  projectDuration,
  pruneEmptyTracks,
  removeClips,
  resolveOverlaps,
  rippleDeleteRange,
  rippleTrimToTime,
  splitAtTime,
  structuredCloneClip,
  trackClips,
} from '../core/timeline';
import type { AssetMeta, Clip, ID, Project, TimeRange } from '../core/types';
import { media, MediaError } from '../media/media-manager';
import { previews, peakRange } from '../media/previews';
import { engine } from '../playback/engine';
import { deleteFile, saveFile } from './persistence';
import { getProject, useEditor, usePlayhead } from './store';

const ed = () => useEditor.getState();
const now = () => usePlayhead.getState().time;

const STANDARD_FPS = [23.976, 24, 25, 29.97, 30, 48, 50, 59.94, 60, 120];
function snapFps(fps: number): number {
  let best = 30;
  let bd = Infinity;
  for (const f of STANDARD_FPS) {
    const d = Math.abs(f - fps);
    if (d < bd) {
      bd = d;
      best = f;
    }
  }
  return bd < 1.5 ? best : Math.round(fps);
}

function even(n: number) {
  return Math.max(2, Math.round(n / 2) * 2);
}

// ---------------------------------------------------------------------------
// Import
// ---------------------------------------------------------------------------

export interface ImportOptions {
  /** Add to the timeline after importing (default: only when the timeline is empty). */
  addToTimeline?: boolean;
  /** Timeline position / track for the first file (drag & drop). */
  at?: number;
  trackId?: ID;
}

export async function importFiles(files: File[] | FileList, opts: ImportOptions = {}): Promise<ID[]> {
  const list = [...files].filter((f) => f.size > 0);
  if (!list.length) return [];
  const wasEmpty = Object.keys(getProject().clips).length === 0;
  const addToTimeline = opts.addToTimeline ?? wasEmpty;
  ed().set({ importing: ed().importing + list.length });
  const ids: ID[] = [];
  let at = opts.at;
  for (const file of list) {
    try {
      const ra = await media.open(file, file.name);
      const meta = ra.meta;
      const projectId = getProject().id;
      ed().update((d) => {
        d.assets[meta.id] = meta;
      });
      ids.push(meta.id);
      void saveFile(projectId, meta.id, file, file.name);
      if (meta.hasAudio) previews.requestPeaks(meta.id);
      // First visual media defines the canvas when starting from scratch.
      if (wasEmpty && ids.length === 1 && (meta.kind === 'video' || meta.kind === 'image') && meta.width > 0) {
        ed().update(
          (d) => {
            const scale = Math.min(1, 3840 / Math.max(meta.width, meta.height));
            d.width = even(meta.width * scale);
            d.height = even(meta.height * scale);
            if (meta.kind === 'video' && meta.fps) d.fps = snapFps(meta.fps);
            if (d.name === 'Untitled project') d.name = file.name.replace(/\.[^.]+$/, '');
          },
          { history: false },
        );
      }
      if (addToTimeline) {
        const clipId = addAssetToTimeline(meta.id, { at, trackId: opts.trackId, append: at === undefined });
        if (clipId && at !== undefined) at = clipEnd(getProject().clips[clipId]);
      }
    } catch (e) {
      const msg = e instanceof MediaError ? e.message : `Could not import "${file.name}": ${(e as Error)?.message ?? e}`;
      ed().toast('error', msg, 6000);
      console.error(e);
    } finally {
      ed().set({ importing: Math.max(0, ed().importing - 1) });
    }
  }
  if (ids.length && wasEmpty && addToTimeline) {
    engine.seek(0);
    requestAnimationFrame(() => zoomToFit());
  }
  return ids;
}

/** Adds an asset as a clip. Video/images go to the main track, audio to the first audio track. */
export function addAssetToTimeline(assetId: ID, opts: { at?: number; trackId?: ID; append?: boolean } = {}): ID | null {
  const p = getProject();
  const meta = p.assets[assetId];
  if (!meta) return null;
  let clipId: ID | null = null;
  ed().update((d) => {
    const kind = meta.kind === 'audio' ? 'audio' : 'video';
    let track = opts.trackId ? getTrack(d, opts.trackId) : undefined;
    if (!track || track.kind !== kind) track = kind === 'video' ? mainVideoTrack(d) : firstTrackOfKind(d, 'audio');
    const clip = makeClipForAsset(meta, track.id);
    let at = opts.at;
    if (at === undefined) {
      if (opts.append || track.magnetic) {
        const clips = trackClips(d, track.id);
        at = track.magnetic && !opts.append ? usePlayhead.getState().time : clips.length ? clipEnd(clips[clips.length - 1]) : 0;
        if (track.magnetic && !opts.append) {
          // Insert at the clip boundary closest to the playhead.
          at = nearestBoundary(clips, at);
        }
      } else {
        at = usePlayhead.getState().time;
      }
    }
    clip.start = Math.max(0, at);
    insertClip(d, clip);
    clipId = clip.id;
  });
  if (clipId) ed().setSelection([clipId]);
  return clipId;
}

function nearestBoundary(clips: Clip[], t: number): number {
  let best = 0;
  let bd = Infinity;
  for (const c of clips) {
    for (const b of [c.start, clipEnd(c)]) {
      const d = Math.abs(b - t);
      if (d < bd) {
        bd = d;
        best = b;
      }
    }
  }
  return clips.length ? best : 0;
}

export function makeClipForAsset(meta: AssetMeta, trackId: ID): Clip {
  const name = meta.name.replace(/\.[^.]+$/, '');
  if (meta.kind === 'image') return createClip('image', trackId, { assetId: meta.id, name, duration: DEFAULT_STILL_DURATION });
  if (meta.kind === 'audio') return createClip('audio', trackId, { assetId: meta.id, name, duration: meta.duration });
  return createClip('video', trackId, { assetId: meta.id, name, duration: meta.duration });
}

export function removeAsset(assetId: ID) {
  ed().update((d) => {
    const ids = Object.values(d.clips)
      .filter((c) => c.assetId === assetId)
      .map((c) => c.id);
    removeClips(d, ids);
    delete d.assets[assetId];
  });
  previews.forget(assetId);
  media.remove(assetId);
  void deleteFile(assetId);
}

/** Re-links a missing asset with a user-provided file. */
export async function relinkAsset(assetId: ID, file: File) {
  try {
    const ra = await media.open(file, file.name, assetId);
    ed().update((d) => {
      d.assets[assetId] = { ...ra.meta, id: assetId };
    });
    void saveFile(getProject().id, assetId, file, file.name);
    previews.forget(assetId);
    if (ra.meta.hasAudio) previews.requestPeaks(assetId);
    ed().toast('success', `Relinked "${file.name}"`);
  } catch (e) {
    ed().toast('error', (e as Error).message);
  }
}

// ---------------------------------------------------------------------------
// Adding generated clips
// ---------------------------------------------------------------------------

function overlayTrack(d: Project): ID {
  // First non-magnetic video track (top-most), else create one above.
  const t = d.tracks.find((x) => x.kind === 'video' && !x.magnetic && !x.locked);
  return t ? t.id : addTrack(d, 'video', undefined, { name: 'Overlay' }).id;
}

export function addTextClip(preset?: TextPreset) {
  let id: ID | null = null;
  ed().update((d) => {
    const trackId = overlayTrack(d);
    const clip = createClip('text', trackId, {
      name: preset?.name ?? 'Text',
      text: preset?.text ?? 'Your text',
      textStyle: preset ? textPresetStyle(preset) : undefined,
      start: now(),
      duration: DEFAULT_TEXT_DURATION,
      animIn: preset?.animIn ? { type: preset.animIn, duration: 0.5 } : { type: 'fade', duration: 0.4 },
      animOut: preset?.animOut ? { type: preset.animOut, duration: 0.4 } : { type: 'fade', duration: 0.4 },
    });
    clip.transform.y = preset?.y ?? 0.5;
    insertClip(d, clip);
    id = clip.id;
  });
  if (id) ed().setSelection([id]);
}

export function addColorClip(color = '#111827') {
  let id: ID | null = null;
  ed().update((d) => {
    const track = mainVideoTrack(d);
    const clips = trackClips(d, track.id);
    const clip = createClip('color', track.id, {
      name: 'Color',
      color,
      start: track.magnetic ? nearestBoundary(clips, now()) : now(),
      duration: 3,
    });
    insertClip(d, clip);
    id = clip.id;
  });
  if (id) ed().setSelection([id]);
}

// ---------------------------------------------------------------------------
// Editing
// ---------------------------------------------------------------------------

function selectionOrUnderPlayhead(): ID[] {
  const sel = ed().selection.filter((id) => getProject().clips[id]);
  if (sel.length) return sel;
  return [];
}

export function splitAtPlayhead() {
  const t = now();
  const sel = selectionOrUnderPlayhead();
  const targets = sel.length ? sel.filter((id) => {
    const c = getProject().clips[id];
    return c && c.start < t && clipEnd(c) > t;
  }) : [];
  let created: ID[] = [];
  ed().update((d) => {
    created = splitAtTime(d, t, targets.length ? targets : undefined);
  });
  if (!created.length) ed().toast('info', 'Move the playhead over a clip to split it.', 2000);
}

export function deleteSelection(ripple?: boolean) {
  const ids = ed().selection.filter((id) => getProject().clips[id]);
  if (!ids.length) return;
  ed().update((d) => {
    removeClips(d, ids, ripple ?? false);
    pruneEmptyTracks(d);
  });
  ed().setSelection([]);
}

export function duplicateSelection() {
  const ids = ed().selection;
  if (!ids.length) return;
  let created: ID[] = [];
  ed().update((d) => {
    created = duplicateClips(d, ids);
  });
  ed().setSelection(created);
}

let clipboard: { clips: Clip[]; origin: number } | null = null;

export function copySelection() {
  const p = getProject();
  const clips = ed()
    .selection.map((id) => p.clips[id])
    .filter(Boolean)
    .map(structuredCloneClip);
  if (!clips.length) return;
  clipboard = { clips, origin: Math.min(...clips.map((c) => c.start)) };
  ed().toast('info', `Copied ${clips.length} clip${clips.length > 1 ? 's' : ''}`, 1500);
}

export function cutSelection() {
  copySelection();
  deleteSelection(true);
}

export function paste() {
  if (!clipboard) return;
  const t = now();
  const created: ID[] = [];
  ed().update((d) => {
    for (const c of clipboard!.clips) {
      const copy = structuredCloneClip(c);
      copy.id = uid('c');
      copy.start = t + (c.start - clipboard!.origin);
      if (!getTrack(d, copy.trackId)) copy.trackId = firstTrackOfKind(d, c.type === 'audio' ? 'audio' : 'video').id;
      if (copy.assetId && !d.assets[copy.assetId]) continue;
      d.clips[copy.id] = copy;
      created.push(copy.id);
    }
    for (const id of created) {
      const track = getTrack(d, d.clips[id].trackId);
      if (track?.magnetic) insertClip(d, d.clips[id]);
    }
    resolveOverlaps(d, created);
  });
  ed().setSelection(created);
}

export function selectAll() {
  ed().setSelection(Object.keys(getProject().clips));
}

export function trimToPlayhead(edge: 'start' | 'end') {
  const t = now();
  const sel = ed().selection;
  const p = getProject();
  const targets = (sel.length ? sel : clipsAtTime(p, t).map((c) => c.id)).filter((id) => {
    const c = p.clips[id];
    return c && c.start < t && clipEnd(c) > t;
  });
  if (!targets.length) return;
  let newTime = t;
  ed().update((d) => {
    const first = d.clips[targets[0]];
    const startBefore = first.start;
    rippleTrimToTime(d, t, edge, targets);
    if (edge === 'start') newTime = startBefore;
  });
  engine.seek(newTime);
}

export function nudgeSelection(frames: number) {
  const ids = ed().selection;
  if (!ids.length) return;
  const fps = getProject().fps || 30;
  ed().update((d) => moveClips(d, ids, frames / fps), { coalesce: 'nudge' });
}

export function detachAudioOfSelection() {
  const ids = ed().selection;
  let done = 0;
  ed().update((d) => {
    for (const id of ids) if (detachAudio(d, id)) done++;
  });
  if (!done) ed().toast('info', 'Select a video clip with sound to detach its audio.', 2500);
}

export function closeGap(trackId: ID, t: number) {
  ed().update((d) => {
    closeGapAt(d, trackId, t);
  });
}

// ---------------------------------------------------------------------------
// Markers & range
// ---------------------------------------------------------------------------

const MARKER_COLORS = ['#f59e0b', '#22d3ee', '#a78bfa', '#f472b6', '#34d399'];

export function addMarker() {
  const t = now();
  ed().update((d) => {
    if (d.markers.some((m) => Math.abs(m.time - t) < 1e-3)) return;
    d.markers.push({ id: uid('m'), time: t, label: `Marker ${d.markers.length + 1}`, color: MARKER_COLORS[d.markers.length % MARKER_COLORS.length] });
    d.markers.sort((a, b) => a.time - b.time);
  });
}

export function setRangePoint(which: 'in' | 'out') {
  const t = now();
  const dur = projectDuration(getProject());
  const r = ed().range ?? { start: 0, end: dur };
  let range: TimeRange = which === 'in' ? { start: t, end: Math.max(r.end, t + 0.1) } : { start: Math.min(r.start, t - 0.1), end: t };
  if (range.start < 0) range = { ...range, start: 0 };
  ed().set({ range });
}

export function clearRange() {
  ed().set({ range: null });
}

export function deleteRange() {
  const r = ed().range;
  if (!r) return;
  ed().update((d) => {
    rippleDeleteRange(d, r);
    pruneEmptyTracks(d);
  });
  ed().set({ range: null });
  engine.seek(r.start);
}

export function keepOnlyRange() {
  const r = ed().range;
  if (!r) return;
  ed().update((d) => {
    keepRange(d, r);
    pruneEmptyTracks(d);
  });
  ed().set({ range: null });
  engine.seek(0);
}

// ---------------------------------------------------------------------------
// Navigation
// ---------------------------------------------------------------------------

export function jumpEditPoint(dir: 1 | -1) {
  const t = now();
  const pts = editPoints(getProject());
  for (const m of getProject().markers) pts.push(m.time);
  pts.sort((a, b) => a - b);
  const next = dir > 0 ? pts.find((x) => x > t + 1e-3) : [...pts].reverse().find((x) => x < t - 1e-3);
  if (next !== undefined) engine.seek(next);
}

let viewportWidth = 1000;
export function setTimelineViewportWidth(w: number) {
  viewportWidth = w;
}

export function zoomToFit() {
  const dur = projectDuration(getProject());
  if (dur <= 0) return;
  ed().setPps((viewportWidth - 40) / (dur * 1.04));
  window.dispatchEvent(new CustomEvent('qc:scroll-to', { detail: 0 }));
}

export function zoomBy(factor: number) {
  ed().setPps(ed().pps * factor);
}

// ---------------------------------------------------------------------------
// Smart tools
// ---------------------------------------------------------------------------

export interface SilenceOptions {
  thresholdDb: number;
  minSilence: number;
  padding: number;
}

/** Finds silent source ranges in a clip using the waveform peaks. */
export function findSilences(clip: Clip, opts: SilenceOptions): TimeRange[] {
  if (!clip.assetId) return [];
  const peaks = previews.getPeaks(clip.assetId);
  if (!peaks || !peaks.done) return [];
  const threshold = Math.pow(10, opts.thresholdDb / 20);
  const win = 0.02;
  const srcStart = clip.in;
  const srcEnd = clip.in + clip.duration * clip.speed;
  const out: TimeRange[] = [];
  let silentFrom: number | null = null;
  for (let t = srcStart; t < srcEnd; t += win) {
    const [mn, mx] = peakRange(peaks, t, t + win);
    const amp = Math.max(-mn, mx) * clip.volume;
    const silent = amp < threshold;
    if (silent && silentFrom === null) silentFrom = t;
    if ((!silent || t + win >= srcEnd) && silentFrom !== null) {
      const end = silent ? srcEnd : t;
      if (end - silentFrom >= opts.minSilence) {
        const s = silentFrom === srcStart ? silentFrom : silentFrom + opts.padding;
        const e = end >= srcEnd - 1e-3 ? end : end - opts.padding;
        if (e - s > 0.05) out.push({ start: s, end: e });
      }
      silentFrom = null;
    }
  }
  return out;
}

/** Removes silent parts of the given clips and closes the gaps (on the clip's track). */
export function removeSilences(clipIds: ID[], opts: SilenceOptions): { removed: number; seconds: number } {
  let removed = 0;
  let seconds = 0;
  ed().update((d) => {
    for (const id of clipIds) {
      const clip = d.clips[id];
      if (!clip) continue;
      const silences = findSilences(clip, opts);
      // Convert to timeline ranges, process right-to-left so earlier ranges stay valid.
      const ranges = silences
        .map((r) => ({ start: clip.start + (r.start - clip.in) / clip.speed, end: clip.start + (r.end - clip.in) / clip.speed }))
        .reverse();
      for (const r of ranges) {
        rippleDeleteRange(d, r, [clip.trackId]);
        removed++;
        seconds += r.end - r.start;
      }
    }
  });
  return { removed, seconds };
}

/** Sets clip volume so its loudest peak hits -1 dBFS. */
export function normalizeClips(clipIds: ID[]): number {
  let n = 0;
  ed().update((d) => {
    for (const id of clipIds) {
      const c = d.clips[id];
      if (!c?.assetId) continue;
      const peaks = previews.getPeaks(c.assetId);
      if (!peaks?.done) continue;
      const [mn, mx] = peakRange(peaks, c.in, c.in + c.duration * c.speed);
      const peak = Math.max(-mn, mx);
      if (peak <= 1e-4) continue;
      c.volume = Math.min(4, Math.pow(10, -1 / 20) / peak);
      n++;
    }
  });
  return n;
}

// ---------------------------------------------------------------------------
// Misc
// ---------------------------------------------------------------------------

export async function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

export async function snapshotFrame() {
  const blob = await engine.snapshot();
  if (!blob) {
    ed().toast('error', 'Could not capture the frame.');
    return;
  }
  const t = now().toFixed(2).replace('.', '_');
  await downloadBlob(blob, `${getProject().name || 'frame'}-${t}s.png`);
}

export function togglePlay() {
  engine.toggle();
}
