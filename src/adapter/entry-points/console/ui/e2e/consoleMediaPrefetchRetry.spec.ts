import { expect, test } from '@playwright/test';
import {
  CONSOLE_E2E_TAB_ITEMS,
  startConsoleE2eHarness,
} from './consoleTestHarness';

const ONE_PIXEL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==',
  'base64',
);

test('saves a never-opened task image after response failures and shows it offline', async ({
  page,
}) => {
  const imageUrl = 'https://github.com/user-attachments/assets/retry-shot';
  let imageAttempts = 0;
  const harness = await startConsoleE2eHarness({
    itemBody: `![shot](${imageUrl})`,
    mediaResponse: {
      body: ONE_PIXEL_PNG,
      contentType: 'image/png',
    },
  });
  try {
    await page.route('**/api/img*', async (route) => {
      imageAttempts += 1;
      await route.fulfill(
        imageAttempts <= 2
          ? { status: 503, body: 'upstream failure' }
          : {
              status: 200,
              contentType: 'image/png',
              body: ONE_PIXEL_PNG,
            },
      );
    });
    await page.goto(harness.appUrl);
    await expect(page.locator('.console-item-row')).toHaveCount(
      CONSOLE_E2E_TAB_ITEMS.prs.length,
    );
    await expect
      .poll(() => imageAttempts, { timeout: 20_000 })
      .toBeGreaterThan(2);

    const storedStatuses = await page.evaluate(async (source) => {
      const cache = await caches.open('console-image-v1');
      const requests = await cache.keys();
      const matchingRequests = requests.filter((request) =>
        request.url.includes(encodeURIComponent(source)),
      );
      const responses = await Promise.all(
        matchingRequests.map((request) => cache.match(request)),
      );
      return responses
        .filter((response): response is Response => response !== undefined)
        .map((response) => response.status);
    }, imageUrl);
    expect(storedStatuses).toEqual([200]);

    await page.context().setOffline(true);
    await page
      .locator('.console-item-row', {
        hasText: CONSOLE_E2E_TAB_ITEMS.prs[0].title,
      })
      .click();
    await expect(page.locator('img[alt="shot"]')).toBeVisible();
  } finally {
    await page.context().setOffline(false);
    await harness.stop();
  }
});
