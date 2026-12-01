import { chooseFiles, dialog, download, dropZone, expect, openTool, test } from '../support/test';
import { beatLoop, fixture, fixtureBytes, probeMedia, readWav, sineWave, toneFrequency, voiceWithPause, wav, wavStereo } from '../support/media';
import type { Page } from '@playwright/test';

// Chrome's stand-in microphone (a beeping tone), allowed without asking.
test.use({ launchOptions: { args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] } });

const loop = (seconds: number) => ({ name: 'loop.wav', mimeType: 'audio/wav', buffer: beatLoop({ seconds }) });

async function open(page: Page, files: { name: string; mimeType: string; buffer: Buffer }[]) {
  await openTool(page, 'audio-editor/');
  await chooseFiles(dropZone(page), files);
  await expect(page.locator('.ae-file-meta')).toBeVisible();
}

/** Types a time into one of the selection fields (Cursor/Start, End, Length). */
async function setTime(page: Page, label: string, value: string) {
  const field = page.getByLabel(label, { exact: true });
  await field.click();
  await field.fill(value);
  await field.press('Enter');
}

/** Saves through the Save dialog in `format` and returns the downloaded file. */
async function save(page: Page, format: 'MP3' | 'WAV' | 'M4A' | 'OGG') {
  await page.locator('.ae-filebar').getByRole('button', { name: 'Save', exact: true }).click();
  const d = dialog(page, 'Save audio');
  await d.getByRole('radio', { name: new RegExp(`^${format}`) }).click();
  const file = await download(page, () => d.getByRole('button', { name: `Save ${format}` }).click());
  await expect(d.getByText('Saved')).toBeVisible();
  await d.getByRole('button', { name: 'Done' }).click();
  return file;
}

const total = (page: Page) => page.locator('.ae-clock-total');
const edit = (page: Page) => page.getByRole('toolbar', { name: 'Edit' });

/** Root mean square of a channel. */
const rms = (p: Float32Array) => Math.sqrt(p.reduce((s, v) => s + v * v, 0) / Math.max(1, p.length));

test('cuts a part out, undoes, redoes, fades and saves an MP3', async ({ page, blocked }) => {
  await open(page, [loop(10)]);
  await expect(page.locator('.ae-file-meta')).toContainText('10.0 s · 44.1 kHz · mono');
  await expect(total(page)).toHaveText('/ 0:10.0');

  // Select 2–5 s by typing the times, then delete it.
  await setTime(page, 'End', '5');
  await setTime(page, 'Start', '2');
  await expect(page.getByLabel('Length', { exact: true })).toHaveValue('0:03.000');
  await edit(page).getByRole('button', { name: 'Delete' }).click();
  await expect(total(page)).toHaveText('/ 0:07.0');
  await edit(page).getByRole('button', { name: 'Undo' }).click();
  await expect(total(page)).toHaveText('/ 0:10.0');
  await edit(page).getByRole('button', { name: 'Redo' }).click();
  await expect(total(page)).toHaveText('/ 0:07.0');

  // Fade out the last two seconds.
  await setTime(page, 'End', '7');
  await setTime(page, 'Start', '5');
  await edit(page).getByRole('button', { name: 'Fade out' }).click();
  await expect(page.getByText('Fade out: done.')).toBeVisible();

  const file = await save(page, 'MP3');
  expect(file.name).toBe('loop.mp3');
  const out = await probeMedia(file.data);
  expect(out.container).toBe('MP3');
  expect(out.audio?.channels).toBe(1);
  expect(out.duration).toBeGreaterThan(6.9);
  expect(out.duration).toBeLessThan(7.2);
  expect(blocked).toEqual([]);
});

test('shortens a long pause and saves a WAV like the original', async ({ page }) => {
  await open(page, [{ name: 'interview.wav', mimeType: 'audio/wav', buffer: voiceWithPause({ talk: 2, pause: 3 }) }]);
  await expect(page.locator('.ae-file-meta')).toContainText('7.0 s · 16 kHz · mono');

  await page.locator('[data-effect="pauses"]').click();
  await expect(page.locator('.ae-fx-facts')).toContainText('Found 1 pause');
  await page.getByRole('button', { name: 'Apply' }).click();
  await expect(page.getByText(/^Shortened 1 pause/)).toBeVisible();

  const file = await save(page, 'WAV');
  expect(file.name).toBe('interview.wav');
  const out = await probeMedia(file.data);
  expect(out.container).toBe('WAVE');
  expect(out.audio?.sampleRate).toBe(16000);
  // The 3 s pause is cut to about 0.4 s; the speech stays.
  expect(out.duration).toBeGreaterThan(4.1);
  expect(out.duration).toBeLessThan(4.8);
});

test('an effect is rendered into the file: the volume halves', async ({ page }) => {
  const input = beatLoop({ seconds: 4 });
  await open(page, [{ name: 'beat.wav', mimeType: 'audio/wav', buffer: input }]);
  await page.locator('[data-effect="volume"]').click();
  const slider = page.getByRole('slider', { name: 'Change' });
  await slider.fill('-6');
  await expect(page.locator('.ae-fx-facts')).toContainText('Loudest peak after');
  await page.getByRole('button', { name: 'Apply' }).click();
  await expect(page.getByText('Volume: done.')).toBeVisible();

  const file = await save(page, 'WAV');
  const before = readWav(input).samples[0];
  const after = readWav(file.data).samples[0];
  expect(after.length).toBe(before.length);
  // −6 dB is half the amplitude.
  expect(rms(after) / rms(before)).toBeCloseTo(0.501, 2);
});

test('joins files dropped together', async ({ page }) => {
  await open(page, [loop(2), { name: 'voice.wav', mimeType: 'audio/wav', buffer: voiceWithPause({ talk: 1, pause: 1 }) }]);
  await expect(page.getByText('Joined 2 files.', { exact: false })).toBeVisible();
  // 2 s of the loop and the 3 s voice note (converted to the loop's 44.1 kHz).
  await expect(total(page)).toHaveText('/ 0:05.0');
  await expect(page.locator('.ae-file-meta')).toContainText('44.1 kHz');
});

test('records from the microphone into a new file', async ({ page }) => {
  await openTool(page, 'audio-editor/');
  await page.getByRole('button', { name: 'Record from your microphone' }).click();
  const d = dialog(page, 'Record audio');
  const start = d.getByRole('button', { name: 'Start recording' });
  await expect(start).toBeEnabled({ timeout: 15_000 });
  await start.click();
  await expect(d.locator('.ae-rec-clock')).toHaveText(/^0:02\.\d$/, { timeout: 10_000 });
  await d.getByRole('button', { name: 'Stop and add' }).click();

  await expect(page.locator('.ae-file-name')).toHaveValue(/^Recording /);
  const length = await total(page).textContent();
  const seconds = Number(/(\d+)\.(\d)$/.exec(length ?? '')?.slice(1).join('.') ?? 0);
  expect(seconds).toBeGreaterThan(1.8);
  expect(seconds).toBeLessThan(4);

  const file = await save(page, 'WAV');
  const out = await probeMedia(file.data);
  expect(out.duration).toBeGreaterThan(1.8);
  // The fake microphone beeps: the recording isn't silent.
  expect(rms(readWav(file.data).samples[0])).toBeGreaterThan(0.001);
});

test('noise reduction and speed run on the device', async ({ page }) => {
  const input = voiceWithPause({ talk: 2, pause: 3 });
  await open(page, [{ name: 'noisy.wav', mimeType: 'audio/wav', buffer: input }]);

  await page.locator('[data-effect="denoise"]').click();
  await page.getByRole('button', { name: 'Apply' }).click();
  await expect(page.getByText('Reduce noise: done.')).toBeVisible({ timeout: 60_000 });

  await page.locator('[data-effect="speed"]').click();
  await page.getByRole('button', { name: '2×', exact: true }).click();
  await expect(page.locator('.ae-fx-facts')).toContainText('becomes 3.5 s');
  await page.getByRole('button', { name: 'Apply' }).click();
  await expect(total(page)).toHaveText('/ 0:03.5');

  const out = readWav((await save(page, 'WAV')).data);
  expect(out.sampleRate).toBe(16000);
  // The room noise in the pause (2–5 s, now 1–2.5 s) is much quieter.
  const before = rms(readWav(input).samples[0].subarray(2.5 * 16000, 4.5 * 16000));
  const after = rms(out.samples[0].subarray(1.25 * 16000, 2.25 * 16000));
  expect(after).toBeLessThan(before * 0.3);
  // The voice is still there.
  expect(rms(out.samples[0].subarray(0.2 * 16000, 0.8 * 16000))).toBeGreaterThan(0.03);
});

test('generates a tone, shifts its pitch, and saves M4A and OGG', async ({ page }) => {
  await open(page, [loop(1)]);
  await page.keyboard.press('End');
  await page.locator('[data-effect="tone"]').click();
  await page.getByRole('button', { name: 'Apply' }).click();
  await expect(total(page)).toHaveText('/ 0:03.0');

  // The new tone is selected: one octave up.
  await expect(page.getByLabel('Start', { exact: true })).toHaveValue('0:01.000');
  await page.locator('[data-effect="pitch"]').click();
  await page.getByRole('button', { name: 'Octave up' }).click();
  await page.getByRole('button', { name: 'Apply' }).click();
  await expect(page.getByText('Pitch: done.')).toBeVisible({ timeout: 30_000 });
  await expect(total(page)).toHaveText('/ 0:03.0');

  const wav = readWav((await save(page, 'WAV')).data);
  expect(toneFrequency(wav.samples[0].subarray(1.5 * 44100, 2.5 * 44100), 44100)).toBeGreaterThan(860);
  expect(toneFrequency(wav.samples[0].subarray(1.5 * 44100, 2.5 * 44100), 44100)).toBeLessThan(900);

  const m4a = await probeMedia((await save(page, 'M4A')).data);
  expect(m4a.container).toBe('MP4');
  expect(m4a.audio?.codec).toBe('aac');
  expect(m4a.duration).toBeGreaterThan(2.9);
  const ogg = await probeMedia((await save(page, 'OGG')).data);
  expect(ogg.container).toBe('Ogg');
  expect(ogg.audio?.codec).toBe('opus');
  expect(ogg.duration).toBeGreaterThan(2.9);
});

test('an echo rings on past the end, and normalize hits the peak target', async ({ page }) => {
  await open(page, [{ name: 'beep.wav', mimeType: 'audio/wav', buffer: wavStereo(sineWave(1, 48000, 500, 0.3), sineWave(1, 48000, 750, 0.2), 48000) }]);
  await expect(page.locator('.ae-file-meta')).toContainText('1.0 s · 48 kHz · stereo');

  await page.locator('[data-effect="echo"]').click();
  await page.getByRole('button', { name: 'Canyon' }).click();
  await page.getByRole('button', { name: 'Apply' }).click();
  await expect(page.getByText('Echo: done.')).toBeVisible();
  const length = Number((await total(page).textContent())!.replace(/^\/ 0:0?/, ''));
  expect(length).toBeGreaterThan(3);

  await page.locator('[data-effect="normalize"]').click();
  await page.getByRole('radio', { name: 'Peak' }).click();
  await expect(page.locator('.ae-fx-facts')).toContainText('Change:');
  await page.getByRole('button', { name: 'Apply' }).click();
  await expect(page.getByText('Normalize: done.')).toBeVisible();

  const out = readWav((await save(page, 'WAV')).data);
  expect(out.channels).toBe(2);
  const peak = Math.max(...out.samples.map((p) => p.reduce((m, v) => Math.max(m, Math.abs(v)), 0)));
  expect(peak).toBeGreaterThan(0.88);
  expect(peak).toBeLessThan(0.9);
});

test('copy, paste and make mono', async ({ page }) => {
  await open(page, [{ name: 'two.wav', mimeType: 'audio/wav', buffer: wavStereo(sineWave(2, 44100, 300), sineWave(2, 44100, 300, 0.1), 44100) }]);
  await setTime(page, 'End', '0.5');
  await page.keyboard.press('Control+c');
  await page.keyboard.press('End');
  await page.keyboard.press('Control+v');
  await expect(total(page)).toHaveText('/ 0:02.5');
  await expect(page.getByLabel('Length', { exact: true })).toHaveValue('0:00.500');

  await page.keyboard.press('Escape');
  await page.locator('[data-effect="mono"]').click();
  await expect(page.locator('.ae-file-meta')).toContainText('mono');
  await expect(page.locator('[data-effect="stereo"]')).toBeVisible();
  await edit(page).getByRole('button', { name: 'Undo' }).click();
  await expect(page.locator('.ae-file-meta')).toContainText('stereo');
});

test('a recording goes in at the cursor of an open file', async ({ page }) => {
  // 16 kHz file; the microphone records at the browser's rate and is converted.
  await open(page, [{ name: 'voice.wav', mimeType: 'audio/wav', buffer: voiceWithPause({ talk: 1, pause: 1 }) }]);
  await expect(total(page)).toHaveText('/ 0:03.0');
  await page.keyboard.press('End');
  await page.keyboard.press('r');
  const d = dialog(page, 'Record audio');
  const start = d.getByRole('button', { name: 'Start recording' });
  await expect(start).toBeEnabled({ timeout: 15_000 });
  await start.click();
  await expect(d.locator('.ae-rec-clock')).toHaveText(/^0:01\.[5-9]$/, { timeout: 10_000 });
  await d.getByRole('button', { name: 'Stop and add' }).click();
  await expect(d).toBeHidden();
  const seconds = Number((await total(page).textContent())!.replace(/^\/ 0:0?/, ''));
  expect(seconds).toBeGreaterThan(4.4);
  expect(seconds).toBeLessThan(6);
  await expect(page.locator('.ae-file-meta')).toContainText('16 kHz');
});

test('opens the sound of a video and saves it as audio', async ({ page }) => {
  const source = await probeMedia(fixtureBytes('clip.mp4'));
  await openTool(page, 'audio-editor/');
  await chooseFiles(dropZone(page), fixture('clip.mp4'));
  await expect(page.locator('.ae-file-meta')).toContainText('stereo · AAC');
  const file = await save(page, 'MP3');
  expect(file.name).toBe('clip.mp3');
  const out = await probeMedia(file.data);
  expect(out.container).toBe('MP3');
  expect(out.video).toBeNull();
  expect(Math.abs(out.duration - source.duration)).toBeLessThan(0.15);
});

test('asks before closing with unsaved changes', async ({ page }) => {
  await open(page, [loop(3)]);
  // Nothing changed yet: closing doesn't ask.
  await page.getByRole('button', { name: 'Close this file' }).click();
  await expect(dropZone(page)).toBeVisible();

  await chooseFiles(dropZone(page), [loop(3)]);
  await setTime(page, 'End', '1');
  await page.keyboard.press('Delete');
  await expect(total(page)).toHaveText('/ 0:02.0');
  await page.getByRole('button', { name: 'Close this file' }).click();
  const d = dialog(page, 'Close without saving?');
  await d.getByRole('button', { name: 'Keep editing' }).click();
  await expect(total(page)).toHaveText('/ 0:02.0');
  await page.getByRole('button', { name: 'Close this file' }).click();
  await d.getByRole('button', { name: 'Discard and close' }).click();
  await expect(dropZone(page)).toBeVisible();
});

/** Brightness (0..255) of the main view's canvas at a point, in CSS pixels. */
const brightness = (page: Page, x: number, y: number) =>
  page.locator('.ae-wave canvas').evaluate(
    (c: HTMLCanvasElement, [px, py]) => {
      const dpr = c.width / c.clientWidth;
      const [r, g, b] = c.getContext('2d')!.getImageData(Math.round(px * dpr), Math.round(py * dpr), 1, 1).data;
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    },
    [x, y],
  );

test('the spectrogram shows a tone at its frequency', async ({ page }) => {
  await open(page, [{ name: 'tone.wav', mimeType: 'audio/wav', buffer: wav(sineWave(3, 48000, 1000, 0.5), 48000) }]);
  const view = page.getByRole('radiogroup', { name: 'View' });
  await expect(view.getByRole('radio', { name: 'Waveform' })).toHaveAttribute('aria-checked', 'true');
  // S steps through the views.
  await page.keyboard.press('s');
  await expect(view.getByRole('radio', { name: 'Both' })).toHaveAttribute('aria-checked', 'true');
  await view.getByRole('radio', { name: 'Spectrogram' }).click();

  const canvas = page.locator('.ae-wave canvas');
  const box = (await canvas.boundingBox())!;
  const top = 26; // below the ruler
  const lane = box.height - top;
  const x = box.width / 2;
  // Logarithmic scale from 30 Hz to 24 kHz.
  const logY = (f: number) => top + (1 - Math.log(f / 30) / Math.log(24000 / 30)) * lane;
  await expect.poll(() => brightness(page, x, logY(1000)), { timeout: 15_000 }).toBeGreaterThan(150);
  expect(await brightness(page, x, logY(5000))).toBeLessThan(40);
  expect(await brightness(page, x, logY(150))).toBeLessThan(40);

  // The frequency under the pointer.
  await page.mouse.move(box.x + x, box.y + logY(1000));
  await expect(page.locator('.ae-readout')).toHaveText(/^(1\.0 kHz|9[5-9]\d Hz) · 0:01\.\d{3}$/);

  // Linear scale.
  await page.getByRole('button', { name: 'Spectrogram settings' }).click();
  await page.getByRole('radio', { name: 'Linear' }).click();
  const linY = (f: number) => top + (1 - f / 24000) * lane;
  await expect.poll(() => brightness(page, x, linY(1000)), { timeout: 15_000 }).toBeGreaterThan(150);
  expect(await brightness(page, x, linY(5000))).toBeLessThan(40);
});
