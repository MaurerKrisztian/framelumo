import { useEffect, useMemo, useState } from 'react';
import { Download, RotateCcw } from 'lucide-react';
import { Button, Choices, Dialog, Field, Notice, OpenInMenu, ProgressBar, SaveToLibraryButton, Segmented, Switch, usePersistentState } from '@framelumo/ui';
import { downloadFile } from '@framelumo/media/download';
import { formatBytes } from '@framelumo/media/format';
import type { MetadataTags } from 'mediabunny';
import { EXPORT_FORMATS, estimateBytes, isExportFormat, type ExportFormat, type WavDepth } from '../engine/formats';
import type { ExportSettings } from '../engine/encode';
import { editor, useEditor } from '../store';
import { formatLength } from './time';

interface Prefs {
  bitrates: Partial<Record<ExportFormat, number>>;
  wavDepth: WavDepth;
  sampleRate: number;
  channels: number;
  preventClipping: boolean;
}

const DEFAULT_PREFS: Prefs = { bitrates: {}, wavDepth: 16, sampleRate: 0, channels: 0, preventClipping: true };

const ORDER: ExportFormat[] = ['mp3', 'wav', 'm4a', 'ogg', 'flac'];

export function ExportDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const file = useEditor((s) => s.file);
  const doc = useEditor((s) => s.doc);
  const selection = useEditor((s) => s.selection);
  const busy = useEditor((s) => s.busy);
  const [prefs, setPrefs] = usePersistentState<Prefs>('framelumo.audio-editor.export', DEFAULT_PREFS);
  const [format, setFormat] = useState<ExportFormat>('mp3');
  const [name, setName] = useState('');
  const [selOnly, setSelOnly] = useState(false);
  const [tags, setTags] = useState<{ title: string; artist: string; album: string }>({ title: '', artist: '', album: '' });
  const [available, setAvailable] = useState<Record<ExportFormat, boolean> | null>(null);
  const [result, setResult] = useState<File | null>(null);
  const [running, setRunning] = useState(false);

  // Fresh choices each time it opens: the file's own format and name.
  useEffect(() => {
    if (!open || !file) return;
    setFormat(isExportFormat(file.format) ? file.format : 'mp3');
    setName(file.base);
    setSelOnly(false);
    setResult(null);
    setTags({ title: file.tags?.title ?? '', artist: file.tags?.artist ?? '', album: file.tags?.album ?? '' });
    let alive = true;
    void import('../engine/encode')
      .then((m) => m.availableFormats())
      .then((a) => alive && setAvailable(a))
      .catch(() => alive && setAvailable(null));
    return () => {
      alive = false;
    };
  }, [open, file]);

  useEffect(() => {
    if (available && !available[format]) setFormat('wav');
  }, [available, format]);

  const info = EXPORT_FORMATS[format];
  const bitrate = prefs.bitrates[format] ?? info.defaultBitrate ?? 192_000;
  const frames = doc ? (selOnly && selection ? selection.end - selection.start : doc.length) : 0;
  const seconds = doc ? frames / doc.sampleRate : 0;
  const outRate = doc ? prefs.sampleRate || doc.sampleRate : 48000;
  const outChannels = doc ? prefs.channels || doc.channels : 2;
  const estimate = useMemo(() => estimateBytes(format, seconds, outRate, outChannels, bitrate, prefs.wavDepth), [format, seconds, outRate, outChannels, bitrate, prefs.wavDepth]);

  if (!doc || !file) return null;

  const run = async () => {
    setRunning(true);
    setResult(null);
    const settings: ExportSettings = { format, bitrate, wavDepth: prefs.wavDepth, sampleRate: prefs.sampleRate, channels: prefs.channels, preventClipping: prefs.preventClipping };
    const metadata: MetadataTags | null = info.tags
      ? {
          ...(file.tags ?? {}),
          title: tags.title.trim() || undefined,
          artist: tags.artist.trim() || undefined,
          album: tags.album.trim() || undefined,
        }
      : null;
    try {
      const out = await editor.exportFile(settings, { name: name.trim() || file.base, tags: metadata, selectionOnly: selOnly && !!selection });
      if (out) {
        setResult(out);
        downloadFile(out, out.name);
      }
    } finally {
      setRunning(false);
    }
  };

  const formatOptions = ORDER.map((id) => {
    const f = EXPORT_FORMATS[id];
    const off = available ? !available[id] : false;
    return { value: id, label: f.label, description: off ? 'Not in this browser' : f.description, disabled: off };
  });

  return (
    <Dialog
      open={open}
      onClose={() => {
        if (running) editor.cancelBusy();
        onClose();
      }}
      title="Save audio"
      wide
      footer={
        result ? (
          <>
            <Button variant="ghost" icon={<RotateCcw />} onClick={() => setResult(null)}>
              Change settings
            </Button>
            <Button variant="primary" onClick={onClose}>
              Done
            </Button>
          </>
        ) : (
          <>
            <Button variant="ghost" onClick={onClose} disabled={running}>
              Cancel
            </Button>
            <Button variant="primary" icon={<Download />} loading={running} onClick={() => void run()}>
              Save {info.label}
            </Button>
          </>
        )
      }
    >
      {result ? (
        <div className="ae-export-done">
          <Notice tone="success" title="Saved">
            {result.name} · {formatBytes(result.size)}. It is in your downloads.
          </Notice>
          <div className="ae-export-next">
            <Button variant="secondary" icon={<Download />} onClick={() => downloadFile(result, result.name)}>
              Download again
            </Button>
            <SaveToLibraryButton file={result} from="audio-editor" size="md" />
            <OpenInMenu file={result} from="audio-editor" save={false} />
          </div>
        </div>
      ) : running ? (
        <div className="ae-export-progress">
          <ProgressBar value={busy?.progress ?? null} label="Saving" />
          <p className="fl-hint fl-num">
            Encoding {info.label}… {busy?.progress != null ? `${Math.round(busy.progress * 100)}%` : ''}
          </p>
          <Button size="sm" variant="ghost" onClick={() => editor.cancelBusy()}>
            Cancel
          </Button>
        </div>
      ) : (
        <div className="ae-export">
          <Field label="Format">
            <Choices<ExportFormat> label="Format" columns={150} value={format} onChange={setFormat} options={formatOptions} />
          </Field>
          {info.bitrates && (
            <Field label="Quality" hint={bitrate >= 256_000 ? 'Best quality, bigger file.' : bitrate <= 96_000 ? 'Small file, fine for speech.' : 'Good for music and speech.'}>
              <Segmented<number>
                label="Bitrate"
                value={bitrate}
                onChange={(v) => setPrefs({ ...prefs, bitrates: { ...prefs.bitrates, [format]: v } })}
                options={info.bitrates.map((b) => ({ value: b, label: `${b / 1000}k` }))}
              />
            </Field>
          )}
          {format === 'wav' && (
            <Field label="Bit depth">
              <Segmented<WavDepth>
                label="Bit depth"
                value={prefs.wavDepth}
                onChange={(v) => setPrefs({ ...prefs, wavDepth: v })}
                options={[
                  { value: 16, label: '16-bit' },
                  { value: 24, label: '24-bit' },
                  { value: 32, label: '32-bit float' },
                ]}
              />
            </Field>
          )}
          {selection && (
            <Field label="What to save">
              <Segmented<'all' | 'sel'>
                label="What to save"
                value={selOnly ? 'sel' : 'all'}
                onChange={(v) => setSelOnly(v === 'sel')}
                options={[
                  { value: 'all', label: `Whole file (${formatLength(doc.length / doc.sampleRate)})` },
                  { value: 'sel', label: `Selection (${formatLength((selection.end - selection.start) / doc.sampleRate)})` },
                ]}
              />
            </Field>
          )}
          <Field label="File name" htmlFor="ae-export-name" aside={<span className="fl-dim">.{info.ext}</span>}>
            <input id="ae-export-name" className="fl-input" value={name} onChange={(e) => setName(e.target.value)} spellCheck={false} />
          </Field>
          <details className="ae-more">
            <summary>More options</summary>
            <div className="ae-more-body">
              <div className="ae-two">
                <Field label="Sample rate">
                  <Segmented<number>
                    label="Sample rate"
                    value={prefs.sampleRate}
                    onChange={(v) => setPrefs({ ...prefs, sampleRate: v })}
                    options={[
                      { value: 0, label: `Keep (${(doc.sampleRate / 1000).toFixed(doc.sampleRate % 1000 ? 1 : 0)} kHz)` },
                      ...[44100, 48000].filter((r) => r !== doc.sampleRate).map((r) => ({ value: r, label: `${(r / 1000).toFixed(r % 1000 ? 1 : 0)} kHz` })),
                    ]}
                  />
                </Field>
                <Field label="Channels">
                  <Segmented<number>
                    label="Channels"
                    value={prefs.channels}
                    onChange={(v) => setPrefs({ ...prefs, channels: v })}
                    options={[
                      { value: 0, label: `Keep (${doc.channels === 1 ? 'mono' : 'stereo'})` },
                      { value: 1, label: 'Mono' },
                      { value: 2, label: 'Stereo' },
                    ]}
                  />
                </Field>
              </div>
              <Switch checked={prefs.preventClipping} onChange={(v) => setPrefs({ ...prefs, preventClipping: v })} label="Prevent clipping" hint="Gently holds back peaks that would go over 0 dB. Audio below that is not touched." />
              {info.tags && (
                <div className="ae-tags">
                  <Field label="Title" htmlFor="ae-tag-title">
                    <input id="ae-tag-title" className="fl-input" value={tags.title} onChange={(e) => setTags({ ...tags, title: e.target.value })} />
                  </Field>
                  <Field label="Artist" htmlFor="ae-tag-artist">
                    <input id="ae-tag-artist" className="fl-input" value={tags.artist} onChange={(e) => setTags({ ...tags, artist: e.target.value })} />
                  </Field>
                  <Field label="Album" htmlFor="ae-tag-album">
                    <input id="ae-tag-album" className="fl-input" value={tags.album} onChange={(e) => setTags({ ...tags, album: e.target.value })} />
                  </Field>
                  {file.tags?.images?.length ? <p className="fl-hint">The cover art of the original file is kept.</p> : null}
                </div>
              )}
            </div>
          </details>
          <p className="fl-hint fl-num ae-estimate">
            About {formatBytes(estimate)} · {formatLength(seconds)} · {(outRate / 1000).toFixed(outRate % 1000 ? 1 : 0)} kHz {outChannels === 1 ? 'mono' : 'stereo'}
          </p>
        </div>
      )}
    </Dialog>
  );
}
