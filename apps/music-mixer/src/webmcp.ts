/** Music Mixer tools for AI agents (WebMCP): the same mix, edits, playback and export as the page. */
import { defineTool, fileInputProperties, jsonResult, textResult, ToolError, waitFor, type AnyTool } from '@framelumo/webmcp';
import { camelotName, keyName } from './engine/keys';
import { EXPORT_FORMATS, isExportFormat, type ExportFormat } from './engine/formats';
import type { SortMode } from './engine/sort';
import { EQ_KILL, type MixTrack, type TempoMode, type Transition, type TransitionKind } from './engine/types';
import type { Mixer } from './store';

const site = () => import('@framelumo/webmcp/site');

const r = (v: number, d = 2) => Math.round(v * 10 ** d) / 10 ** d;
const KINDS: TransitionKind[] = ['blend', 'bass', 'filter', 'echo', 'cut', 'gap'];
const SORTS: SortMode[] = ['smooth', 'bpm-up', 'bpm-down', 'key', 'title', 'shuffle'];
const TEMPOS: TempoMode[] = ['match', 'fixed', 'original'];

function describe(mixer: Mixer) {
  const s = mixer.state;
  const p = s.project;
  if (!p) return { open: false, saved_mixes: s.mixes?.map((m) => ({ id: m.id, name: m.name, songs: m.songs })) ?? [] };
  const plan = s.plan;
  return {
    open: true,
    name: p.name,
    duration_seconds: plan ? r(plan.duration) : 0,
    playing: s.playing,
    position_seconds: r(mixer.position),
    settings: p.settings,
    songs: p.tracks.map((t, i) => {
      const a = mixer.analysisOf(t);
      const pl = plan?.placements.find((x) => x.id === t.id);
      const tr = pl && plan ? plan.transitions.find((x) => plan.placements[x.from]?.id === t.id) : undefined;
      const st = s.status[t.id];
      return {
        id: t.id,
        position: i + 1,
        title: t.title,
        artist: t.artist,
        file: t.name,
        status: st?.kind ?? 'loading',
        ...(st?.kind === 'error' ? { error: st.message } : {}),
        bpm: r(t.bpm ?? a?.bpm ?? 0) || null,
        bpm_set_by_user: t.bpm !== null,
        key: a?.key != null ? `${keyName(a.key)} (${camelotName(a.key)})` : null,
        loudness_lufs: a?.lufs != null ? r(a.lufs, 1) : null,
        length_seconds: a ? r(a.duration) : null,
        plays_from: pl ? { file_seconds: r(pl.srcIn), to_file_seconds: r(pl.srcOut), mix_seconds: r(pl.inAt), to_mix_seconds: r(pl.outAt) } : null,
        gain_db: t.gain,
        eq_db: t.eq,
        transition_to_next:
          i < p.tracks.length - 1
            ? {
                kind: tr?.kind ?? t.next.kind,
                automatic: t.next.auto,
                bars: tr?.bars ?? t.next.bars,
                seconds: tr ? r(tr.seconds) : t.next.seconds,
                gap_seconds: t.next.gap,
                beat_matched: tr?.synced ?? null,
                starts_at_mix_seconds: tr ? r(tr.start) : null,
                tempo_change_percent: tr?.synced ? r((tr.ratio - 1) * 100, 1) : null,
              }
            : null,
      };
    }),
    can_undo: s.undoLabel,
    can_redo: s.redoLabel,
  };
}

export function mixerTools(mixer: Mixer): AnyTool[] {
  const need = () => {
    if (!mixer.state.project?.tracks.length) throw new ToolError('The mix is empty: add songs first (mixer_add_song).');
  };
  /** A song by id or by its position (1-based). */
  const song = (ref: string | number | undefined): MixTrack => {
    need();
    const tracks = mixer.state.project!.tracks;
    const t = typeof ref === 'number' ? tracks[ref - 1] : tracks.find((x) => x.id === ref) ?? (ref && /^\d+$/.test(ref) ? tracks[Number(ref) - 1] : undefined);
    if (!t) throw new ToolError(`No song "${ref}". Use an id or a position from mixer_get_state.`);
    return t;
  };
  const songRef = { type: ['string', 'number'], description: 'A song id, or its position in the mix (1 = first).' };
  const settled = () =>
    waitFor(() => (mixer.state.project?.tracks.every((t) => !['loading', 'analysing'].includes(mixer.state.status[t.id]?.kind ?? 'loading')) ? true : null), {
      timeout: 600_000,
      what: 'the songs to be analysed',
    });

  return [
    defineTool<{ file?: string; url?: string; position?: number }>({
      name: 'mixer_add_song',
      title: 'Add a song',
      description:
        'Adds a song to the mix from My files or a URL (at the end, or at "position", 1 = first). Its tempo, beats, key and loudness are analysed (a few seconds) before this returns. Add songs one call at a time.',
      inputSchema: { type: 'object', properties: { ...fileInputProperties(['audio']), position: { type: 'number', minimum: 1 } } },
      execute: async (a, { signal }) => {
        const { resolveFileInput } = await site();
        const file = await resolveFileInput(a, ['audio', 'video'], signal);
        await mixer.add([{ file }], a.position ? a.position - 1 : undefined);
        await settled().catch(() => {});
        return jsonResult(describe(mixer), `Added "${file.name}".`);
      },
    }),
    defineTool({
      name: 'mixer_get_state',
      title: 'Mix status',
      description: 'The mix: its songs in order (tempo, key, loudness, where each plays), the transitions between them, the mix settings, length and playback.',
      inputSchema: { type: 'object', properties: {} },
      annotations: { readOnlyHint: true },
      execute: () => jsonResult(describe(mixer)),
    }),
    defineTool<{ sort?: SortMode; song?: string | number; to_position?: number; remove?: string | number }>({
      name: 'mixer_order',
      title: 'Order the songs',
      description:
        'Puts the songs in order. "sort": smooth (the gentlest tempo and key changes; the usual choice), bpm-up, bpm-down, key, title or shuffle. Or move one "song" to "to_position" (1 = first). Or "remove" a song from the mix.',
      inputSchema: {
        type: 'object',
        properties: { sort: { type: 'string', enum: SORTS }, song: songRef, to_position: { type: 'number', minimum: 1 }, remove: songRef },
      },
      execute: async (a) => {
        need();
        if (a.remove !== undefined) mixer.remove([song(a.remove).id]);
        else if (a.sort) {
          await settled().catch(() => {});
          mixer.sort(a.sort);
        } else if (a.song !== undefined && a.to_position) mixer.move(song(a.song).id, a.to_position - 1);
        else throw new ToolError('Give "sort", "song" with "to_position", or "remove".');
        return jsonResult(describe(mixer), 'Done.');
      },
    }),
    defineTool<{ song?: string | number; all?: boolean; kind?: TransitionKind | 'auto'; bars?: number; seconds?: number; gap_seconds?: number }>({
      name: 'mixer_set_transition',
      title: 'Set a transition',
      description:
        'Sets the transition from "song" into the next one, or every transition with "all": true. kind: auto (the mixer chooses), blend (crossfade), bass (bass swap, the DJ classic), filter (filter sweep), echo (echo out), cut (on the beat) or gap (fade out, pause, next song). "bars" sets the length of beat-matched blends (1–32), "seconds" the length when not beat-matched (and the fade-out before a gap), "gap_seconds" the pause.',
      inputSchema: {
        type: 'object',
        properties: {
          song: songRef,
          all: { type: 'boolean' },
          kind: { type: 'string', enum: ['auto', ...KINDS] },
          bars: { type: 'number', enum: [1, 2, 4, 8, 16, 32] },
          seconds: { type: 'number', minimum: 0.5, maximum: 30 },
          gap_seconds: { type: 'number', minimum: 0, maximum: 10 },
        },
      },
      execute: (a) => {
        need();
        const patch: Partial<Transition> = {};
        if (a.kind && a.kind !== 'auto') patch.kind = a.kind;
        if (a.bars !== undefined) patch.bars = a.bars;
        if (a.seconds !== undefined) patch.seconds = a.seconds;
        if (a.gap_seconds !== undefined) patch.gap = a.gap_seconds;
        if (a.all) mixer.setAllTransitions(a.kind === 'auto' ? 'auto' : patch);
        else {
          const t = song(a.song);
          if (t.id === mixer.state.project!.tracks.at(-1)!.id) throw new ToolError('That is the last song: there is no transition after it.');
          if (a.kind === 'auto') mixer.setTransition(t.id, { auto: true });
          else mixer.setTransition(t.id, patch);
        }
        return jsonResult(describe(mixer), 'Transition set.');
      },
    }),
    defineTool<{ song: string | number; title?: string; artist?: string; bpm?: number; start_seconds?: number; end_seconds?: number; automatic_cues?: boolean; gain_db?: number; bass_db?: number; mid_db?: number; treble_db?: number }>({
      name: 'mixer_set_song',
      title: 'Edit a song',
      description:
        'Changes one song: its title and artist (for the tracklist), its tempo when the detected BPM is wrong (0 = as detected), where it starts and ends in its file (seconds; "automatic_cues": true lets the mixer choose again), its volume (gain_db, -12…12) and EQ (bass/mid/treble in dB, -40 = off … 6).',
      inputSchema: {
        type: 'object',
        required: ['song'],
        properties: {
          song: songRef,
          title: { type: 'string', maxLength: 200 },
          artist: { type: 'string', maxLength: 200 },
          bpm: { type: 'number', minimum: 0, maximum: 250 },
          start_seconds: { type: 'number', minimum: 0 },
          end_seconds: { type: 'number', minimum: 0 },
          automatic_cues: { type: 'boolean' },
          gain_db: { type: 'number', minimum: -12, maximum: 12 },
          bass_db: { type: 'number', minimum: -40, maximum: 6 },
          mid_db: { type: 'number', minimum: -40, maximum: 6 },
          treble_db: { type: 'number', minimum: -40, maximum: 6 },
        },
      },
      execute: (a) => {
        const t = song(a.song);
        const patch: Partial<MixTrack> = {};
        if (a.title !== undefined) patch.title = a.title.trim() || t.name;
        if (a.artist !== undefined) patch.artist = a.artist.trim();
        if (a.bpm !== undefined) {
          if (a.bpm && a.bpm < 40) throw new ToolError('A tempo must be at least 40 BPM (or 0 for the detected one).');
          patch.bpm = a.bpm || null;
          if (!a.bpm) patch.anchor = null;
        }
        const dur = mixer.analysisOf(t)?.duration ?? Infinity;
        if (a.automatic_cues) Object.assign(patch, { in: null, out: null });
        if (a.start_seconds !== undefined) patch.in = Math.min(a.start_seconds, dur);
        if (a.end_seconds !== undefined) patch.out = Math.min(a.end_seconds, dur);
        const cueIn = patch.in !== undefined ? patch.in : t.in;
        const cueOut = patch.out !== undefined ? patch.out : t.out;
        if (cueIn !== null && cueOut !== null && cueOut - cueIn < 2) throw new ToolError('The song must play for at least 2 seconds.');
        if (a.gain_db !== undefined) patch.gain = a.gain_db;
        if (a.bass_db !== undefined || a.mid_db !== undefined || a.treble_db !== undefined) {
          const band = (v: number | undefined, old: number) => (v === undefined ? old : v <= -25 ? EQ_KILL : v);
          patch.eq = { low: band(a.bass_db, t.eq.low), mid: band(a.mid_db, t.eq.mid), high: band(a.treble_db, t.eq.high) };
        }
        mixer.updateTrack(t.id, patch, 'Edit song');
        return jsonResult(describe(mixer), 'Song changed.');
      },
    }),
    defineTool<{ name?: string; tempo?: TempoMode; bpm?: number; key_lock?: boolean; even_loudness?: boolean; loudness_lufs?: number; limiter?: boolean; fade_in_seconds?: number; fade_out_seconds?: number }>({
      name: 'mixer_set_mix',
      title: 'Mix settings',
      description:
        'Mix-wide settings. tempo: match (songs keep their tempo, beats are matched in each transition), fixed (everything at one "bpm"; 0 = the songs\' median) or original (no speed changes, plain crossfades). key_lock keeps the pitch when the speed changes. even_loudness brings every song to "loudness_lufs" (-14 streaming, -9 club). limiter keeps peaks under -1 dB. Also the mix name and fades at the start and end.',
      inputSchema: {
        type: 'object',
        properties: {
          name: { type: 'string', maxLength: 120 },
          tempo: { type: 'string', enum: TEMPOS },
          bpm: { type: 'number', minimum: 0, maximum: 180 },
          key_lock: { type: 'boolean' },
          even_loudness: { type: 'boolean' },
          loudness_lufs: { type: 'number', minimum: -24, maximum: -6 },
          limiter: { type: 'boolean' },
          fade_in_seconds: { type: 'number', minimum: 0, maximum: 20 },
          fade_out_seconds: { type: 'number', minimum: 0, maximum: 30 },
        },
      },
      execute: (a) => {
        need();
        if (a.name !== undefined) mixer.rename(a.name);
        const s = mixer.state.project!.settings;
        const patch: Partial<typeof s> = {};
        if (a.tempo) patch.tempo = a.tempo;
        if (a.bpm !== undefined) {
          if (a.bpm && a.bpm < 70) throw new ToolError('The mix tempo must be 70–180 BPM (or 0 for the songs\' median).');
          patch.bpm = a.bpm || null;
        }
        if (a.key_lock !== undefined) patch.keyLock = a.key_lock;
        if (a.even_loudness !== undefined) patch.level = a.even_loudness;
        if (a.loudness_lufs !== undefined) patch.target = a.loudness_lufs;
        if (a.limiter !== undefined) patch.limiter = a.limiter;
        if (a.fade_in_seconds !== undefined) patch.fadeIn = a.fade_in_seconds;
        if (a.fade_out_seconds !== undefined) patch.fadeOut = a.fade_out_seconds;
        if (Object.keys(patch).length) mixer.setSettings(patch);
        return jsonResult(describe(mixer), 'Settings changed.');
      },
    }),
    defineTool<{ action: 'play' | 'pause' | 'seek' | 'transition' | 'song'; seconds?: number; song?: string | number }>({
      name: 'mixer_playback',
      title: 'Play the mix',
      description: 'Plays or pauses the mix for the user to hear: "play" (from "seconds" if given), "pause", "seek" to "seconds", "transition" (plays the transition after "song", from a few seconds before it) or "song" (plays from where "song" comes in).',
      inputSchema: {
        type: 'object',
        required: ['action'],
        properties: { action: { type: 'string', enum: ['play', 'pause', 'seek', 'transition', 'song'] }, seconds: { type: 'number', minimum: 0 }, song: songRef },
      },
      execute: (a) => {
        need();
        if (!mixer.state.plan?.placements.length) throw new ToolError('No song is ready to play yet.');
        if (a.action === 'pause') mixer.pause();
        else if (a.action === 'play') mixer.play(a.seconds);
        else if (a.action === 'seek') mixer.seek(a.seconds ?? 0);
        else if (a.action === 'transition') mixer.previewTransition(song(a.song).id);
        else mixer.playSong(song(a.song).id);
        return jsonResult({ action: a.action, position_seconds: r(mixer.position), duration_seconds: r(mixer.state.plan.duration) }, 'OK.');
      },
    }),
    defineTool<{ details?: boolean }>({
      name: 'mixer_get_tracklist',
      title: 'Tracklist',
      description: 'The tracklist of the mix with start times (for a description; YouTube turns the times into chapters). "details" adds each song\'s BPM and key.',
      inputSchema: { type: 'object', properties: { details: { type: 'boolean' } } },
      annotations: { readOnlyHint: true },
      execute: (a) => {
        need();
        return textResult(mixer.tracklistText(!!a.details));
      },
    }),
    defineTool<{ format?: ExportFormat; bitrate_kbps?: number; name?: string; artist?: string; download?: boolean }>({
      name: 'mixer_export',
      title: 'Export the mix',
      description:
        'Renders the whole mix into one file (MP3 by default; also WAV, M4A, OGG or FLAC) and saves it to My files (and downloads it when asked). Mixes of any length work; an hour takes about a minute or two. Returns the tracklist too.',
      inputSchema: {
        type: 'object',
        properties: {
          format: { type: 'string', enum: Object.keys(EXPORT_FORMATS) },
          bitrate_kbps: { type: 'number', minimum: 64, maximum: 320 },
          name: { type: 'string', description: 'File name without the extension (default: the mix name).' },
          artist: { type: 'string' },
          download: { type: 'boolean' },
        },
      },
      execute: async (a, { signal }) => {
        need();
        await settled().catch(() => {});
        const format: ExportFormat = a.format && isExportFormat(a.format) ? a.format : 'mp3';
        const info = EXPORT_FORMATS[format];
        const bitrate = (a.bitrate_kbps ?? (info.defaultBitrate ?? 192_000) / 1000) * 1000;
        const out = await mixer.export({ format, bitrate, wavDepth: 16, sampleRate: 0, name: a.name?.trim() || mixer.state.project!.name, artist: a.artist }, { signal });
        const { saveOutput } = await site();
        return jsonResult({ ...(await saveOutput(out.file, { from: 'music-mixer', download: a.download })), tracklist: out.tracklist }, 'Exported.');
      },
    }),
  ];
}
