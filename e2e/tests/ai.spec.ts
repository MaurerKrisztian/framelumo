/**
 * The tools that run AI models on the device. The models are downloaded from Hugging Face the
 * first time (about 200 MB for these tests, kept in a browser profile in e2e/.cache/ afterwards),
 * so these tests only run when asked:
 *
 *   E2E_AI=1 pnpm --filter @framelumo/e2e e2e tests/ai.spec.ts
 *
 * Headless browsers have no WebGPU, so the models run on the CPU (WebAssembly) and take a while.
 */
import { chooseFiles, download, dropZone, expect, openTool, test } from '../support/test';
import { imageType, inspectImage, probeMedia } from '../support/media';
import type { Page } from '@playwright/test';

test.skip(!process.env.E2E_AI, 'Downloads AI models; run with E2E_AI=1');
test.use({ allowNetwork: true });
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
  return download(page, () => button.click());
}

test('background remover cuts the subject out of a photo', async ({ page }) => {
  await openTool(page, 'background-remover/');
  await chooseFiles(dropZone(page), [{ name: 'ball.png', mimeType: 'image/png', buffer: await ballPhoto(page) }]);

  const button = page.getByRole('button', { name: 'Download', exact: true });
  await expect(button).toBeEnabled({ timeout: 8 * 60_000 });
  const file = await download(page, () => button.click());
  await test.info().attach('result.png', { body: file.data, contentType: 'image/png' });

  expect(imageType(file.data)).toBe('png');
  const img = await inspectImage(page, file.data);
  expect([img.width, img.height]).toEqual([640, 480]);
  // The ball covers about 23 % of the picture: the wall around it is gone, the ball is kept.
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
  await page.getByLabel('Spoken language').selectOption('en');
  await page.getByRole('radiogroup', { name: 'Speech model' }).getByRole('radio', { name: /^Fast/ }).click();
  await page.getByRole('button', { name: 'Generate subtitles' }).click();

  const captions = page.getByRole('textbox', { name: /^Caption \d+ text$/ });
  await expect(captions.first()).toBeVisible({ timeout: 8 * 60_000 });
  const words = (await captions.evaluateAll((els) => els.map((e) => (e as HTMLTextAreaElement).value).join(' '))).toLowerCase();
  expect(words).toContain('morning');
  expect(words).toContain('meeting');

  const srt = await download(page, () => page.getByRole('button', { name: 'SRT', exact: true }).click());
  expect(srt.data.toString('utf8')).toMatch(/^1\r?\n\d\d:\d\d:\d\d,\d{3} --> \d\d:\d\d:\d\d,\d{3}/);
});
