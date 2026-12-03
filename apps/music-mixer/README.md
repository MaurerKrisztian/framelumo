# Music Mixer

A DJ-style music mixer that runs entirely in the browser. Drop in songs (or a whole folder) and
they become one seamless mix:

- each song's tempo, beat grid, key and loudness are detected;
- the songs are put in a smooth order, if you like;
- every pair is beat-matched with a DJ transition (blend, bass swap, filter sweep, echo out, cut or
  a gap);
- loudness is evened out and a limiter keeps the peaks clean.

You can listen anywhere on the timeline, change any transition, cue point, tempo or EQ, and export
mixes of any length (hours) as MP3, M4A, WAV, FLAC or OGG, with a tracklist and a CUE sheet.

```bash
pnpm dev:music-mixer   # http://localhost:5191
```

## How it works

### Songs stream from disk

Songs are never decoded whole (`src/engine/source.ts`).

- Each one is a `FileSource` that decodes 64k-frame chunks with Mediabunny, on demand.
- Decoding continues in order while playback runs ahead.
- Chunks are kept in an LRU cache shared by all songs (192 MB), so a two-hour mix plays and exports
  in bounded memory.
- Gaps and overlaps in a file's timestamps are put on an exact frame grid, so reads are sample-exact
  at any seek.

### Analysis

Analysis runs once per file (`analysis.ts`) in a small pool of workers, and the results are cached
in IndexedDB.

- Tempo: spectral-flux onsets, then an autocorrelation comb, then a phase-coherence search.
- Downbeats: where the sound changes most from bar to bar.
- Key: chroma against Krumhansl–Kessler profiles.
- Loudness: BS.1770 LUFS.
- Also where the intro and outro end, and a three-band waveform.

### The plan

The plan (`plan.ts`) is computed again on every edit, well under a millisecond per song.

It places each song on the mix timeline with a piecewise-linear playback-rate curve:

- the incoming song is sped up or slowed down so its downbeats land on the outgoing song's;
- it then glides back to its own tempo (or to one mix tempo in "One tempo" mode).

It also sets the volume, EQ, filter and echo curves for each transition. Automatic transitions are
chosen from the tempo gap, key compatibility (Camelot) and the shape of the intro and outro.

### Rendering

The renderer (`render.ts`, `dsp.ts`) reads each sounding song at its planned position and rate:

- a windowed-sinc resampler, or WSOLA time-stretching to keep the key;
- a Linkwitz–Riley three-band DJ EQ, so bass swaps are clean;
- the DJ filter, tempo echoes, the master sum and a look-ahead limiter.

The same code plays and exports, so the export is exactly what you heard.

### Playback

The engine worker (`engine.worker.ts`) renders about 0.3 s ahead into an AudioWorklet
(`player.ts`), through a MessageChannel, with flow control.

- Seeks fade over one quantum.
- The playhead follows `getOutputTimestamp`, so it matches what you hear.

### Export

Export (`export.ts`) pipelines the work:

- the worker renders 32k-frame blocks, a few ahead;
- the page encodes them with WebCodecs (or the WebAssembly MP3/AAC encoders) straight into a file:
  a scratch file in OPFS that is then downloaded, or, with "Choose where to save", the file you pick
  (File System Access), so no copy is kept in the browser at all. Private windows have little OPFS
  room; when it runs out, the dialog offers the second way.

Nothing grows with the length of the mix:

- WAV switches to RF64 above 4 GB;
- M4A reserves its index at the start.

An hour of music usually exports in a minute or two.

### Remembering files

The mixer remembers where songs are without copying them (`files.ts`, `db.ts`).

- Where the browser has the File System Access API, it stores the file and folder handles from the
  picker or the drop, never the files. On the next visit:
  - one click (or none, with "Allow on every visit") gives the mixer access again;
  - files that moved are found again by name and size in a folder you point at.
- Mixes, and every edit, save themselves. Undo and redo keep up to 300 steps.

### AI agents

AI agents can use the mixer through WebMCP (`src/webmcp.ts`). The tools add songs, order them, set
transitions, songs and mix settings, play the mix, read the tracklist and export.

## Tests

```bash
pnpm --filter @framelumo/music-mixer test                     # DSP, analysis, keys, plan, sort, timeline, renderer, streaming decode, tracklist
pnpm --filter @framelumo/e2e e2e tests/music-mixer.spec.ts    # the mixer in Chrome (after pnpm build)
```
