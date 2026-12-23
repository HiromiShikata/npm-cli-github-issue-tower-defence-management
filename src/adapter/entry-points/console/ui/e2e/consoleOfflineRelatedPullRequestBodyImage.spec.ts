import { expect, type Page, test } from '@playwright/test';
import {
  CONSOLE_E2E_RELATED_BODY_ALT_CODE_IMAGE_URL,
  CONSOLE_E2E_RELATED_BODY_IMAGE_URL,
  type ConsoleE2eHarness,
  startConsoleE2eHarness,
} from './consoleTestHarness';

const ISSUE_ROW_TEXT = 'Attach the screenshot to the related pull request body';
const IMAGE_CACHE_NAME = 'console-image-v1';
const IMAGE_MARKER = 'related-pr-body-image-1';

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

const storedImageProxyUrls = (
  page: Page,
  imageUrl: string,
): Promise<string[]> =>
  page.evaluate(
    async ({ cacheName, imageUrl }) => {
      const cache = await caches.open(cacheName);
      const requests = await cache.keys();
      return requests
        .map((request) => new URL(request.url))
        .filter(
          (requestUrl) =>
            requestUrl.pathname === '/api/img' &&
            requestUrl.searchParams.get('url') === imageUrl,
        )
        .map((requestUrl) => requestUrl.href);
    },
    {
      cacheName: IMAGE_CACHE_NAME,
      imageUrl,
    },
  );

test('images in a related pull request body of an Awaiting Owner task, including one whose alt text holds a code span, show offline after the task was online for the store window', async ({
  page,
}, testInfo) => {
  const harness: ConsoleE2eHarness = await startConsoleE2eHarness({
    relatedPullRequestBodyImage: true,
  });
  try {
    await page.goto(harness.appRootUrl);
    await waitForServiceWorkerControl(page);
    await expect
      .poll(
        () => storedImageProxyUrls(page, CONSOLE_E2E_RELATED_BODY_IMAGE_URL),
        {
          timeout: 20_000,
        },
      )
      .not.toEqual([]);
    await expect
      .poll(
        () =>
          storedImageProxyUrls(
            page,
            CONSOLE_E2E_RELATED_BODY_ALT_CODE_IMAGE_URL,
          ),
        { timeout: 20_000 },
      )
      .not.toEqual([]);

    await page.context().setOffline(true);
    await page.goto(harness.appRootUrl);
    await page.locator('.console-tab', { hasText: 'Awaiting Owner' }).click();
    const row = page.locator('.console-item-row', { hasText: ISSUE_ROW_TEXT });
    await expect(row).toBeVisible();
    await row.click();

    const relatedImage = page.locator(`img[src*="${IMAGE_MARKER}"]`).first();
    await expect(relatedImage).toBeVisible();
    await expect
      .poll(
        () =>
          relatedImage.evaluate(
            (image: HTMLImageElement) => image.naturalWidth,
          ),
        {
          timeout: 10_000,
        },
      )
      .toBeGreaterThan(0);
    const altCodeImage = page
      .locator(`img[src*="related-pr-body-alt-code-image-1"]`)
      .first();
    await expect(altCodeImage).toBeVisible();
    await expect
      .poll(
        () =>
          altCodeImage.evaluate(
            (image: HTMLImageElement) => image.naturalWidth,
          ),
        {
          timeout: 10_000,
        },
      )
      .toBeGreaterThan(0);
    await expect(page.getByText('読み込み失敗')).toHaveCount(0);
    await page.screenshot({
      path:
        process.env.CONSOLE_E2E_SCREENSHOT_PATH ??
        testInfo.outputPath('offline-related-pr-body-image.png'),
    });
  } finally {
    await page.context().setOffline(false);
    await harness.stop();
  }
});
