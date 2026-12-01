import { chooseFiles, download, dropZone, expect, openTool, test } from '../support/test';
import { fixture, probeMedia } from '../support/media';

test('turns a landscape clip into a vertical 9:16 video', async ({ page }) => {
  await openTool(page, 'social-reframe/');
  await chooseFiles(dropZone(page), fixture('clip.mp4'));

  // Offline the face model can't be fetched, so the frame stays centred (with a message).
  await expect(page.getByText(/Faces couldn’t be detected/)).toBeVisible();
  const shapes = page.getByRole('radiogroup', { name: 'Output shape' });
  const sizes = page.getByRole('radiogroup', { name: 'Output size' });
  await expect(shapes.getByRole('radio', { name: '9:16', exact: true })).toHaveAttribute('aria-checked', 'true');

  // Sizes are named by the short side, like Shorts, Reels and Instagram sizes. The size of the
  // video to be made is shown under "Quality".
  const planned = page.locator('.fl-field', { has: sizes }).locator('.fl-hint');
  for (const [shape, at1080, at720] of [
    ['1:1', '1080×1080', '720×720'],
    ['4:5', '1080×1350', '720×900'],
    ['9:16', '1080×1920', '720×1280'],
  ]) {
    await shapes.getByRole('radio', { name: shape, exact: true }).click();
    await sizes.getByRole('radio', { name: '1080p' }).click();
    await expect(planned, `${shape} at 1080p`).toHaveText(at1080);
    await sizes.getByRole('radio', { name: '720p' }).click();
    await expect(planned, `${shape} at 720p`).toHaveText(at720);
  }

  await page.getByRole('button', { name: 'Export 9:16 video' }).click();
  const result = page.locator('.rf-result');
  await expect(result).toBeVisible({ timeout: 90_000 });
  const file = await download(page, () => result.getByRole('button', { name: 'Download' }).click());

  const out = await probeMedia(file.data);
  expect(out.container).toBe('MP4');
  expect(out.video).toMatchObject({ codec: 'avc', width: 720, height: 1280 }); // exactly 9:16
  expect(out.audio).not.toBeNull();
  expect(out.duration).toBeCloseTo(3, 1);
});
