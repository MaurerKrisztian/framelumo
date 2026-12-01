import { download, expect, openTool, setSwitch, test } from '../support/test';
import { probeMedia } from '../support/media';

// Chrome's stand-ins for the share dialog, screen, camera and microphone: the share dialog is
// accepted at once and the "screen" is a 1280×720 test pattern with a tone.
test.use({ launchOptions: { args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] } });

test('records the screen with sound to an MP4', async ({ page }) => {
  await openTool(page, 'screen-recorder/');
  await expect(page.getByRole('radiogroup', { name: 'What to record' }).getByRole('radio', { name: /^Screen/ })).toHaveAttribute('aria-checked', 'true');
  await setSwitch(page, 'Countdown', false);

  await page.getByRole('button', { name: 'Start recording' }).click();
  const stop = page.getByRole('button', { name: 'Stop' });
  await expect(stop).toBeVisible();
  await expect(page.locator('.sr-clock').first()).toHaveText('0:02', { timeout: 10_000 });
  await stop.click();

  // The review screen, with the recording already kept in this browser.
  const name = page.getByLabel('Name');
  await expect(name).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('.sr-review-stats')).toContainText('MP4');
  await expect(page.getByRole('heading', { name: 'Your recordings' })).toBeVisible();

  const file = await download(page, () => page.locator('.sr-review-side').getByRole('button', { name: 'Download' }).click());
  expect(file.name).toMatch(/\.mp4$/);
  const out = await probeMedia(file.data);
  expect(out.container).toBe('MP4');
  expect(out.video?.codec).toBe('avc');
  // The size follows the shared screen, scaled to fit the quality setting (1080p by default).
  const { width, height } = out.video!;
  await expect(page.locator('.sr-review-stats')).toContainText(`${width}×${height}`);
  expect(Math.max(width, height)).toBeLessThanOrEqual(1920);
  expect(Math.min(width, height)).toBeLessThanOrEqual(1080);
  expect(out.audio).not.toBeNull();
  expect(out.duration).toBeGreaterThan(1.5);
  expect(out.duration).toBeLessThan(6);
});
