/** Cameras, microphones and screen capture. */

export interface Device {
  id: string;
  label: string;
}

export const canCaptureScreen = (): boolean => typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getDisplayMedia;
export const canUseMedia = (): boolean => typeof navigator !== 'undefined' && !!navigator.mediaDevices?.getUserMedia;
export const canEncode = (): boolean => typeof VideoEncoder !== 'undefined' && typeof AudioEncoder !== 'undefined';

/** Chrome and Edge can share a tab's or the whole system's sound; other browsers can't. */
export const canShareSystemAudio = (): boolean => /Chrome\/|Edg\//.test(navigator.userAgent) && !/Mobile/.test(navigator.userAgent);

/** Whether the user already allowed (or blocked) a device, without asking. */
export async function permissionState(name: 'camera' | 'microphone'): Promise<PermissionState | 'unknown'> {
  try {
    return (await navigator.permissions.query({ name: name as PermissionName })).state;
  } catch {
    return 'unknown';
  }
}

export async function listDevices(): Promise<{ cameras: Device[]; mics: Device[] }> {
  if (!navigator.mediaDevices?.enumerateDevices) return { cameras: [], mics: [] };
  const all = await navigator.mediaDevices.enumerateDevices();
  const named = (kind: MediaDeviceKind, fallback: string) =>
    all
      .filter((d) => d.kind === kind && d.deviceId)
      .map((d, i) => ({ id: d.deviceId, label: d.label || `${fallback} ${i + 1}` }));
  return { cameras: named('videoinput', 'Camera'), mics: named('audioinput', 'Microphone') };
}

export function getCamera(deviceId: string | null): Promise<MediaStream> {
  return navigator.mediaDevices.getUserMedia({
    video: {
      deviceId: deviceId ? { exact: deviceId } : undefined,
      width: { ideal: 1280 },
      height: { ideal: 720 },
      frameRate: { ideal: 30 },
    },
    audio: false,
  });
}

export function getMicrophone(deviceId: string | null, noiseSuppression: boolean): Promise<MediaStream> {
  return navigator.mediaDevices.getUserMedia({
    audio: {
      deviceId: deviceId ? { exact: deviceId } : undefined,
      noiseSuppression,
      echoCancellation: true,
      autoGainControl: true,
      channelCount: { ideal: 1 },
    },
    video: false,
  });
}

/** Opens the browser's "choose what to share" dialog. */
export function getScreen(opts: { audio: boolean; fps: number; maxWidth: number; maxHeight: number }): Promise<MediaStream> {
  return navigator.mediaDevices.getDisplayMedia({
    video: {
      frameRate: { ideal: opts.fps, max: opts.fps },
      width: { max: opts.maxWidth },
      height: { max: opts.maxHeight },
      // Keep text sharp rather than motion smooth when the encoder is under pressure.
      ...({ cursor: 'always' } as object),
    },
    audio: opts.audio
      ? {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
          ...({ suppressLocalAudioPlayback: false } as object),
        }
      : false,
    // Options not yet in TypeScript's DOM types:
    ...({
      selfBrowserSurface: 'exclude',
      surfaceSwitching: 'include',
      systemAudio: opts.audio ? 'include' : 'exclude',
      monitorTypeSurfaces: 'include',
      preferCurrentTab: false,
    } as object),
  });
}

export function stopStream(stream: MediaStream | null | undefined) {
  stream?.getTracks().forEach((t) => t.stop());
}

/** Friendly text for getUserMedia / getDisplayMedia errors. */
export function mediaErrorText(e: unknown, what: 'camera' | 'microphone' | 'screen'): string | null {
  const name = (e as DOMException)?.name;
  if (what === 'screen' && (name === 'NotAllowedError' || name === 'AbortError')) return null; // the user closed the picker
  if (name === 'NotAllowedError') return `Access to the ${what} was blocked. Allow it in the address bar's site settings, then try again.`;
  if (name === 'NotFoundError' || name === 'OverconstrainedError') return `No ${what} was found. Check that it is connected.`;
  if (name === 'NotReadableError') return `The ${what} is being used by another app or can't be started.`;
  return `Couldn't start the ${what}: ${(e as Error)?.message ?? e}`;
}
