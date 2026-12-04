/**
 * The tools that run AI models on the device. The models are downloaded from Hugging Face the
 * first time (about 500 MB for these tests, kept in a browser profile in e2e/.cache/ afterwards),
 * so these tests only run when asked:
 *
 *   E2E_AI=1 pnpm --filter @framelumo/e2e e2e tests/ai.spec.ts
 *
 * Headless browsers have no WebGPU, so the models run on the CPU (WebAssembly) and take a while.
 * With E2E_GPU=1 as well, they run on the graphics card instead, in a visible Chrome window
 * started with the flags Chrome on Linux needs for WebGPU (headless Chrome only offers a software
 * GPU), and the tests check that every model really ran there. The GPU models are bigger
 * downloads (about 800 MB the first time).
 */
import { chooseFiles, download, dropZone, expect, openTool, test } from '../support/test';
import { beatLoop, fixture, imageType, inspectImage, probeMedia, zipEntries } from '../support/media';
import { readPdf } from '../support/pdf';
import type { Page } from '@playwright/test';

const gpu = !!process.env.E2E_GPU;

test.skip(!process.env.E2E_AI, 'Downloads AI models; run with E2E_AI=1');
test.use({
  allowNetwork: true,
  ...(gpu ? { headless: false, launchOptions: { args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan'] } } : {}),
});
// One at a time: they share the browser profile, and each model keeps every CPU core busy.
test.describe.configure({ mode: 'default', timeout: 10 * 60_000 });

/** A shaded orange ball on a plain grey wall: an obvious subject with an obvious background. */
async function ballPhoto(page: Page): Promise<Buffer> {
  const b64 = await page.evaluate(async () => {
    const canvas = new OffscreenCanvas(640, 480);
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#d8d8d4';
    ctx.fillRect(0, 0, 640, 480);
    const g = ctx.createRadialGradient(290, 200, 20, 320, 240, 150);
    g.addColorStop(0, '#ffb15c');
    g.addColorStop(1, '#c2410c');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(320, 240, 150, 0, Math.PI * 2);
    ctx.fill();
    const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer());
    return btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(''));
  });
  return Buffer.from(b64, 'base64');
}

/** Speaks `text` with the default voice in Text to Speech and returns the audio file. */
async function speak(page: Page, text: string) {
  await openTool(page, 'text-to-speech/');
  await page.getByRole('textbox', { name: 'Text to read' }).fill(text);
  await page.getByRole('button', { name: 'Generate speech' }).click();
  const button = page.locator('.tts-result').first().getByRole('button', { name: 'Download' });
  await expect(button).toBeVisible({ timeout: 8 * 60_000 });
  // The voice ran where it should (the hint under "Use the graphics card").
  await expect(page.getByText(gpu ? /^Running on the graphics card \(WebGPU\)\./ : /^Running on the processor \(WebAssembly\)\./)).toBeVisible();
  return download(page, () => button.click());
}

test('background remover cuts the subject out of a photo', async ({ page }) => {
  await openTool(page, 'background-remover/');
  await chooseFiles(dropZone(page), [{ name: 'ball.png', mimeType: 'image/png', buffer: await ballPhoto(page) }]);

  const button = page.getByRole('button', { name: 'Download', exact: true });
  await expect(button).toBeEnabled({ timeout: 8 * 60_000 });
  await expect(page.getByText(gpu ? 'Running on the GPU (WebGPU)' : 'Running on the CPU (WebAssembly)')).toBeVisible();
  const file = await download(page, () => button.click());
  await test.info().attach('result.png', { body: file.data, contentType: 'image/png' });

  expect(imageType(file.data)).toBe('png');
  const img = await inspectImage(page, file.data);
  expect([img.width, img.height]).toEqual([640, 480]);
  // The ball covers about 23 % of the picture: the wall around it is gone, the ball is kept.
  expect(img.transparent).toBeGreaterThan(0.5);
  expect(img.transparent).toBeLessThan(0.9);
});

test('image editor finds the subject with AI and removes the background', async ({ page }) => {
  await openTool(page, 'image-editor/');
  await chooseFiles(dropZone(page), [{ name: 'ball.png', mimeType: 'image/png', buffer: await ballPhoto(page) }]);
  await page.getByRole('navigation', { name: 'Tools' }).getByRole('button', { name: 'Masks' }).click();
  await page.getByRole('button', { name: /^Remove background/ }).click();
  await expect(page.getByRole('button', { name: /^Put the background back/ })).toBeVisible({ timeout: 8 * 60_000 });

  await page.getByRole('button', { name: 'Export', exact: true }).click();
  const exporter = page.getByRole('dialog', { name: 'Export' });
  await exporter.getByRole('radiogroup', { name: 'Format' }).getByRole('radio', { name: 'PNG' }).click();
  const file = await download(page, () => exporter.getByRole('button', { name: 'Download' }).click());
  await test.info().attach('cutout.png', { body: file.data, contentType: 'image/png' });
  const img = await inspectImage(page, file.data);
  expect([img.width, img.height]).toEqual([640, 480]);
  expect(img.transparent).toBeGreaterThan(0.5);
  expect(img.transparent).toBeLessThan(0.9);
});

test('text to speech reads text aloud with an on-device voice', async ({ page }) => {
  const file = await speak(page, 'Hello from the Framelumo test suite. This sentence was spoken by an AI voice.');
  expect(file.name).toMatch(/\.mp3$/);
  const audio = await probeMedia(file.data);
  expect(audio.audio).not.toBeNull();
  expect(audio.duration).toBeGreaterThan(2);
  expect(audio.duration).toBeLessThan(15);
});

test('subtitle generator turns speech into subtitles with Whisper', async ({ page }) => {
  const speech = await speak(page, 'Good morning everyone. Welcome to the weekly meeting.');

  await openTool(page, 'subtitle-generator/');
  await chooseFiles(dropZone(page), [{ name: 'meeting.mp3', mimeType: 'audio/mpeg', buffer: speech.data }]);
  await expect(page.getByText(gpu ? 'Uses your GPU' : 'Runs on your CPU', { exact: true })).toBeVisible();
  await page.getByLabel('Spoken language').selectOption('en');
  await page.getByRole('radiogroup', { name: 'Speech model' }).getByRole('radio', { name: /^Fast/ }).click();

  // Where the speech model runs shows only while it works: note every "Transcribing on your …".
  await page.evaluate(() => {
    const seen = new Set<string>();
    (window as unknown as { devicesSeen: Set<string> }).devicesSeen = seen;
    new MutationObserver(() => {
      const m = /Transcribing on your (GPU|CPU)/.exec(document.querySelector('.sg-progress')?.textContent ?? '');
      if (m) seen.add(m[1]);
    }).observe(document.body, { subtree: true, childList: true, characterData: true });
  });
  await page.getByRole('button', { name: 'Generate subtitles' }).click();

  const captions = page.getByRole('textbox', { name: /^Caption \d+ text$/ });
  await expect(captions.first()).toBeVisible({ timeout: 8 * 60_000 });
  // On one device all the way (a GPU that failed midway would have switched to the CPU).
  expect(await page.evaluate(() => [...(window as unknown as { devicesSeen: Set<string> }).devicesSeen])).toEqual([gpu ? 'GPU' : 'CPU']);
  const words = (await captions.evaluateAll((els) => els.map((e) => (e as HTMLTextAreaElement).value).join(' '))).toLowerCase();
  expect(words).toContain('morning');
  expect(words).toContain('meeting');

  const srt = await download(page, () => page.getByRole('button', { name: 'SRT', exact: true }).click());
  expect(srt.data.toString('utf8')).toMatch(/^1\r?\n\d\d:\d\d:\d\d,\d{3} --> \d\d:\d\d:\d\d,\d{3}/);
});

/** The hint under "Use the graphics card" once a model has started (upscaler, eraser, vocals). */
const deviceHint = (page: Page) => page.getByText(gpu ? /^Running on the graphics card \(WebGPU\)\./ : /^Running on the processor \(WebAssembly\)\./);

test('image upscaler makes a photo 2× bigger with Real-ESRGAN', async ({ page }) => {
  await openTool(page, 'image-upscaler/');
  await chooseFiles(dropZone(page), [{ name: 'ball.png', mimeType: 'image/png', buffer: await ballPhoto(page) }]);
  await page.getByRole('radiogroup', { name: 'Scale' }).getByRole('radio', { name: '2× bigger' }).click();

  await expect(page.locator('.up-preview-name')).toContainText('640×480 → 1280×960', { timeout: 8 * 60_000 });
  await expect(deviceHint(page)).toBeVisible();
  const file = await download(page, () => page.getByRole('button', { name: 'Download', exact: true }).click());
  await test.info().attach('upscaled.png', { body: file.data, contentType: 'image/png' });

  expect(file.name).toBe('ball-2x.png');
  expect(imageType(file.data)).toBe('png');
  const img = await inspectImage(page, file.data);
  expect([img.width, img.height]).toEqual([1280, 960]);
  // Still the orange ball on the grey wall (about 23 % of the picture, strongly coloured).
  expect(img.saturation).toBeGreaterThan(0.1);
  expect(img.transparent).toBe(0);
});

/** A white page with a heading and three lines of text, as a PNG. */
async function notePicture(page: Page): Promise<Buffer> {
  const b64 = await page.evaluate(async () => {
    const canvas = new OffscreenCanvas(1000, 420);
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, 1000, 420);
    ctx.fillStyle = '#16181f';
    ctx.font = 'bold 46px Arial, sans-serif';
    ctx.fillText('Weekly Report', 60, 100);
    ctx.font = '32px Arial, sans-serif';
    ctx.fillText('Sales grew by 14 percent in March.', 60, 190);
    ctx.fillText('The meeting is on Friday at 10:30.', 60, 255);
    ctx.fillText('Write to hello@example.com', 60, 320);
    const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer());
    return btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(''));
  });
  return Buffer.from(b64, 'base64');
}

test('image to text reads a picture and makes it a searchable PDF', async ({ page }) => {
  await openTool(page, 'image-to-text/');
  await chooseFiles(dropZone(page), [{ name: 'note.png', mimeType: 'image/png', buffer: await notePicture(page) }]);

  const text = page.getByRole('textbox', { name: 'Text found in the picture' });
  await expect(text).toHaveValue(/Weekly Report/, { timeout: 8 * 60_000 });
  const value = await text.inputValue();
  for (const line of ['Sales grew by 14 percent in March.', 'The meeting is on Friday at 10:30.', 'Write to hello@example.com']) expect(value).toContain(line);
  await expect(deviceHint(page)).toBeVisible();

  // Clicking a line on the picture selects its text.
  await page.locator('polygon.ocr-line').nth(2).click();
  expect(await text.evaluate((t: HTMLTextAreaElement) => t.value.slice(t.selectionStart, t.selectionEnd))).toBe('The meeting is on Friday at 10:30.');

  const txt = await download(page, () => page.getByRole('button', { name: '.txt', exact: true }).click());
  expect(txt.name).toBe('note.txt');
  expect(txt.data.toString('utf8')).toBe(value);

  const pdf = await download(page, () => page.getByRole('button', { name: 'Searchable PDF', exact: true }).click());
  expect(pdf.name).toBe('note.pdf');
  const report = await readPdf(pdf.data);
  expect(report.pages).toHaveLength(1);
  expect(report.pages[0].images).toBe(1);
  expect(report.pages[0].text).toContain('Sales grew by 14 percent in March.');
  expect(report.pages[0].text).toContain('hello@example.com');
});

test('object remover paints over the ball and LaMa fills the wall back in', async ({ page }) => {
  await openTool(page, 'object-remover/');
  const photo = await ballPhoto(page);
  const before = await inspectImage(page, photo);
  await chooseFiles(dropZone(page), [{ name: 'ball.png', mimeType: 'image/png', buffer: photo }]);

  // The biggest brush, in strokes across the ball (radius 150 of 640, in the middle).
  await page.getByRole('slider', { name: 'Brush size' }).fill('160');
  const mask = page.locator('canvas.or-mask');
  const box = (await mask.boundingBox())!;
  const scale = box.width / 640;
  const [cx, cy, r] = [box.x + 320 * scale, box.y + 240 * scale, 165 * scale];
  for (let y = cy - r; y <= cy + r; y += 40 * scale) {
    await page.mouse.move(cx - r, y);
    await page.mouse.down();
    await page.mouse.move(cx + r, y, { steps: 8 });
    await page.mouse.up();
  }
  await page.getByRole('button', { name: 'Remove', exact: true }).click();

  await expect(page.locator('.or-caption')).toContainText('1 edit', { timeout: 8 * 60_000 });
  await expect(deviceHint(page)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Undo' })).toBeEnabled();
  const file = await download(page, () => page.getByRole('button', { name: 'Download PNG' }).click());
  await test.info().attach('erased.png', { body: file.data, contentType: 'image/png' });

  expect(file.name).toBe('ball-edited.png');
  const after = await inspectImage(page, file.data);
  expect([after.width, after.height]).toEqual([640, 480]);
  // The orange is gone: what's left is (nearly) the grey wall everywhere.
  expect(before.saturation).toBeGreaterThan(0.1);
  expect(after.saturation).toBeLessThan(before.saturation / 3);
});

test('vocal remover splits a video into vocals and instrumental, keeping the picture', async ({ page }) => {
  await openTool(page, 'vocal-remover/');
  await chooseFiles(dropZone(page), fixture('clip.mp4'));
  await expect(page.getByRole('radiogroup', { name: 'Output format' }).getByRole('radio', { name: 'Video' })).toHaveAttribute('aria-checked', 'true');
  await page.getByRole('button', { name: 'Separate vocals' }).click();

  await expect(page.getByText(/^Done in .* on the (graphics card|processor)$/)).toBeVisible({ timeout: 8 * 60_000 });
  await expect(page.getByText(gpu ? /on the graphics card$/ : /on the processor$/)).toBeVisible();
  await expect(deviceHint(page)).toBeVisible();

  for (const [label, name] of [['Vocals', 'clip-vocals.mp4'], ['Instrumental', 'clip-instrumental.mp4']]) {
    const card = page.locator('.vr-result', { has: page.locator('.vr-result-title', { hasText: new RegExp(`^${label}$`) }) });
    const file = await download(page, () => card.getByRole('button', { name: 'Download', exact: true }).click());
    expect(file.name).toBe(name);
    const media = await probeMedia(file.data);
    expect(media.video, `${name} keeps the picture`).not.toBeNull();
    expect([media.video!.width, media.video!.height]).toEqual([640, 360]);
    expect(media.audio).not.toBeNull();
    expect(media.duration).toBeGreaterThan(2.8);
    expect(media.duration).toBeLessThan(3.3);
  }
});

test('vocal remover splits a song into four WAV stems and zips them', async ({ page }) => {
  await openTool(page, 'vocal-remover/');
  await chooseFiles(dropZone(page), [{ name: 'beat.wav', mimeType: 'audio/wav', buffer: beatLoop({ seconds: 10 }) }]);
  await page.getByRole('radiogroup', { name: 'Separate into' }).getByRole('radio', { name: /^Four stems/ }).click();
  await page.getByRole('radiogroup', { name: 'Output format' }).getByRole('radio', { name: 'WAV' }).click();
  await page.getByRole('button', { name: 'Split into stems' }).click();

  await expect(page.locator('.vr-result')).toHaveCount(4, { timeout: 8 * 60_000 });
  const zip = await download(page, () => page.getByRole('button', { name: 'Download all as ZIP' }).click());
  expect(zip.name).toBe('beat-stems.zip');
  const entries = zipEntries(zip.data);
  expect(entries.map((e) => e.name).sort()).toEqual(['beat-bass.wav', 'beat-drums.wav', 'beat-other.wav', 'beat-vocals.wav']);

  const drums = await download(page, () => page.locator('.vr-result', { hasText: 'Drums' }).getByRole('button', { name: 'Download', exact: true }).click());
  const wav = await probeMedia(drums.data);
  expect(wav.container).toBe('WAVE');
  expect(wav.audio?.channels).toBe(2);
  expect(wav.duration).toBeGreaterThan(9.8);
  expect(wav.duration).toBeLessThan(10.3);
});
