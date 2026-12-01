import { useEffect, useState } from 'react';
import { useWebMcpTools } from '@framelumo/ui';
import { Copy, FileJson } from 'lucide-react';
import { Badge, Button, Spinner, toast } from '@framelumo/ui';
import { codecLabel, copyText, downloadFile, formatBitrate, formatBytes, formatDuration, formatFps, openInput, stripExtension } from '@framelumo/media';
import { EncodedPacketSink, type InputTrack } from 'mediabunny';
import { FilePicker, HeroText, JobError, ToolPage, useMediaFile } from '../shared/ToolPage';

/** The tool for AI agents (WebMCP), loaded only in browsers that support it. */
const loadAgent = () => import('../shared/agent');

type Row = [label: string, value: string];

interface TrackReport {
  title: string;
  badges: string[];
  rows: Row[];
}

interface Report {
  general: Row[];
  tracks: TrackReport[];
  tags: Row[];
}

const LANG = (code: string) => (code && code !== 'und' ? code : '');

/** Average distance between key frames, from the first few of them (metadata only, fast). */
async function keyFrameInterval(track: InputTrack): Promise<number | null> {
  try {
    const sink = new EncodedPacketSink(track);
    let packet = await sink.getFirstKeyPacket({ metadataOnly: true });
    if (!packet) return null;
    const first = packet.timestamp;
    let n = 0;
    let last = first;
    while (n < 30) {
      const next = await sink.getNextKeyPacket(packet, { metadataOnly: true });
      if (!next) break;
      packet = next;
      last = next.timestamp;
      n++;
    }
    return n ? (last - first) / n : null;
  } catch {
    return null;
  }
}

async function inspect(file: File): Promise<Report> {
  const input = openInput(file);
  try {
    if (!(await input.canRead())) throw new Error(`"${file.name}" isn't a video or audio file the browser can read.`);
    const format = await input.getFormat();
    const tracks = await input.getTracks();
    const duration = await input.computeDuration().catch(() => 0);
    const general: Row[] = [
      ['File', file.name],
      ['Size', `${formatBytes(file.size)} (${file.size.toLocaleString()} bytes)`],
      ['Container', format.name],
      ['MIME type', (await input.getMimeType().catch(() => '')) || file.type || '–'],
      ['Duration', `${formatDuration(duration)} (${duration.toFixed(3)} s)`],
      ['Overall bitrate', duration > 0 ? formatBitrate((file.size * 8) / duration) : '–'],
      ['Tracks', String(tracks.length)],
    ];
    const out: TrackReport[] = [];
    for (const t of tracks) {
      const rows: Row[] = [];
      const badges: string[] = [];
      const codec = await t.getCodec();
      const codecString = await t.getCodecParameterString().catch(() => null);
      rows.push(['Codec', `${codecLabel(codec)}${codecString ? ` (${codecString})` : ''}`]);
      const [first, dur, stats, bitrate, lang, name, disp, canDecode] = await Promise.all([
        t.getFirstTimestamp().catch(() => 0),
        t.computeDuration().catch(() => 0),
        t.computePacketStats(2000).catch(() => null),
        t.getAverageBitrate().catch(() => null),
        t.getLanguageCode().catch(() => ''),
        t.getName().catch(() => null),
        t.getDisposition().catch(() => null),
        t.canDecode().catch(() => false),
      ]);
      rows.push(['Duration', `${formatDuration(dur - first)}${first > 0.0005 ? ` (starts at ${first.toFixed(3)} s)` : ''}`]);
      const br = bitrate ?? stats?.averageBitrate ?? null;
      if (br && isFinite(br)) rows.push(['Bitrate', formatBitrate(br)]);
      if (stats) rows.push(['Packets', `${stats.packetCount.toLocaleString()}${stats.packetCount >= 2000 ? '+' : ''}`]);
      if (LANG(lang)) rows.push(['Language', lang]);
      if (name) rows.push(['Name', name]);
      if (disp?.default) badges.push('Default');
      if (!canDecode) badges.push('Can’t decode here');

      let title = `Track ${t.number}`;
      if (t.isVideoTrack()) {
        title = `Video · track ${t.number}`;
        const [w, h, cw, ch, rot, flip, par, color, hdr, alpha, fpsM, kfi] = await Promise.all([
          t.getDisplayWidth(),
          t.getDisplayHeight(),
          t.getCodedWidth(),
          t.getCodedHeight(),
          t.getRotation(),
          t.getFlip().catch(() => false),
          t.getPixelAspectRatio().catch(() => null),
          t.getColorSpace().catch(() => null),
          t.hasHighDynamicRange().catch(() => false),
          t.canBeTransparent().catch(() => false),
          t.computeFrameRateMetrics({ targetPacketCount: 240 }).catch(() => null),
          keyFrameInterval(t),
        ]);
        rows.splice(1, 0, ['Resolution', `${w}×${h}${cw !== w || ch !== h ? ` (stored ${cw}×${ch})` : ''}`]);
        const fps = fpsM?.bestGuessFrameRate;
        if (fps && isFinite(fps)) rows.splice(2, 0, ['Frame rate', `${formatFps(fps)} fps`]);
        if (rot) rows.push(['Rotation', `${rot}°`]);
        if (flip) rows.push(['Flip', 'Mirrored']);
        if (par && (par.num !== par.den)) rows.push(['Pixel aspect ratio', `${par.num}:${par.den}`]);
        if (color && (color.primaries || color.transfer || color.matrix)) {
          rows.push(['Colour', [color.primaries, color.transfer, color.matrix, color.fullRange ? 'full range' : color.fullRange === false ? 'limited range' : ''].filter(Boolean).join(' · ')]);
        }
        if (kfi) rows.push(['Key frame every', `${kfi.toFixed(2)} s`]);
        if (hdr) badges.push('HDR');
        if (alpha) badges.push('Transparency');
      } else if (t.isAudioTrack()) {
        title = `Audio · track ${t.number}`;
        const [channels, rate] = await Promise.all([t.getNumberOfChannels(), t.getSampleRate()]);
        rows.splice(1, 0, ['Channels', channels === 1 ? 'Mono' : channels === 2 ? 'Stereo' : `${channels} channels`], ['Sample rate', `${(rate / 1000).toFixed(rate % 1000 ? 1 : 0)} kHz`]);
      } else {
        title = `Track ${t.number} (subtitles or data)`;
      }
      out.push({ title, badges, rows });
    }

    const tags: Row[] = [];
    try {
      const m = await input.getMetadataTags();
      const add = (k: string, v: unknown) => {
        if (v === undefined || v === null || v === '') return;
        tags.push([k, v instanceof Date ? v.toLocaleString() : String(v)]);
      };
      add('Title', m.title);
      add('Artist', m.artist);
      add('Album', m.album);
      add('Genre', m.genre);
      add('Date', m.date);
      add('Created', m.creationTime);
      add('Comment', m.comment);
      add('Description', m.description);
      if (m.images?.length) add('Pictures', `${m.images.length} attached`);
    } catch {
      /* no tags */
    }
    return { general, tracks: out, tags };
  } finally {
    input.dispose();
  }
}

function asText(r: Report): string {
  const block = (title: string, rows: Row[]) => [title, ...rows.map(([k, v]) => `  ${k.padEnd(20)} ${v}`)].join('\n');
  return [block('General', r.general), ...r.tracks.map((t) => block(`${t.title}${t.badges.length ? ` [${t.badges.join(', ')}]` : ''}`, t.rows)), ...(r.tags.length ? [block('Tags', r.tags)] : [])].join('\n\n');
}

function Table({ rows }: { rows: Row[] }) {
  return (
    <dl className="vt-info">
      {rows.map(([k, v]) => (
        <div key={k}>
          <dt>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  );
}

export default function Info() {
  const media = useMediaFile(['video', 'audio']);
  const { file } = media;
  const [report, setReport] = useState<Report | null>(null);
  const [error, setError] = useState<string | null>(null);

  useWebMcpTools(loadAgent, (w) => [
    w.quickTool<{ file?: string; url?: string }>({
      description: 'Describes what is inside a video or audio file: container, duration, size, codecs, bitrate, frame rate, resolution, colour, tracks and tags. Reads only.',
      kinds: ['video', 'audio'],
      properties: {},
      readOnly: true,
      execute: async (a, { signal }) => {
        const f = await w.agentFile(a, ['video', 'audio'], signal);
        await media.open([f]);
        return asText(await inspect(f));
      },
    }),
  ]);

  useEffect(() => {
    if (!file) return;
    let alive = true;
    setReport(null);
    setError(null);
    void inspect(file).then(
      (r) => alive && setReport(r),
      (e) => alive && setError((e as Error).message),
    );
    return () => {
      alive = false;
    };
  }, [file]);

  return (
    <ToolPage page="media-info" required={[]} library={media.library}>
      {!file ? (
        <>
          <HeroText title={<>What’s inside this file?</>} text="Drop a video or audio file to see its container, codecs, bitrate, frame rate, resolution, colour, tracks and tags. Nothing is uploaded." />
          <FilePicker onFiles={(f) => void media.open(f)} dragging={media.dragging} library={media.library} page="media-info" title="Drop a video or audio file" />
        </>
      ) : (
        <div className="vt-work">
          <div className="vt-list-head">
            <strong className="vt-file-name">{file.name}</strong>
            <div className="fl-btn-row vt-push">
              {report && (
                <>
                  <Button size="sm" variant="secondary" icon={<Copy />} onClick={async () => toast((await copyText(asText(report))) ? 'Copied' : 'Could not copy', { tone: 'success' })}>
                    Copy as text
                  </Button>
                  <Button size="sm" variant="ghost" icon={<FileJson />} onClick={() => downloadFile(new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' }), `${stripExtension(file.name)}-info.json`)}>
                    JSON
                  </Button>
                </>
              )}
              <Button size="sm" variant="ghost" onClick={media.reset}>
                Another file
              </Button>
            </div>
          </div>
          {(error || media.error) && <JobError message={(error || media.error)!} />}
          {!report && !error && !media.error && (
            <div className="fl-empty">
              <Spinner label="Reading the file" /> Reading the file…
            </div>
          )}
          {report && (
            <div className="vt-info-grid">
              <section className="fl-panel fl-panel-pad">
                <div className="fl-section-title">General</div>
                <Table rows={report.general} />
              </section>
              {report.tracks.map((t) => (
                <section key={t.title} className="fl-panel fl-panel-pad">
                  <div className="fl-section-title vt-track-title">
                    {t.title}
                    {t.badges.map((b) => (
                      <Badge key={b} tone={b.startsWith('Can') ? 'warn' : 'accent'}>
                        {b}
                      </Badge>
                    ))}
                  </div>
                  <Table rows={t.rows} />
                </section>
              ))}
              {report.tags.length > 0 && (
                <section className="fl-panel fl-panel-pad">
                  <div className="fl-section-title">Tags</div>
                  <Table rows={report.tags} />
                </section>
              )}
            </div>
          )}
        </div>
      )}
    </ToolPage>
  );
}
