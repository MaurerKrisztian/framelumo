/**
 * Which graphics card the AI tools think they have. Chrome started with --enable-unsafe-webgpu but
 * without a usable GPU driver (like headless Chrome here) offers a software adapter, SwiftShader:
 * that must not count as a GPU, and on Linux the tools say which settings give them the real card.
 */
import { chooseFiles, dropZone, expect, openTool, test } from '../support/test';
import { fixture } from '../support/media';
import type { Page } from '@playwright/test';

test.use({ launchOptions: { args: ['--enable-unsafe-webgpu'] } });

/** What the tools tell users of Chrome on Linux about the flags; null on other systems. */
async function linuxFlagsHint(page: Page): Promise<RegExp | null> {
  const ua = await page.evaluate(() => navigator.userAgent);
  return /Linux/.test(ua) && !/Android|CrOS/.test(ua) ? /Chrome on Linux keeps WebGPU off: .*“Unsafe WebGPU Support” and “Vulkan” in chrome:\/\/flags/ : null;
}

test('a software WebGPU adapter is not taken for a graphics card', async ({ page }) => {
  await openTool(page, 'subtitle-generator/');
  // The browser does offer an adapter here, only not a real one.
  const adapter = await page.evaluate(async () => {
    const gpu = (navigator as Navigator & { gpu?: { requestAdapter(): Promise<{ info: { vendor: string; isFallbackAdapter: boolean } } | null> } }).gpu;
    const info = (await gpu?.requestAdapter())?.info;
    return info ? { vendor: info.vendor, isFallbackAdapter: info.isFallbackAdapter } : null; // getters: copy them out
  });
  expect(adapter).toEqual({ vendor: 'google', isFallbackAdapter: true });

  await chooseFiles(dropZone(page), fixture('black.mp4'));
  await expect(page.getByText('Runs on your CPU')).toBeVisible();
  const hint = await linuxFlagsHint(page);
  if (hint) await expect(page.getByText(hint)).toBeVisible();
});

test('the AI tools say there is no graphics card, and how to get one', async ({ page }) => {
  await openTool(page, 'background-remover/');
  const notice = page.locator('.fl-notice', { hasText: 'No GPU acceleration' });
  await expect(notice).toContainText('The AI runs on your processor instead of the graphics card');
  const hint = await linuxFlagsHint(page);
  if (hint) await expect(notice).toContainText(hint);
});
