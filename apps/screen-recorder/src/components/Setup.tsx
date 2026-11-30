import { useEffect, useRef, useState } from 'react';
import { Camera, CameraOff, Circle, Crop, Mic, MicOff, Monitor, Square, Timer, Volume2, Webcam } from 'lucide-react';
import { Button, Choices, Field, Meter, Notice, Segmented, Select, Switch } from '@framelumo/ui';
import { canCaptureScreen, canShareSystemAudio, listDevices, permissionState, type Device } from '../recorder/devices';
import { watchLevel } from '../recorder/mixer';
import { DEFAULT_AREA } from '../recorder/area';
import { bubbleRect, QUALITY_BOX, type BubbleSize, type Corner, type Quality, type RecorderSettings } from '../recorder/settings';
import { disableCamera, disableMic, enableCamera, enableMic, startRecording, useSession } from '../session';

export function Setup({ settings, onChange }: { settings: RecorderSettings; onChange: (s: RecorderSettings) => void }) {
  const { cameraStream, micStream, phase } = useSession();
  const [devices, setDevices] = useState<{ cameras: Device[]; mics: Device[] }>({ cameras: [], mics: [] });
  const set = <K extends keyof RecorderSettings>(k: K, v: RecorderSettings[K]) => onChange({ ...settings, [k]: v });
  const screenOk = canCaptureScreen();
  const mode = screenOk ? settings.mode : 'camera';
  const wantsCamera = mode === 'camera' || settings.camera;

  // Device lists (labels appear once a permission has been granted).
  useEffect(() => {
    const refresh = () => void listDevices().then(setDevices);
    refresh();
    navigator.mediaDevices?.addEventListener?.('devicechange', refresh);
    return () => navigator.mediaDevices?.removeEventListener?.('devicechange', refresh);
  }, [cameraStream, micStream]);

  // Keep camera / mic previews in sync with the toggles. Devices the user hasn't allowed yet are only
  // opened after they turn them on (or press Test), never just because the page loaded.
  const [asked, setAsked] = useState({ camera: false, mic: false });
  useEffect(() => {
    if (!wantsCamera) return disableCamera();
    let live = true;
    void permissionState('camera').then((p) => live && (p === 'granted' || asked.camera) && void enableCamera(settings.cameraId));
    return () => void (live = false);
  }, [wantsCamera, settings.cameraId, asked.camera]);
  useEffect(() => {
    if (!settings.mic) return disableMic();
    let live = true;
    void permissionState('microphone').then((p) => live && (p === 'granted' || asked.mic) && void enableMic(settings.micId, settings.noiseSuppression));
    return () => void (live = false);
  }, [settings.mic, settings.micId, settings.noiseSuppression, asked.mic]);
  const askCamera = () => setAsked((a) => ({ ...a, camera: true }));
  const askMic = () => setAsked((a) => ({ ...a, mic: true }));

  const box = QUALITY_BOX[settings.quality];

  return (
    <div className="sr-setup">
      <div className="sr-setup-main">
        <Stage settings={{ ...settings, mode }} cameraStream={cameraStream} onCorner={(c) => set('bubbleCorner', c)} onEnableCamera={askCamera} />
        <div className="sr-start">
          <Button variant="primary" size="lg" icon={<Circle className="sr-rec-icon" />} onClick={() => void startRecording({ ...settings, mode })} disabled={phase !== 'setup'}>
            Start recording
          </Button>
          <p className="fl-hint">
            {mode === 'camera'
              ? 'Records your camera and microphone.'
              : settings.area === 'select'
                ? 'Next, your browser asks which screen, window or tab to share, then you select the part to record.'
                : 'Next, your browser asks which screen, window or tab to share.'}
            {settings.countdown ? ' Recording starts after a 3-second countdown.' : ''}
          </p>
        </div>
      </div>

      <aside className="sr-setup-side fl-panel fl-panel-pad">
        {!screenOk && (
          <div style={{ marginBottom: 14 }}>
            <Notice tone="info">This browser can’t record the screen (phones and tablets can’t). You can still record your camera.</Notice>
          </div>
        )}
        <Field label="Record">
          <Choices
            label="What to record"
            columns={130}
            value={mode}
            onChange={(m) => set('mode', m)}
            options={[
              { value: 'screen', label: 'Screen', description: 'Screen, window or tab', icon: <Monitor />, disabled: !screenOk },
              { value: 'camera', label: 'Camera only', description: 'Just you on camera', icon: <Webcam /> },
            ]}
          />
        </Field>
        {mode === 'screen' && (
          <div className="sr-area-field">
            <Field label="Area" hint={settings.area === 'select' ? 'After you choose a screen or window, you draw a box around the part to record.' : undefined}>
              <Segmented<'full' | 'select'>
                label="Area to record"
                options={[
                  { value: 'full', label: 'Everything shared' },
                  { value: 'select', label: 'Select an area' },
                ]}
                value={settings.area}
                onChange={(a) => set('area', a)}
              />
            </Field>
          </div>
        )}

        <div className="sr-sources">
          {mode === 'screen' && (
            <Switch
              checked={settings.camera}
              onChange={(v) => {
                set('camera', v);
                if (v) askCamera();
              }}
              label="Camera bubble"
              hint="Your camera in a corner of the video"
            />
          )}
          {wantsCamera && devices.cameras.length > 1 && (
            <Select label="Camera" options={devices.cameras.map((d) => ({ value: d.id, label: d.label }))} value={settings.cameraId ?? devices.cameras[0].id} onChange={(id) => set('cameraId', id)} />
          )}
          {mode === 'screen' && settings.camera && (
            <div className="sr-bubble-opts">
              <Segmented<'circle' | 'rounded'>
                label="Bubble shape"
                options={[
                  { value: 'circle', label: <Circle aria-label="Circle" className="sr-ico" /> },
                  { value: 'rounded', label: <Square aria-label="Rounded square" className="sr-ico" /> },
                ]}
                value={settings.bubbleShape}
                onChange={(v) => set('bubbleShape', v)}
              />
              <Segmented<BubbleSize>
                label="Bubble size"
                options={[
                  { value: 'small', label: 'S' },
                  { value: 'medium', label: 'M' },
                  { value: 'large', label: 'L' },
                ]}
                value={settings.bubbleSize}
                onChange={(v) => set('bubbleSize', v)}
              />
            </div>
          )}

          <Switch
            checked={settings.mic}
            onChange={(v) => {
              set('mic', v);
              if (v) askMic();
            }}
            label="Microphone"
            hint={settings.mic ? undefined : 'Your voice won’t be recorded'}
          />
          {settings.mic && (
            <div className="sr-mic">
              {devices.mics.length > 1 && <Select label="Microphone" options={devices.mics.map((d) => ({ value: d.id, label: d.label }))} value={settings.micId ?? devices.mics[0].id} onChange={(id) => set('micId', id)} />}
              <MicLevel stream={micStream} onTest={askMic} />
              <Switch checked={settings.noiseSuppression} onChange={(v) => set('noiseSuppression', v)} label="Reduce background noise" />
            </div>
          )}
          {mode === 'screen' && (
            <Switch
              checked={settings.systemAudio}
              onChange={(v) => set('systemAudio', v)}
              label="Computer sound"
              disabled={!canShareSystemAudio()}
              hint={canShareSystemAudio() ? 'Tick “Share audio” in the dialog. Works best for tabs; whole-screen sound on Windows and ChromeOS.' : 'Recording computer sound needs Chrome or Edge on a computer.'}
            />
          )}
        </div>

        <hr className="fl-divider" />
        <div className="sr-quality">
          <Field label="Quality" htmlFor="sr-q">
            <Select<Quality> id="sr-q" options={(Object.keys(QUALITY_BOX) as Quality[]).map((q) => ({ value: q, label: QUALITY_BOX[q].label }))} value={settings.quality} onChange={(q) => set('quality', q)} />
          </Field>
          <Field label="Frame rate">
            <Segmented<30 | 60>
              label="Frame rate"
              options={[
                { value: 30, label: '30 fps' },
                { value: 60, label: '60 fps' },
              ]}
              value={settings.fps}
              onChange={(f) => set('fps', f)}
            />
          </Field>
        </div>
        <div className="sr-quality">
          <Field label="Format">
            <Segmented<'mp4' | 'webm'>
              label="Format"
              options={[
                { value: 'mp4', label: 'MP4' },
                { value: 'webm', label: 'WebM' },
              ]}
              value={settings.format}
              onChange={(f) => set('format', f)}
            />
          </Field>
          <div className="sr-countdown">
            <Switch checked={settings.countdown} onChange={(v) => set('countdown', v)} label={<span className="sr-inline"><Timer className="sr-ico" /> Countdown</span>} />
          </div>
        </div>
        <p className="fl-hint">
          {box.label}, {settings.fps} fps, {settings.format.toUpperCase()}. Saved on this device as you record, with no time limit.
        </p>
      </aside>
    </div>
  );
}

/** A preview of the layout: the screen as a placeholder and the live camera in its bubble. */
function Stage({ settings, cameraStream, onCorner, onEnableCamera }: { settings: RecorderSettings; cameraStream: MediaStream | null; onCorner: (c: Corner) => void; onEnableCamera: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    if (video.current) video.current.srcObject = cameraStream;
  }, [cameraStream]);
  const W = 1600;
  const H = 900;
  const screen = settings.mode === 'screen';
  // With a selected area, the recording is that area, so the bubble sits in its corner.
  const area = screen && settings.area === 'select' ? (settings.areaRect ?? DEFAULT_AREA) : null;
  const ax = area ? area.x * W : 0;
  const ay = area ? area.y * H : 0;
  const b = bubbleRect(area ? area.w * W : W, area ? area.h * H : H, settings.bubbleSize, settings.bubbleCorner);
  const r = { x: ax + b.x, y: ay + b.y, size: b.size };
  const pct = (v: number, of: number) => `${(v / of) * 100}%`;
  const showCam = !screen || settings.camera;
  return (
    <div className={`sr-stage${screen ? '' : ' is-camera'}`}>
      {screen && (
        <div className="sr-stage-screen" aria-hidden="true">
          <Monitor />
          <span>Your screen, window or tab</span>
        </div>
      )}
      {area && (
        <div
          className="sr-stage-area"
          style={{ left: `${area.x * 100}%`, top: `${area.y * 100}%`, width: `${area.w * 100}%`, height: `${area.h * 100}%` }}
          aria-hidden="true"
        />
      )}
      {showCam && (
        <div
          className={`sr-stage-cam${settings.bubbleShape === 'circle' && screen ? ' is-circle' : ''}${screen ? '' : ' is-full'}`}
          style={screen ? { left: pct(r.x, W), top: pct(r.y, H), width: pct(r.size, W), height: pct(r.size, H) } : undefined}
        >
          {cameraStream ? (
            <video ref={video} autoPlay muted playsInline />
          ) : (
            <button type="button" className="sr-cam-enable" onClick={onEnableCamera} title="Turn on the camera preview">
              <CameraOff aria-hidden="true" />
              <span>Show camera</span>
            </button>
          )}
        </div>
      )}
      {screen && settings.camera && (
        <div className="sr-corners" role="radiogroup" aria-label="Bubble position">
          {(['tl', 'tr', 'bl', 'br'] as Corner[]).map((c) => (
            <button key={c} type="button" role="radio" aria-checked={settings.bubbleCorner === c} className={`sr-corner sr-corner-${c}`} onClick={() => onCorner(c)} title="Move the camera here" />
          ))}
        </div>
      )}
      <div className="sr-stage-badges">
        {screen && <span className="fl-badge">{area ? <Crop /> : <Monitor />} {area ? 'Selected area' : 'Screen'}</span>}
        {showCam && <span className="fl-badge">{cameraStream ? <Camera /> : <CameraOff />} Camera</span>}
        {settings.mic && <span className="fl-badge"><Mic /> Mic</span>}
        {!settings.mic && <span className="fl-badge"><MicOff /> No mic</span>}
        {screen && settings.systemAudio && canShareSystemAudio() && <span className="fl-badge"><Volume2 /> Computer sound</span>}
      </div>
    </div>
  );
}

function MicLevel({ stream, onTest }: { stream: MediaStream | null; onTest: () => void }) {
  const [level, setLevel] = useState(0);
  useEffect(() => {
    const track = stream?.getAudioTracks()[0];
    if (!track) return;
    const w = watchLevel(track, setLevel);
    return () => w.stop();
  }, [stream]);
  if (!stream) {
    return (
      <Button size="sm" variant="secondary" icon={<Mic />} onClick={onTest}>
        Test microphone
      </Button>
    );
  }
  return (
    <div className="sr-meter">
      <Mic aria-hidden="true" />
      <Meter value={level} label="Microphone level" />
    </div>
  );
}
