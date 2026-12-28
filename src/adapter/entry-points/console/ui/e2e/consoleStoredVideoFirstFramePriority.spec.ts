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

const recordFirstFrameTiming = async (
  page: import('@playwright/test').Page,
): Promise<void> => {
  await page.addInitScript(() => {
    const state = window as unknown as {
      storedVideoFirstFrameAt: number | null;
      storedVideoClickAt: number | null;
      storedVideoFirstFrameElapsedMs: number | null;
    };
    state.storedVideoFirstFrameAt = null;
    state.storedVideoClickAt = null;
    state.storedVideoFirstFrameElapsedMs = null;
    const recordFirstFrame = (): void => {
      const video = document.querySelector<HTMLVideoElement>(
        '.console-detail-body video',
      );
      if (video === null || video.readyState < 2) return;
      state.storedVideoFirstFrameAt ??= performance.now();
      state.storedVideoFirstFrameElapsedMs ??=
        state.storedVideoFirstFrameAt - (state.storedVideoClickAt ?? 0);
    };
    document.addEventListener('loadeddata', recordFirstFrame, true);
    new MutationObserver(recordFirstFrame).observe(document, {
      childList: true,
      subtree: true,
    });
    document.addEventListener(
      'click',
      (event) => {
        if (
          event.target instanceof Element &&
          event.target.closest('.console-item-row') !== null
        ) {
          state.storedVideoClickAt = performance.now();
          state.storedVideoFirstFrameAt = null;
          state.storedVideoFirstFrameElapsedMs = null;
          recordFirstFrame();
        }
      },
      true,
    );
  });
};

const readFirstFrameElapsedMs = async (
  page: import('@playwright/test').Page,
): Promise<number> => {
  const handle = await page.waitForFunction(
    () =>
      (
        window as unknown as {
          storedVideoFirstFrameElapsedMs: number | null;
        }
      ).storedVideoFirstFrameElapsedMs,
    undefined,
    { timeout: 10_000 },
  );
  const elapsedMs = await handle.jsonValue();
  if (typeof elapsedMs !== 'number') {
    throw new Error('Stored video first-frame timing was not recorded');
  }
  return elapsedMs;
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
    await recordFirstFrameTiming(page);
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
    await expect(
      page.getByRole('button', { name: /^▸ Description$/ }),
    ).toBeVisible({ timeout: 10_000 });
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

    await page.route('**/api/**', async (route) => {
      const detailPaths = [
        '/api/itembody',
        '/api/comments',
        '/api/attachment-kind',
      ];
      if (!detailPaths.includes(new URL(route.request().url()).pathname)) {
        await route.continue();
        return;
      }
      await page.waitForTimeout(1500);
      if (new URL(route.request().url()).pathname === '/api/attachment-kind') {
        await route.fulfill({
          contentType: 'application/json',
          body: JSON.stringify({ kind: 'video' }),
        });
        return;
      }
      await route.continue();
    });

    await page.evaluate(() =>
      localStorage.removeItem('console-attachment-kinds-v1'),
    );
    await page.reload({ waitUntil: 'commit' });
    const reloadElapsedMs = await readFirstFrameElapsedMs(page);
    console.log(`stored-video-first-frame-reload-ms: ${reloadElapsedMs}`);
    expect(reloadElapsedMs).toBeLessThanOrEqual(FRAME_DISPLAY_BUDGET_MS);

    await page.evaluate(() =>
      localStorage.removeItem('console-attachment-kinds-v1'),
    );
    await page.goto(harness.appRootUrl);
    await expect(row).toBeVisible();
    await row.click();
    const clickElapsedMs = await readFirstFrameElapsedMs(page);
    console.log(`stored-video-first-frame-click-ms: ${clickElapsedMs}`);
    expect(clickElapsedMs).toBeLessThanOrEqual(FRAME_DISPLAY_BUDGET_MS);
  } finally {
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await harness.stop();
  }
});
