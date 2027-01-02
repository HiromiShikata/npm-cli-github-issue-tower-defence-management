import { expect, type Page, test } from '@playwright/test';
import {
  CONSOLE_E2E_TAB_ITEMS,
  startConsoleE2eHarness,
} from './consoleTestHarness';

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

const expandDescription = async (page: Page): Promise<void> => {
  const description = page
    .locator('.console-detail-body:visible > .console-panel:first-child')
    .getByRole('button', { name: 'Description' });
  await description.click();
  await expect(description).toHaveAttribute('aria-expanded', 'true');
};

const ONE_PIXEL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==',
  'base64',
);

test('saves a never-opened task image after response failures and shows it offline', async ({
  page,
}) => {
  const imageUrl = 'https://github.com/user-attachments/assets/retry-shot';
  const harness = await startConsoleE2eHarness({
    itemBody: `![shot](${imageUrl})`,
    mediaResponse: {
      body: ONE_PIXEL_PNG,
      contentType: 'image/png',
    },
    mediaFailure: { status: 503, failures: 2 },
  });
  try {
    await page.goto(harness.appUrl);
    await waitForServiceWorkerControl(page);
    await page.clock.install();
    await expect(page.locator('.console-item-row')).toHaveCount(
      CONSOLE_E2E_TAB_ITEMS.prs.length,
    );
    await expect
      .poll(async () => {
        await page.clock.runFor(1000);
        return harness.mediaFetchCount();
      })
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
    await expandDescription(page);
    await expect(page.locator('img[alt="shot"]')).toBeVisible();
  } finally {
    await page.context().setOffline(false);
    await harness.stop();
  }
});

test('keeps a not-found image loading until five failed attempts, then shows the failure and reports it once', async ({
  page,
}) => {
  const imageUrl = 'https://github.com/user-attachments/assets/missing-shot';
  const harness = await startConsoleE2eHarness({
    itemBody: `![shot](${imageUrl})`,
    mediaResponse: {
      body: ONE_PIXEL_PNG,
      contentType: 'image/png',
    },
    mediaFailure: { status: 404, failures: Number.POSITIVE_INFINITY },
  });
  try {
    await page.goto(harness.appUrl);
    await waitForServiceWorkerControl(page);
    await page.clock.install();
    await expect(page.locator('.console-item-row')).toHaveCount(
      CONSOLE_E2E_TAB_ITEMS.prs.length,
    );
    await page
      .locator('.console-item-row', {
        hasText: CONSOLE_E2E_TAB_ITEMS.prs[0].title,
      })
      .click();
    await expandDescription(page);

    const frame = page.getByTestId('console-markdown-image-frame');
    await expect(frame).toHaveAttribute('data-status', 'loading');
    await expect(frame).not.toContainText('読み込み失敗');
    expect(harness.clientDiagnosticBodies()).toHaveLength(0);

    await expect
      .poll(async () => {
        await page.clock.runFor(1000);
        return frame.getAttribute('data-status');
      })
      .toBe('failed');
    await expect(frame).toContainText('読み込み失敗');
    expect(harness.mediaFetchCount()).toBeGreaterThanOrEqual(5);

    await expect
      .poll(async () => {
        await page.clock.runFor(1000);
        return harness
          .clientDiagnosticBodies()
          .filter((body) => body.includes('media_load_failed')).length;
      })
      .toBe(1);
    const report =
      harness
        .clientDiagnosticBodies()
        .find((body) => body.includes('media_load_failed')) ?? '';
    expect(report).toContain('not_found');
  } finally {
    await harness.stop();
  }
});
