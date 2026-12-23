import { expect, type Page, test } from '@playwright/test';
import {
  CONSOLE_E2E_RELATED_BODY_IMAGE_URL,
  startConsoleE2eHarness,
} from './consoleTestHarness';

const IMAGE_CACHE_NAME = 'console-image-v1';
const IMAGE_MARKER = 'related-pr-body-image-1';
const ISSUE_ROW_TEXT = 'Attach the screenshot to the related pull request body';

const waitForServiceWorkerControl = (page: Page) =>
  page.waitForFunction(async () => {
    const registration = await navigator.serviceWorker.ready;
    return (
      registration.active !== null &&
      navigator.serviceWorker.controller !== null
    );
  });

const storedImageProxyUrls = (page: Page): Promise<string[]> =>
  page.evaluate(
    async ({ cacheName, imageUrl }) => {
      const cache = await caches.open(cacheName);
      return (await cache.keys())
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
      imageUrl: CONSOLE_E2E_RELATED_BODY_IMAGE_URL,
    },
  );

test('stores an image after two online 502 responses so it is shown offline', async ({
  page,
}) => {
  const harness = await startConsoleE2eHarness({
    relatedPullRequestBodyImage: true,
    imageResponseOverrides: {
      url: CONSOLE_E2E_RELATED_BODY_IMAGE_URL,
      statuses: [502, 502],
    },
  });
  try {
    await page.goto(harness.appRootUrl);
    await waitForServiceWorkerControl(page);
    await expect
      .poll(() => storedImageProxyUrls(page), { timeout: 20_000 })
      .not.toEqual([]);

    await page.context().setOffline(true);
    await page.goto(harness.appRootUrl);
    await page.locator('.console-tab', { hasText: 'Awaiting Owner' }).click();
    const row = page.locator('.console-item-row', { hasText: ISSUE_ROW_TEXT });
    await expect(row).toBeVisible();
    await row.click();
    const image = page.locator(`img[src*="${IMAGE_MARKER}"]`).first();
    await expect(image).toBeVisible();
    await expect
      .poll(
        () =>
          image.evaluate((element: HTMLImageElement) => element.naturalWidth),
        {
          timeout: 10_000,
        },
      )
      .toBeGreaterThan(0);
  } finally {
    await page.context().setOffline(false);
    await harness.stop();
  }
});
