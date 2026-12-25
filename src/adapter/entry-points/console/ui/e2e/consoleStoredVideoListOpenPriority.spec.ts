import * as fs from 'node:fs';
import * as path from 'node:path';
import { devices, expect, test } from '@playwright/test';
import { startConsoleE2eHarness } from './consoleTestHarness';

test.use({ ...devices['Pixel 5'], hasTouch: true, isMobile: true });

const itemUrl = 'https://github.com/example/repository/issues/42';
const sources = Array.from({ length: 8 }, (_, index) => `https://github.com/user-attachments/assets/list-video-${index}`);
const body = sources.join('\n\n');
const fixture = path.join(__dirname, 'fixtures', 'csp-sample.webm');

test('opens every stored list video within 200 ms before background work resumes', async ({ page }) => {
  const harness = await startConsoleE2eHarness({ itemBody: body, commentBody: '', mediaResponse: { body: fs.readFileSync(fixture), contentType: 'video/webm' }, openedItemPriorityLoad: { itemCount: 80, backgroundTabItemCount: 80, imagesPerItem: 4, imageDelayMs: 20, bodyDelayMs: 500, commentDelayMs: 500 } });
  const failedMedia: string[] = [];
  const interferingRequests: string[] = [];
  let detailOpen = false;
  let detailMediaLoaded = false;
  page.on('requestfailed', (request) => request.url().includes('/api/media') && failedMedia.push(request.url()));
  page.on('request', (request) => {
    const url = new URL(request.url());
    const isBackground = ['/api/img', '/api/itembody', '/api/comments', '/api/media'].includes(url.pathname) && url.searchParams.get('itemUrl') !== itemUrl;
    isBackground && detailOpen && !detailMediaLoaded && interferingRequests.push(request.url());
  });
  try {
    await page.route('**/api/attachment-kind**', (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ kind: 'video' }) }));
    await page.goto(harness.appRootUrl);
    await page.getByText('Awaiting Owner', { exact: true }).click();
    const row = page.getByRole('button', { name: 'issueOpen Priority issue 1 #' });
    await expect(row).toBeVisible();
    await row.click();
    const descriptionToggle = page.locator('.console-panel-toggle', { hasText: 'Description' });
    await expect(descriptionToggle).toHaveAttribute('aria-expanded', 'false');
    await descriptionToggle.click();
    await expect.poll(() => page.locator('.console-detail-body video').count(), { timeout: 10_000 }).toBe(8);
    await expect.poll(() => page.evaluate(async (urls) => { const cache = await caches.open('console-image-v1'); return (await cache.keys()).filter((entry) => urls.includes(new URL(entry.url).searchParams.get('url') ?? '')).length; }, sources), { timeout: 90_000 }).toBe(8);
    await page.goto(harness.appRootUrl);
    await page.getByText('Awaiting Owner', { exact: true }).click();
    await expect(row).toBeVisible();
    detailOpen = true;
    const clickAt = await page.evaluate(() => performance.now());
    await row.click();
    await expect(descriptionToggle).toHaveAttribute('aria-expanded', 'false');
    await descriptionToggle.click();
    await expect.poll(() => page.locator('.console-detail-body video').count(), { timeout: 10_000 }).toBe(8);
    await expect.poll(() => page.locator('.console-detail-body video').evaluateAll((videos) => videos.every((video) => (video as HTMLVideoElement).readyState >= 2)), { timeout: 200 }).toBe(true);
    const elapsed = await page.evaluate((started) => performance.now() - started, clickAt);
    expect(elapsed).toBeLessThanOrEqual(200);
    await expect.poll(() => page.locator('.console-detail-body img').evaluateAll((images) => images.every((image) => (image as HTMLImageElement).complete && (image as HTMLImageElement).naturalWidth > 0)), { timeout: 10_000 }).toBe(true);
    detailMediaLoaded = true;
    expect(failedMedia).toEqual([]);
    expect(interferingRequests).toEqual([]);
  } finally {
    await harness.stop();
  }
});
