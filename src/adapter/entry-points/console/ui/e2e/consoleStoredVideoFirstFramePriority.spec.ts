import * as fs from 'node:fs';
import * as path from 'node:path';
import { devices, expect, test } from '@playwright/test';
import { startConsoleE2eHarness } from './consoleTestHarness';

test.use({ ...devices['Pixel 5'], hasTouch: true, isMobile: true });

const VIDEO_BODY_URL =
  'https://github.com/user-attachments/assets/stored-video-first-frame-body';
const VIDEO_COMMENT_URL =
  'https://github.com/user-attachments/assets/stored-video-first-frame-comment';
const FRAME_DISPLAY_BUDGET_MS = 200;
const fixture = path.join(__dirname, 'fixtures', 'csp-sample.webm');
const detailVideo = '.console-detail-body video';

const readStoredVideoCount = (page: import('@playwright/test').Page) =>
  page.evaluate(
    async (videoUrls) => {
      const cache = await caches.open('console-image-v1');
      return (await cache.keys()).filter((request) =>
        videoUrls.includes(new URL(request.url).searchParams.get('url') ?? ''),
      ).length;
    },
    [VIDEO_BODY_URL, VIDEO_COMMENT_URL],
  );

const readFirstFrameElapsedMs = async (
  page: import('@playwright/test').Page,
  startedAt: number,
): Promise<number> => {
  await expect
    .poll(() => page.locator(detailVideo).count(), { timeout: 10_000 })
    .toBeGreaterThan(0);
  await expect
    .poll(
      () =>
        page
          .locator(detailVideo)
          .first()
          .evaluate((video) => (video as HTMLVideoElement).readyState),
      { timeout: 10_000 },
    )
    .toBeGreaterThanOrEqual(2);
  return Date.now() - startedAt;
};

test('displays the first frame of a stored video within 200 ms from opening the detail', async ({
  page,
}) => {
  const harness = await startConsoleE2eHarness({
    itemBody: VIDEO_BODY_URL,
    commentBody: VIDEO_COMMENT_URL,
    mediaResponse: {
      body: fs.readFileSync(fixture),
      contentType: 'video/webm',
    },
    openedItemPriorityLoad: {
      itemCount: 245,
      backgroundTabItemCount: 0,
      commentDelayMs: 3000,
      bodyDelayMs: 3000,
      imagesPerItem: 10,
      imageDelayMs: 0,
    },
  });
  try {
    await page.route('**/api/attachment-kind**', async (route) => {
      await page.waitForTimeout(3000);
      await route.fulfill({
        contentType: 'application/json',
        body: JSON.stringify({ kind: 'video' }),
      });
    });
    await page.goto(harness.appRootUrl);
    const row = page.locator('.console-item-row').first();
    await expect(row).toBeVisible();
    await row.click();
    await page
      .locator('.console-panel-toggle', { hasText: 'Description' })
      .click();
    await expect
      .poll(() => page.locator(detailVideo).count(), { timeout: 10_000 })
      .toBeGreaterThan(0);
    await expect
      .poll(
        () =>
          page
            .locator(detailVideo)
            .first()
            .evaluate((video) => (video as HTMLVideoElement).readyState),
        { timeout: 10_000 },
      )
      .toBeGreaterThanOrEqual(2);
    await expect
      .poll(() => readStoredVideoCount(page), { timeout: 90_000 })
      .toBe(2);

    const reloadStartedAt = Date.now();
    await page.reload({ waitUntil: 'commit' });
    const reloadElapsedMs = await readFirstFrameElapsedMs(
      page,
      reloadStartedAt,
    );
    console.log(`stored-video-first-frame-reload-ms: ${reloadElapsedMs}`);
    expect(reloadElapsedMs).toBeLessThanOrEqual(FRAME_DISPLAY_BUDGET_MS);

    await page.goto(harness.appRootUrl);
    await expect(row).toBeVisible();
    const clickStartedAt = Date.now();
    await row.click();
    const clickElapsedMs = await readFirstFrameElapsedMs(page, clickStartedAt);
    console.log(`stored-video-first-frame-click-ms: ${clickElapsedMs}`);
    expect(clickElapsedMs).toBeLessThanOrEqual(FRAME_DISPLAY_BUDGET_MS);
  } finally {
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await harness.stop();
  }
});
