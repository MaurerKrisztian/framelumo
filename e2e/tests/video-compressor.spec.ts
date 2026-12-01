import { chooseFiles, download, dropZone, expect, openTool, test } from '../support/test';
import { fixture, probeMedia } from '../support/media';
import type { Page } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await openTool(page, 'video-compressor/');
  await chooseFiles(dropZone(page), fixture('clip.mp4'));
});

const job = (page: Page) => page.locator('.vc-job', { hasText: 'clip.mp4' });

test('compresses a video to fit Discord’s 20 MB limit', async ({ page, blocked }) => {
  // "Fit a size" with the Discord preset is what the tool starts with.
  await expect(page.getByRole('radiogroup', { name: 'Size limit' }).getByRole('radio', { name: /^Discord/ })).toHaveAttribute('aria-checked', 'true');
  await expect(job(page)).toContainText('H.264');

  await page.getByRole('button', { name: 'Compress', exact: true }).click();
  const downloadButton = job(page).getByRole('button', { name: 'Download' });
  await expect(downloadButton).toBeVisible({ timeout: 90_000 });
  const file = await download(page, () => downloadButton.click());

  expect(file.name).toBe('clip-discord.mp4');
  expect(file.data.length).toBeLessThanOrEqual(20_000_000);
  const out = await probeMedia(file.data);
  expect(out.container).toBe('MP4');
  expect(out.video).toMatchObject({ codec: 'avc', width: 640, height: 360 });
  expect(out.audio?.codec).toBe('aac');
  expect(out.duration).toBeCloseTo(3, 1);
  // The whole job ran on this device.
  expect(blocked).toEqual([]);
});

test('converts an MP4 to WebM', async ({ page }) => {
  await page.getByRole('radiogroup', { name: 'Goal' }).getByRole('radio', { name: /^Convert/ }).click();
  await page.getByRole('radiogroup', { name: 'Format' }).getByRole('radio', { name: 'WebM' }).click();

  await page.getByRole('button', { name: 'Convert', exact: true }).click();
  const downloadButton = job(page).getByRole('button', { name: 'Download' });
  await expect(downloadButton).toBeVisible({ timeout: 90_000 });
  const file = await download(page, () => downloadButton.click());

  expect(file.name).toBe('clip.webm');
  const out = await probeMedia(file.data);
  expect(out.container).toBe('WebM');
  expect(out.video).toMatchObject({ codec: 'vp9', width: 640, height: 360 });
  expect(out.audio?.codec).toBe('opus');
  expect(out.duration).toBeCloseTo(3, 1);
});
