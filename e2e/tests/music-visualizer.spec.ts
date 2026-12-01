import { chooseFiles, download, expect, openTool, test } from '../support/test';
import { beatLoop, probeMedia } from '../support/media';
import type { Page } from '@playwright/test';

async function openTrack(page: Page, name: string, seconds = 10) {
  await openTool(page, 'music-visualizer/');
  await chooseFiles(page.getByRole('button', { name: 'Open audio' }), [{ name, mimeType: 'audio/wav', buffer: beatLoop({ bpm: 120, seconds }) }]);
  await expect(page.locator('.now-playing')).toHaveText(name);
}

test('finds the tempo of a track and renders a video of it', async ({ page }) => {
  // Headless browsers draw WebGL in software (SwiftShader), so rendering is slow here.
  test.slow();
  // "Artist - Title" file names fill in the artist and title shown in the video, its name and tags.
  await openTrack(page, 'Test Artist - Beat.wav');
  await expect(page.locator('.transport .bpm')).toHaveText(/^120(\.0)? BPM$/, { timeout: 30_000 });

  // A light look, then the first half second as a 720p, 30 fps MP4.
  await page.locator('.tabs').getByRole('button', { name: 'Presets' }).click();
  await page.getByRole('button', { name: /^Clean Bars/ }).click();
  await page.locator('.tabs').getByRole('button', { name: 'Export' }).click();
  await page.getByLabel('Resolution').selectOption('720p');
  await page.getByRole('button', { name: '30 fps' }).click();
  await page.getByRole('button', { name: 'MP4 · H.264' }).click();
  const end = page.locator('.time-input', { hasText: 'End' }).getByRole('textbox');
  await end.fill('0:00.5');
  await end.press('Enter');
  await expect(end).toHaveValue('0:00.5');

  const file = await download(page, () => page.getByRole('button', { name: 'Render MP4' }).click(), 240_000);
  expect(file.name).toBe('Test Artist - Beat.mp4');
  const out = await probeMedia(file.data);
  expect(out.container).toBe('MP4');
  expect(out.video).toMatchObject({ codec: 'avc', width: 1280, height: 720 });
  expect(out.audio).not.toBeNull();
  expect(out.duration).toBeGreaterThan(0.4);
  expect(out.duration).toBeLessThan(0.7);
  expect(out.tags).toMatchObject({ artist: 'Test Artist', title: 'Beat' });
});

test('a track without an artist in its name doesn’t get the placeholder artist', async ({ page }) => {
  await openTrack(page, 'beat.wav', 3);

  // The artist and title are filled in once the track has been analysed.
  await page.locator('.tabs').getByRole('button', { name: 'Audio' }).click();
  await expect(page.getByRole('textbox', { name: 'Title' })).toHaveValue('beat', { timeout: 30_000 });
  await expect(page.getByRole('textbox', { name: 'Artist' })).toHaveValue('');

  // Saved files are named after the artist and title (the video export uses the same name).
  const project = await download(page, () => page.getByRole('button', { name: 'Save project file (Ctrl+S)' }).click());
  expect(project.name).toBe('beat.visualizer');

  // A session saved before the fix: the placeholder with a real track. Coming back clears it.
  await page.getByRole('textbox', { name: 'Artist' }).fill('ARTIST NAME');
  const saved = () => page.evaluate(() => localStorage.getItem('canvasbeats.project.v2') ?? ''); // the autosave
  await expect.poll(saved).toContain('"artist":"ARTIST NAME"');
  await page.reload();
  await page.locator('.tabs').getByRole('button', { name: 'Audio' }).click();
  await expect(page.getByRole('textbox', { name: 'Title' })).toHaveValue('beat', { timeout: 30_000 });
  await expect(page.getByRole('textbox', { name: 'Artist' })).toHaveValue('');
  await expect(page.locator('.now-playing')).toHaveText('beat.wav', { timeout: 30_000 });
});
