import { chooseFiles, download, dropZone, expect, openTool, setSwitch, test } from '../support/test';
import { probeMedia, readWav, voiceWithPause } from '../support/media';
import type { Page } from '@playwright/test';

// A noisy 7 s "recording": 2 s of voice, 3 s of only room noise, 2 s of voice.
const recording = { name: 'interview.wav', mimeType: 'audio/wav', buffer: voiceWithPause({ talk: 2, pause: 3 }) };

test.beforeEach(async ({ page }) => {
  await openTool(page, 'audio-cleaner/');
  await chooseFiles(dropZone(page), [recording]);
  await expect(page.locator('.ac-file-meta')).toContainText('mono · 16 kHz');
});

const stat = (page: Page, label: string) => page.locator('.ac-stat', { has: page.locator('.ac-stat-label', { hasText: label }) }).locator('.ac-stat-value');

async function cleanAndDownload(page: Page) {
  await page.getByRole('button', { name: 'Clean up the sound' }).click();
  const button = page.getByRole('button', { name: /^Download / });
  await expect(button).toBeVisible({ timeout: 60_000 });
  const file = await download(page, () => button.click());
  return { name: file.name, data: file.data, media: await probeMedia(file.data) };
}

/** When the voice comes back after the pause (it does at exactly 5 s in the recording). */
function voiceResumesAt(wavData: Buffer): number {
  const { sampleRate, samples } = readWav(wavData);
  const p = samples[0];
  const win = Math.round(sampleRate * 0.001);
  for (let i = Math.round(4.5 * sampleRate); i + win < p.length; i += win) {
    let s = 0;
    for (let k = i; k < i + win; k++) s += p[k] * p[k];
    if (Math.sqrt(s / win) > 0.02) return i / sampleRate;
  }
  return NaN;
}

test('removes the noise and levels the voice to podcast loudness', async ({ page, blocked }) => {
  // Defaults: strong noise reduction, rumble filter, leveler, -16 LUFS (podcast).
  await expect(page.getByRole('radiogroup', { name: 'Loudness target' }).getByRole('radio', { name: /Podcast/ })).toHaveAttribute('aria-checked', 'true');
  const out = await cleanAndDownload(page);

  const lufs = parseFloat((await stat(page, 'Loudness').textContent())!.replace('−', '-'));
  expect(lufs).toBeGreaterThan(-17);
  expect(lufs).toBeLessThan(-15);
  await expect(stat(page, 'Background noise')).toHaveText(/^−\d+\+? dB$/);

  expect(out.name).toMatch(/\.wav$/); // WAV in, WAV out
  expect(out.media.audio).not.toBeNull();
  expect(out.media.duration).toBeCloseTo(7, 1);
  // Noise removal adds no delay: the voice is still in time (with a video, in sync with the picture).
  expect(Math.abs(voiceResumesAt(out.data) - 5)).toBeLessThan(0.003);
  expect(blocked).toEqual([]); // the noise-removal model is part of the app, not downloaded
});

test('shortens a long pause', async ({ page }) => {
  await setSwitch(page, /Shorten long pauses/, true);
  const out = await cleanAndDownload(page);

  await expect(stat(page, 'Pauses shortened')).toHaveText('1');
  // The 3 s pause is cut down to about 0.7 s; the speech stays.
  expect(out.media.duration).toBeGreaterThan(4);
  expect(out.media.duration).toBeLessThan(5.5);
});
