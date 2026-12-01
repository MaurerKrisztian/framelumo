/**
 * Subtitle Generator without the speech model: subtitles imported from a file go through the
 * same editor and exports as generated ones. (Transcribing with Whisper is in ai.spec.ts.)
 */
import { chooseFiles, dialog, download, dropZone, expect, openTool, test } from '../support/test';
import { fixture, inspectFrame, probeMedia } from '../support/media';

test.beforeEach(async ({ page }) => {
  await openTool(page, 'subtitle-generator/');
  // A black clip: anything bright in a frame of the result was drawn by the tool.
  await chooseFiles(dropZone(page), fixture('black.mp4'));
  await chooseFiles(page.getByRole('button', { name: 'Import .srt / .vtt instead' }), fixture('captions.srt'));
  await expect(page.getByRole('textbox', { name: 'Caption 1 text' })).toHaveValue('Hello from the test suite');
  await expect(page.getByRole('textbox', { name: 'Caption 2 text' })).toHaveValue('Second caption line');
});

test('edits a caption and downloads SRT and VTT files', async ({ page }) => {
  await page.getByRole('textbox', { name: 'Caption 1 text' }).fill('An edited caption');

  const srt = await download(page, () => page.getByRole('button', { name: 'SRT', exact: true }).click());
  expect(srt.name).toBe('black.srt');
  expect(srt.data.toString('utf8')).toContain('00:00:00,200 --> 00:00:01,400\nAn edited caption');

  const vtt = await download(page, () => page.getByRole('button', { name: 'VTT', exact: true }).click());
  expect(vtt.name).toBe('black.vtt');
  const text = vtt.data.toString('utf8');
  expect(text.startsWith('WEBVTT')).toBe(true);
  expect(text).toContain('00:00:00.200 --> 00:00:01.400\nAn edited caption');
  expect(text).toContain('00:00:01.600 --> 00:00:02.800\nSecond caption line');

  // Undo brings the original words back.
  await page.getByRole('button', { name: 'Undo (Ctrl+Z)' }).click();
  await expect(page.getByRole('textbox', { name: 'Caption 1 text' })).toHaveValue('Hello from the test suite');
});

test('burns the captions into the video', async ({ page }) => {
  await page.getByRole('button', { name: 'Burn into video (MP4)' }).click();
  const burn = dialog(page, 'Burn subtitles into the video');
  await burn.getByRole('button', { name: 'Create video' }).click();
  const button = burn.getByRole('button', { name: 'Download' });
  await expect(button).toBeVisible({ timeout: 90_000 });
  const file = await download(page, () => button.click());

  const out = await probeMedia(file.data);
  expect(out.container).toBe('MP4');
  expect(out.video).toMatchObject({ codec: 'avc', width: 640, height: 360 });
  expect(out.audio).not.toBeNull();
  expect(out.duration).toBeCloseTo(3, 1);

  // Captions are drawn while they are on (0.2–1.4 s, 1.6–2.8 s) and not in between.
  expect((await inspectFrame(page, file.data, 0.8)).bright).toBeGreaterThan(0.002);
  expect((await inspectFrame(page, file.data, 2.2)).bright).toBeGreaterThan(0.002);
  expect((await inspectFrame(page, file.data, 0.05)).bright).toBeLessThan(0.0002);
  expect((await inspectFrame(page, file.data, 1.5)).bright).toBeLessThan(0.0002);
});
