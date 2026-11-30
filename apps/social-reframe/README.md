# Social Reframe

Turns landscape videos into vertical (9:16), square (1:1), portrait (4:5) or landscape (16:9) clips,
entirely in the browser.

1. **Faces:** frames are decoded five times per second at a small size and run through MediaPipe's
   BlazeFace detector (`@mediapipe/tasks-vision`, WebAssembly + WebGL). The model file is fetched
   from Google's model storage once and kept in Cache Storage.
2. **Camera plan** (`src/path.ts`): the subject to follow is the biggest face (sticking with the
   current one unless another is clearly bigger), median-filtered, then turned into camera moves:
   *Steady* holds still until the subject leaves the middle of the frame, pans for small moves and
   cuts for big ones; *Follow* keeps the face centred with zero-phase smoothing; *Fixed* is manual.
3. **Captions** (optional): Whisper on the device (`@framelumo/whisper`), grouped into 3-word
   captions and drawn with the shared caption styles. The text can be corrected before export.
4. **Export:** Mediabunny decodes each frame at full resolution, the crop is drawn onto the output
   canvas (1080p or 720p) with the caption, and the result is encoded to MP4; the sound is copied.

The live preview draws the same crop from the playing `<video>` element.

```bash
pnpm dev:social-reframe   # http://localhost:5181
```
