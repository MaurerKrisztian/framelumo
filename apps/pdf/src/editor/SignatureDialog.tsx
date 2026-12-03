import { useEffect, useRef, useState } from 'react';
import { Eraser, ImagePlus, PenLine, Trash2, Type, Upload } from 'lucide-react';
import { Button, Dialog, Segmented, Switch, pickFiles, toast } from '@framelumo/ui';
import { inkPath } from '../engine/geometry';
import type { RGB } from '../engine/stamp';
import { loadScriptFonts, SCRIPT_FONTS } from '../lib/fonts';
import { inkSignature, loadSignatures, saveSignatures, typedSignature, uploadedSignature, type Role, type Signature } from './signatures';

type Tab = 'draw' | 'type' | 'upload';

const INKS: { label: string; css: string; rgb: RGB }[] = [
  { label: 'Black', css: '#111111', rgb: [0.07, 0.07, 0.07] },
  { label: 'Blue', css: '#1d3fbf', rgb: [0.11, 0.25, 0.75] },
  { label: 'Red', css: '#b91c1c', rgb: [0.73, 0.11, 0.11] },
];

/** Making a signature (or initials): draw it, type it or upload a picture of it. Picking one places it. */
export function SignatureDialog({ open, role, onClose, onPick }: { open: boolean; role: Role; onClose: () => void; onPick: (s: Signature) => void }) {
  const [tab, setTab] = useState<Tab>('draw');
  const [ink, setInk] = useState(0);
  const [saved, setSaved] = useState<Signature[]>(() => loadSignatures());
  const [remember, setRemember] = useState(true);
  const mine = saved.filter((s) => s.role === role);

  const use = (s: Signature, keep: boolean) => {
    if (keep) {
      const next = [s, ...saved.filter((x) => x.id !== s.id)];
      setSaved(next);
      saveSignatures(next);
    }
    onPick(s);
  };
  const forget = (id: string) => {
    const next = saved.filter((x) => x.id !== id);
    setSaved(next);
    saveSignatures(next);
  };
  const what = role === 'signature' ? 'signature' : 'initials';

  return (
    <Dialog open={open} onClose={onClose} title={role === 'signature' ? 'Your signature' : 'Your initials'} wide>
      {mine.length > 0 && (
        <section className="pd-sig-saved" aria-label={`Saved ${what}`}>
          <h3 className="fl-section-title">Use a saved one</h3>
          <ul>
            {mine.map((s) => (
              <li key={s.id}>
                <button type="button" className="pd-sig-card" onClick={() => use(s, true)} title={`Place this ${what}`}>
                  <SignaturePreview sig={s} />
                </button>
                <Button size="sm" variant="ghost" iconOnly icon={<Trash2 />} title="Forget it on this device" onClick={() => forget(s.id)} />
              </li>
            ))}
          </ul>
          <h3 className="fl-section-title">Or make a new one</h3>
        </section>
      )}
      <Segmented<Tab>
        label={`How to make your ${what}`}
        value={tab}
        onChange={setTab}
        options={[
          { value: 'draw', label: <span className="pd-tab"><PenLine aria-hidden="true" /> Draw</span> },
          { value: 'type', label: <span className="pd-tab"><Type aria-hidden="true" /> Type</span> },
          { value: 'upload', label: <span className="pd-tab"><Upload aria-hidden="true" /> Upload</span> },
        ]}
      />
      <div className="pd-sig-inks" role="radiogroup" aria-label="Ink colour">
        {INKS.map((c, i) => (
          <button key={c.label} type="button" role="radio" aria-checked={ink === i} title={c.label} aria-label={c.label} className="pd-ink" style={{ background: c.css }} onClick={() => setInk(i)} />
        ))}
      </div>
      {tab === 'draw' && <DrawPad color={INKS[ink]} role={role} onDone={(s) => use(s, remember)} />}
      {tab === 'type' && <TypePad color={INKS[ink].css} role={role} onDone={(s) => use(s, remember)} />}
      {tab === 'upload' && <UploadPad role={role} onDone={(s) => use(s, remember)} />}
      <Switch checked={remember} onChange={setRemember} label="Remember it on this device" hint="Kept in this browser only, so you can sign the next PDF in one click." />
    </Dialog>
  );
}

export function SignaturePreview({ sig }: { sig: Signature }) {
  if (sig.kind === 'image') return <img src={sig.dataUrl} alt="" />;
  return (
    <svg viewBox={`0 0 1 ${sig.ratio}`} aria-hidden="true">
      {sig.paths.map((p, i) => (
        <path key={i} d={inkPath(p)} fill="none" stroke={`rgb(${sig.color.map((v) => Math.round(v * 255)).join(',')})`} strokeWidth={sig.width} strokeLinecap="round" strokeLinejoin="round" />
      ))}
    </svg>
  );
}

function DrawPad({ color, role, onDone }: { color: (typeof INKS)[number]; role: Role; onDone: (s: Signature) => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [strokes, setStrokes] = useState<number[][]>([]);
  const current = useRef<number[] | null>(null);
  const lineWidth = role === 'signature' ? 3 : 3.5;

  // Redraw everything (strokes are smoothed the same way they will be in the PDF).
  const paint = (list: number[][]) => {
    const c = canvas.current;
    if (!c) return;
    const ratio = window.devicePixelRatio || 1;
    const w = c.clientWidth;
    const h = c.clientHeight;
    if (c.width !== Math.round(w * ratio)) {
      c.width = Math.round(w * ratio);
      c.height = Math.round(h * ratio);
    }
    const ctx = c.getContext('2d')!;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.strokeStyle = color.css;
    ctx.lineWidth = lineWidth;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    for (const p of list) ctx.stroke(new Path2D(inkPath(p)));
  };
  useEffect(() => paint(strokes));

  const point = (e: { clientX: number; clientY: number }) => {
    const r = canvas.current!.getBoundingClientRect();
    return [e.clientX - r.left, e.clientY - r.top];
  };

  return (
    <div className="pd-sig-pad">
      <canvas
        ref={canvas}
        className="pd-sig-canvas"
        aria-label={`Draw your ${role === 'signature' ? 'signature' : 'initials'} here`}
        onPointerDown={(e) => {
          e.preventDefault();
          (e.currentTarget as HTMLCanvasElement).setPointerCapture(e.pointerId);
          current.current = point(e);
          setStrokes((s) => [...s, current.current!]);
        }}
        onPointerMove={(e) => {
          if (!current.current) return;
          // Every coalesced point, so fast strokes stay smooth.
          const events = e.nativeEvent.getCoalescedEvents?.() ?? [e.nativeEvent];
          for (const ev of events) current.current.push(...point(ev));
          setStrokes((s) => [...s.slice(0, -1), [...current.current!]]);
        }}
        onPointerUp={() => {
          current.current = null;
        }}
        onPointerCancel={() => {
          current.current = null;
        }}
      />
      <div className="pd-sig-line" aria-hidden="true" />
      <div className="fl-btn-row pd-sig-actions">
        <Button variant="ghost" icon={<Eraser />} disabled={!strokes.length} onClick={() => setStrokes([])}>
          Clear
        </Button>
        <span className="pd-push" />
        <Button
          variant="primary"
          disabled={!strokes.length}
          onClick={() => {
            const s = inkSignature(strokes, color.rgb, lineWidth, role);
            if (s) onDone(s);
          }}
        >
          Use it
        </Button>
      </div>
    </div>
  );
}

function TypePad({ color, role, onDone }: { color: string; role: Role; onDone: (s: Signature) => void }) {
  const [text, setText] = useState('');
  const [font, setFont] = useState<string>(SCRIPT_FONTS[0].family);
  const [ready, setReady] = useState(false);
  useEffect(() => void loadScriptFonts().then(() => setReady(true), () => setReady(true)), []);
  return (
    <div className="pd-sig-pad">
      <input
        className="fl-input pd-sig-input"
        placeholder={role === 'signature' ? 'Your name' : 'Your initials'}
        value={text}
        autoFocus
        onChange={(e) => setText(e.target.value)}
        aria-label={role === 'signature' ? 'Your name' : 'Your initials'}
      />
      <div className="pd-sig-fonts" role="radiogroup" aria-label="Style">
        {SCRIPT_FONTS.map((f) => (
          <button key={f.id} type="button" role="radio" aria-checked={font === f.family} className="pd-sig-font" onClick={() => setFont(f.family)}>
            <span style={{ fontFamily: f.family, color }}>{text || (role === 'signature' ? 'Your name' : 'AB')}</span>
            <small className="fl-dim">{f.label}</small>
          </button>
        ))}
      </div>
      <div className="fl-btn-row pd-sig-actions">
        <span className="pd-push" />
        <Button
          variant="primary"
          disabled={!text.trim() || !ready}
          onClick={() => {
            const s = typedSignature(text.trim(), font, color, role);
            if (s) onDone(s);
          }}
        >
          Use it
        </Button>
      </div>
    </div>
  );
}

function UploadPad({ role, onDone }: { role: Role; onDone: (s: Signature) => void }) {
  const [clear, setClear] = useState(true);
  const [busy, setBusy] = useState(false);
  const choose = async () => {
    const [f] = await pickFiles('image/*', false);
    if (!f) return;
    setBusy(true);
    try {
      const s = await uploadedSignature(f, clear, role);
      if (s) onDone(s);
      else toast('Nothing was found on that picture. Try one with darker ink.', { tone: 'error' });
    } catch {
      toast("That picture can't be read in this browser.", { tone: 'error' });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="pd-sig-pad pd-sig-upload">
      <p className="fl-dim">A photo or scan of your signature on white paper works best.</p>
      <Switch checked={clear} onChange={setClear} label="Remove the paper behind it" />
      <Button variant="primary" icon={<ImagePlus />} loading={busy} onClick={() => void choose()}>
        Choose a picture
      </Button>
    </div>
  );
}
