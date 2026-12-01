/**
 * The recorder's state machine: setup (with camera/mic previews) → countdown → recording →
 * saving → review, plus the list of saved recordings. Read with useSyncExternalStore.
 */
import { useSyncExternalStore } from 'react';
import { onLibraryChange, requestPersistentStorage } from '@framelumo/media';
import { areaPixels, type Rect } from './recorder/area';
import { createCompositor, type BubbleLayout, type Compositor } from './recorder/compositor';
import { getCamera, getMicrophone, getScreen, mediaErrorText, stopStream } from './recorder/devices';
import { cleanupUnfinished, deleteRecording, listRecordings, openRecording, renameRecording, saveMeta, type RecordingMeta, type StoredRecording } from './recorder/library';
import { AudioMixer } from './recorder/mixer';
import { Recorder, RecordingError } from './recorder/recorder';
import { defaultName, outputSize, QUALITY_BOX, recordingBitrate, type RecorderSettings } from './recorder/settings';

export type Phase = 'setup' | 'select' | 'countdown' | 'recording' | 'saving' | 'review';

export interface Review {
  meta: RecordingMeta;
  file: File;
}

interface State {
  phase: Phase;
  countdown: number;
  cameraStream: MediaStream | null;
  micStream: MediaStream | null;
  /** What is being recorded, for the live preview. */
  liveStream: MediaStream | null;
  /** The shared screen while the user selects the area to record. */
  selectStream: MediaStream | null;
  /** Frame size of the recording in progress (for the live preview's shape). */
  liveSize: { width: number; height: number } | null;
  paused: boolean;
  /** The shared screen has sound (the user ticked "Share audio"). */
  capturingSystemAudio: boolean;
  error: string | null;
  review: Review | null;
  recordings: StoredRecording[];
}

let state: State = {
  phase: 'setup',
  countdown: 0,
  cameraStream: null,
  micStream: null,
  liveStream: null,
  selectStream: null,
  liveSize: null,
  paused: false,
  capturingSystemAudio: false,
  error: null,
  review: null,
  recordings: [],
};

const listeners = new Set<() => void>();
const set = (patch: Partial<State>) => {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
};
export const getSession = () => state;
export const useSession = () =>
  useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => state,
  );

// ---------------------------------------------------------------------------
// Device previews (setup screen)
// ---------------------------------------------------------------------------

export async function enableCamera(deviceId: string | null): Promise<boolean> {
  stopStream(state.cameraStream);
  set({ cameraStream: null, error: null });
  try {
    set({ cameraStream: await getCamera(deviceId) });
    return true;
  } catch (e) {
    set({ error: mediaErrorText(e, 'camera') });
    return false;
  }
}

export function disableCamera() {
  stopStream(state.cameraStream);
  set({ cameraStream: null });
}

export async function enableMic(deviceId: string | null, noiseSuppression: boolean): Promise<boolean> {
  stopStream(state.micStream);
  set({ micStream: null, error: null });
  try {
    set({ micStream: await getMicrophone(deviceId, noiseSuppression) });
    return true;
  } catch (e) {
    set({ error: mediaErrorText(e, 'microphone') });
    return false;
  }
}

export function disableMic() {
  stopStream(state.micStream);
  set({ micStream: null });
}

export const clearError = () => set({ error: null });

// ---------------------------------------------------------------------------
// Recording
// ---------------------------------------------------------------------------

interface Active {
  recorder: Recorder;
  display: MediaStream | null;
  compositor: Compositor | null;
  mixer: AudioMixer | null;
  mode: RecorderSettings['mode'];
  width: number;
  height: number;
}

let active: Active | null = null;
let countdownCancel: (() => void) | null = null;

export const getRecorder = () => active?.recorder ?? null;

function wait(seconds: number): Promise<boolean> {
  return new Promise((resolve) => {
    let left = seconds;
    set({ countdown: left });
    const id = setInterval(() => {
      left--;
      if (left <= 0) {
        clearInterval(id);
        countdownCancel = null;
        resolve(true);
      } else set({ countdown: left });
    }, 1000);
    countdownCancel = () => {
      clearInterval(id);
      countdownCancel = null;
      resolve(false);
    };
  });
}

export function cancelCountdown() {
  countdownCancel?.();
}

function releaseActive() {
  if (!active) return;
  active.compositor?.stop();
  active.mixer?.close();
  stopStream(active.display);
  active = null;
}

/** The shared screen waiting for the user to select an area. */
let pending: { settings: RecorderSettings; display: MediaStream } | null = null;

export async function startRecording(s: RecorderSettings): Promise<void> {
  if (state.phase !== 'setup') return;
  set({ error: null });
  void requestPersistentStorage();
  let display: MediaStream | null = null;
  // 1. Ask what to share (screen mode). Closing the dialog just returns to setup.
  if (s.mode === 'screen') {
    const box = QUALITY_BOX[s.quality];
    try {
      display = await getScreen({ audio: s.systemAudio, fps: s.fps, maxWidth: Math.max(box.width, box.height), maxHeight: Math.max(box.width, box.height) });
    } catch (e) {
      const msg = mediaErrorText(e, 'screen');
      if (msg) set({ error: msg });
      return;
    }
    // Recording part of it: show the shared screen so the user can select the area first.
    if (s.area === 'select') {
      pending = { settings: s, display };
      display.getVideoTracks()[0]?.addEventListener('ended', cancelArea, { once: true });
      set({ phase: 'select', selectStream: display });
      return;
    }
  } else if (!state.cameraStream && !(await enableCamera(s.cameraId))) {
    return;
  }
  await beginCapture(s, display, null);
}

/** Records the selected area (fractions of the shared frame), or everything when `crop` is null. */
export async function confirmArea(crop: Rect | null): Promise<void> {
  if (state.phase !== 'select' || !pending) return;
  const { settings, display } = pending;
  pending = null;
  await beginCapture(settings, display, crop);
}

/** Stops sharing and goes back to the setup screen. */
export function cancelArea() {
  if (!pending) return;
  stopStream(pending.display);
  pending = null;
  set({ phase: 'setup', selectStream: null });
}

async function beginCapture(s: RecorderSettings, captured: MediaStream | null, crop: Rect | null): Promise<void> {
  let display = captured;
  try {
    // The microphone is opened after the screen picker (which needs the click's user activation).
    if (s.mic && !state.micStream && !(await enableMic(s.micId, s.noiseSuppression))) {
      stopStream(display);
      set({ phase: 'setup', selectStream: null });
      return;
    }

    // 2. Countdown, so the first seconds aren't spent switching windows.
    if (s.countdown) {
      set({ phase: 'countdown', selectStream: null });
      const ok = await wait(3);
      if (!ok || (display && !display.getVideoTracks()[0]?.readyState?.startsWith('live'))) {
        stopStream(display);
        set({ phase: 'setup', countdown: 0 });
        return;
      }
    }

    // 3. Build the video and audio tracks.
    const camTrack = state.cameraStream?.getVideoTracks()[0] ?? null;
    const source = s.mode === 'screen' ? display!.getVideoTracks()[0] : camTrack;
    if (!source) throw new RecordingError('Nothing to record: no screen or camera was selected.');
    const settings = source.getSettings();
    const frame = { width: settings.width ?? 1920, height: settings.height ?? 1080 };
    const area = crop ? areaPixels(crop, frame) : frame;
    const size = outputSize(area.width, area.height, s.quality);
    const fps = s.mode === 'camera' ? Math.min(s.fps, Math.round(settings.frameRate ?? 30) || 30) : s.fps;
    const bubble = s.mode === 'screen' && s.camera && camTrack ? camTrack : null;
    let compositor: Compositor | null = null;
    let video: MediaStreamTrack = source;
    if (s.mode === 'screen' && (bubble || crop)) {
      compositor = createCompositor(source, bubble, { ...size, fps, layout: layoutFrom(s), crop });
      video = compositor.track;
    }
    const audioTracks = [...(s.mic ? (state.micStream?.getAudioTracks() ?? []) : []), ...(display?.getAudioTracks() ?? [])];
    let mixer: AudioMixer | null = null;
    let audio: MediaStreamTrack | null = null;
    if (audioTracks.length > 1) {
      mixer = new AudioMixer(audioTracks);
      await mixer.resume();
      audio = mixer.track;
    } else audio = audioTracks[0] ?? null;

    // 4. Start encoding.
    const recorder = await Recorder.start(
      { video, audio, ...size, fps, bitrate: recordingBitrate(size.width, size.height, fps, s.mode), content: s.mode, format: s.format },
      (e) => void failRecording(e),
    );
    active = { recorder, display, compositor, mixer, mode: s.mode, ...size };
    display = null;
    // Stop when the user clicks the browser's own "Stop sharing" button.
    source.addEventListener('ended', () => void stopRecording(), { once: true });
    set({
      phase: 'recording',
      paused: false,
      countdown: 0,
      selectStream: null,
      liveStream: new MediaStream([video]),
      liveSize: size,
      capturingSystemAudio: !!active.display?.getAudioTracks().length,
    });
  } catch (e) {
    stopStream(display);
    releaseActive();
    set({ phase: 'setup', countdown: 0, selectStream: null, error: e instanceof RecordingError ? e.message : `Couldn't start recording: ${(e as Error)?.message ?? e}` });
  }
}

function layoutFrom(s: RecorderSettings): BubbleLayout {
  return { shape: s.bubbleShape, size: s.bubbleSize, corner: s.bubbleCorner, mirror: true };
}

/** Moves or resizes the camera bubble while recording. */
export function updateBubble(s: RecorderSettings) {
  active?.compositor?.setLayout(layoutFrom(s));
}

export function togglePause() {
  const r = active?.recorder;
  if (!r) return;
  if (r.paused) r.resume();
  else r.pause();
  set({ paused: r.paused });
}

async function failRecording(e: Error) {
  console.error('[recorder]', e);
  // Save what was recorded so far rather than losing it.
  await stopRecording(`Recording stopped because of an error: ${e.message}`);
}

let stopping = false;

export async function stopRecording(errorMessage?: string): Promise<void> {
  if (!active || stopping) return;
  stopping = true;
  const { recorder, mode, width, height } = active;
  set({ phase: 'saving', liveStream: null });
  try {
    const result = await recorder.stop();
    releaseActive();
    const meta: RecordingMeta = {
      id: result.id,
      name: defaultName(new Date(), mode),
      ext: result.file.name.endsWith('.webm') ? 'webm' : 'mp4',
      mime: result.file.type,
      createdAt: Date.now(),
      duration: result.duration,
      size: result.file.size,
      width,
      height,
    };
    await saveMeta(meta, result.file).catch((e) => console.warn('[recorder] could not save details', e));
    const file = (await openRecording(meta)) ?? result.file;
    set({ phase: 'review', review: { meta, file }, error: errorMessage ?? null });
    void refreshRecordings();
  } catch (e) {
    releaseActive();
    set({ phase: 'setup', error: `The recording couldn't be saved: ${(e as Error)?.message ?? e}` });
  } finally {
    stopping = false;
  }
}

export async function discardRecording(): Promise<void> {
  if (!active) return;
  const r = active.recorder;
  releaseActive();
  set({ phase: 'setup', liveStream: null, paused: false });
  await r.cancel();
}

// ---------------------------------------------------------------------------
// Saved recordings
// ---------------------------------------------------------------------------

export async function refreshRecordings(): Promise<void> {
  const list = await listRecordings();
  for (const r of state.recordings) if (r.thumb) URL.revokeObjectURL(r.thumb);
  set({ recordings: list });
}

export async function openReview(meta: RecordingMeta): Promise<void> {
  const file = await openRecording(meta);
  if (!file) {
    set({ error: 'That recording could not be found.' });
    return void refreshRecordings();
  }
  set({ phase: 'review', review: { meta, file } });
}

export function closeReview() {
  set({ phase: 'setup', review: null });
}

export async function rename(meta: RecordingMeta, name: string): Promise<void> {
  const clean = name.trim() || meta.name;
  await renameRecording(meta.id, clean);
  if (state.review?.meta.id === meta.id) set({ review: { ...state.review, meta: { ...meta, name: clean } } });
  void refreshRecordings();
}

export async function remove(meta: RecordingMeta): Promise<void> {
  await deleteRecording(meta);
  if (state.review?.meta.id === meta.id) set({ phase: 'setup', review: null });
  void refreshRecordings();
}

export async function initLibrary(): Promise<void> {
  await cleanupUnfinished();
  await refreshRecordings();
  // Recordings can also be renamed or deleted from My files in any tool.
  onLibraryChange(() => {
    void refreshRecordings();
    const open = state.review;
    if (open) void openRecording(open.meta).then((f) => !f && state.review?.meta.id === open.meta.id && set({ phase: 'setup', review: null }));
  });
}
