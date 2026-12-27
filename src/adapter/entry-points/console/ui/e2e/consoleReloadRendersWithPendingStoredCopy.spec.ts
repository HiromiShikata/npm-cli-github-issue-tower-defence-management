import * as fs from 'node:fs';
import * as path from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import { startConsoleE2eHarness } from './consoleTestHarness';

const VIDEO_CACHE_NAME = 'console-image-v1';
const VIDEO_BODY_URL =
  'https://github.com/user-attachments/assets/pending-stored-copy-body';
const VIDEO_COMMENT_URL =
  'https://github.com/user-attachments/assets/pending-stored-copy-comment';
const ITEM_REPOSITORY =
  'HiromiShikata/npm-cli-github-issue-tower-defence-management';
const FIRST_RENDER_BOUND_MS = 5_000;
const fixture = path.join(__dirname, 'fixtures', 'csp-sample.webm');

const readCachedVideoCount = (page: Page): Promise<number> =>
  page.evaluate(
    async ({ cacheName, repository, videoUrls }) => {
      const cache = await caches.open(cacheName);
      const requests = await cache.keys();
      return requests.filter((request) => {
        const requestUrl = new URL(request.url);
        return (
          requestUrl.searchParams.get('repo') === repository &&
          videoUrls.includes(requestUrl.searchParams.get('url') ?? '')
        );
      }).length;
    },
    {
      cacheName: VIDEO_CACHE_NAME,
      repository: ITEM_REPOSITORY,
      videoUrls: [VIDEO_BODY_URL, VIDEO_COMMENT_URL],
    },
  );

const HOLD_IMAGE_CACHE_OPEN_KEY = 'hold-console-image-cache-open';

test('renders the console on reload while the saved copy of the opened item never settles', async ({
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
    await page.addInitScript((holdKey: string) => {
      if (sessionStorage.getItem(holdKey) !== '1') return;
      const openCache = CacheStorage.prototype.open;
      CacheStorage.prototype.open = function (
        this: CacheStorage,
        cacheName: string,
      ): Promise<Cache> {
        if (cacheName === 'console-image-v1') return new Promise(() => {});
        return openCache.call(this, cacheName);
      };
    }, HOLD_IMAGE_CACHE_OPEN_KEY);
    await page.goto(harness.appRootUrl);
    await expect(page.locator('.console-item-row').first()).toBeVisible();
    await expect
      .poll(() => readCachedVideoCount(page), { timeout: 90_000 })
      .toBe(2);
    await page.locator('.console-item-row').first().click();
    await expect(
      page.locator('.console-panel-toggle', { hasText: 'Description' }),
    ).toBeVisible();

    await page.evaluate(
      (holdKey: string) => sessionStorage.setItem(holdKey, '1'),
      HOLD_IMAGE_CACHE_OPEN_KEY,
    );
    await page.reload({ waitUntil: 'commit' });
    await expect(
      page.getByRole('navigation', { name: 'Console tabs' }),
    ).toBeVisible({ timeout: FIRST_RENDER_BOUND_MS });
  } finally {
    await page.unrouteAll({ behavior: 'ignoreErrors' });
    await harness.stop();
  }
});
