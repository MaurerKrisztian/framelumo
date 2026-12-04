# Quick Video Tools

Small single-purpose tools, each on its own page (and URL) so people searching for exactly that task
find it. They share one Vite build (multi-page) and one offline service worker.

| Page | What it does | How |
| --- | --- | --- |
| `/video-tools/stabilize-video/` | Take the shake out | Camera motion measured in Web Workers (corners tracked with pyramidal Lucas–Kanade, a RANSAC similarity fit per frame); the path smoothed (or held still) within a zoom limit; frames moved, turned and zoomed back, re-encoded with the sound copied |
| `/video-tools/rotate-video/` | Rotate 90/180/270°, flip | Rotation metadata (lossless, instant) or re-encode |
| `/video-tools/mute-video/` | Remove the sound | Video stream copied, audio dropped |
| `/video-tools/change-video-speed/` | 0.25×–16× | Frames re-timed; sound time-stretched (WSOLA), resampled or removed |
| `/video-tools/merge-videos/` | Join clips | Decoded, letterboxed onto one canvas and re-encoded (H.264/AAC or VP9/Opus) |
| `/video-tools/extract-frames/` | Stills, contact sheet | Frames decoded at chosen times, ZIP download |
| `/video-tools/media-info/` | File details | Container, tracks, codecs, bitrate, colour, tags |

The pages are listed in `framelumo.pages` (package.json) and `src/pages.json`; the site build adds
them to the home page, the sitemap and canonical links.

The stabilizer's maths (`src/stabilize/motion.ts`, `src/stabilize/path.ts`) has unit tests:

```bash
pnpm --filter @framelumo/video-tools test
```

```bash
pnpm dev:video-tools   # http://localhost:5182 (the pages are at /rotate-video/ etc.)
```
