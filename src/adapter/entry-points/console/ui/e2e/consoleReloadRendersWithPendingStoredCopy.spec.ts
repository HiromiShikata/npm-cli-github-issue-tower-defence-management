import * as fs from 'node:fs';
import * as path from 'node:path';
import { expect, test } from '@playwright/test';
import { startConsoleE2eHarness } from './consoleTestHarness';

const VIDEO_BODY_URL =
  'https://github.com/user-attachments/assets/pending-stored-copy-body';
const VIDEO_COMMENT_URL =
  'https://github.com/user-attachments/assets/pending-stored-copy-comment';
const FIRST_RENDER_BOUND_MS = 3_000;
const HOLD_IMAGE_CACHE_OPEN_KEY = 'hold-console-image-cache-open';
const fixture = path.join(__dirname, 'fixtures', 'csp-sample.webm');

test('renders the console on reload while the saved copy of the opened item never settles', async ({
  page,
}) => {
  const harness = await startConsoleE2eHarness({
    itemBody: VIDEO_BODY_URL,
    commentBody: VIDEO_COMMENT_URL,
    mediaResponse: {
      body: fs.readFileSync(fixture),
      contentType: 'video/webm',
    },
  });
  try {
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
    await harness.stop();
  }
});
