import * as fs from 'node:fs';
import * as path from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import { startConsoleE2eHarness } from './consoleTestHarness';

const VIDEO_CACHE_NAME = 'console-image-v1';
const VIDEO_BODY_URL =
  'https://github.com/user-attachments/assets/cached-body-video';
const VIDEO_COMMENT_URL =
  'https://github.com/user-attachments/assets/cached-comment-video';
const ITEM_REPOSITORY =
  'HiromiShikata/npm-cli-github-issue-tower-defence-management';
const fixture = path.join(__dirname, 'fixtures', 'csp-sample.webm');

const waitForServiceWorkerControl = (page: Page) =>
  page.waitForFunction(
    async () => {
      const registration = await navigator.serviceWorker.ready;
      return (
        registration.active !== null &&
        navigator.serviceWorker.controller !== null
      );
    },
    { timeout: 10_000 },
  );

const waitForCachedVideos = async (page: Page): Promise<void> => {
  await page.waitForFunction(
    async ({ cacheName, repository, videoUrls }) => {
      const cache = await caches.open(cacheName);
      const cachedUrls = await cache.keys();
      return videoUrls.every((videoUrl) =>
        cachedUrls.some((request) => {
          const requestUrl = new URL(request.url);
          return (
            requestUrl.searchParams.get('url') === videoUrl &&
            requestUrl.searchParams.get('repo') === repository
          );
        }),
      );
    },
    {
      cacheName: VIDEO_CACHE_NAME,
      repository: ITEM_REPOSITORY,
      videoUrls: [VIDEO_BODY_URL, VIDEO_COMMENT_URL],
    },
    { timeout: 90_000 },
  );
};

const elapsedAfterClick = async (
  page: Page,
  click: () => Promise<void>,
  video: ReturnType<Page['locator']>,
): Promise<number> => {
  const startedAt = await page.evaluate(() => performance.now());
  await click();
  await expect(video).toBeVisible({ timeout: 15_000 });
  await expect
    .poll(() =>
      video.evaluate((element) => (element as HTMLVideoElement).readyState),
    )
    .toBeGreaterThanOrEqual(2);
  return page.evaluate((started) => performance.now() - started, startedAt);
};

test('renders cached body and comment videos within 200ms without server media requests after reload', async ({
  page,
}) => {
  test.setTimeout(180_000);
  const harness = await startConsoleE2eHarness({
    itemBody: VIDEO_BODY_URL,
    commentBody: VIDEO_COMMENT_URL,
    mediaResponse: {
      body: fs.readFileSync(fixture),
      contentType: 'video/webm',
    },
    openedItemPriorityLoad: {
      itemCount: 0,
      backgroundTabItemCount: 0,
      commentDelayMs: 3000,
      bodyDelayMs: 3000,
      imagesPerItem: 0,
      imageDelayMs: 5,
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
    await waitForServiceWorkerControl(page);
    await expect(page.locator('.console-item-row').first()).toBeVisible();
    await waitForCachedVideos(page);

    await page.reload();
    await waitForServiceWorkerControl(page);
    await expect(page.locator('.console-item-row').first()).toBeVisible();
    await page.locator('.console-tab', { hasText: 'Workflow Blocker' }).click();
    const mediaRequestsBeforeReveal =
      harness.loadStats().consoleServerRequestsByPath['/api/media'] ?? 0;

    await page
      .locator('.console-item-row', {
        hasText:
          'Resolve the shared GitHub token rate-limit exhaustion blocker',
      })
      .click();
    const detailVideo = page.locator('.console-detail-body video');
    const detailElapsedMs = await elapsedAfterClick(
      page,
      async () => {
        await page
          .locator('.console-panel', { hasText: 'Description' })
          .click();
      },
      detailVideo,
    );

    const commentVideo = page.locator('.console-comment-body-expanded video');
    const commentElapsedMs = await elapsedAfterClick(
      page,
      async () => {
        await page.locator('.console-comment').click();
      },
      commentVideo,
    );

    expect(detailElapsedMs).toBeLessThanOrEqual(200);
    expect(commentElapsedMs).toBeLessThanOrEqual(200);
    expect(
      harness.loadStats().consoleServerRequestsByPath['/api/media'] ?? 0,
    ).toBe(mediaRequestsBeforeReveal);
  } finally {
    await harness.stop();
  }
});
