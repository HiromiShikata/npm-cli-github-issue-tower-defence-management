import { devices, expect, test } from '@playwright/test';
import { startConsoleE2eHarness } from './consoleTestHarness';

const OPENED_ITEM_TITLE = 'Background prefetch load item 30';
const DETAIL_VISIBLE_BUDGET_MS = 2000;
const MOBILE_LATENCY_MS = 150;
const MOBILE_DOWNLOAD_BYTES_PER_SECOND = 200 * 1024;
const MOBILE_UPLOAD_BYTES_PER_SECOND = 100 * 1024;
const BACKGROUND_IMAGE_REQUESTS_IN_FLIGHT = 1;
const BACKGROUND_DETAIL_REQUESTS_IN_FLIGHT = 1;

test.use({ ...devices['Pixel 7'] });

test('the opened item description and comments appear within 2 seconds while background prefetch is active', async ({
  page,
}) => {
  const harness = await startConsoleE2eHarness({
    backgroundPrefetchLoad: {
      itemCount: 30,
      imagesPerItem: 3,
      imageDelayMs: 4000,
      detailDelayMs: 700,
    },
  });
  try {
    const inFlightApiRequests = new Set<string>();
    page.on('request', (request) => {
      if (request.url().includes('/api/')) {
        inFlightApiRequests.add(request.url());
      }
    });
    const forgetApiRequest = (request: { url: () => string }): void => {
      inFlightApiRequests.delete(request.url());
    };
    page.on('requestfinished', forgetApiRequest);
    page.on('requestfailed', forgetApiRequest);
    const inFlightCount = (pathPrefix: string): number =>
      Array.from(inFlightApiRequests).filter((url) =>
        new URL(url).pathname.startsWith(pathPrefix),
      ).length;
    const cdpSession = await page.context().newCDPSession(page);
    await cdpSession.send('Network.emulateNetworkConditions', {
      offline: false,
      latency: MOBILE_LATENCY_MS,
      downloadThroughput: MOBILE_DOWNLOAD_BYTES_PER_SECOND,
      uploadThroughput: MOBILE_UPLOAD_BYTES_PER_SECOND,
    });
    await page.goto(harness.appUrl);
    await page.locator('.console-tab', { hasText: 'Workflow Blocker' }).click();
    const openedRow = page.locator('.console-item-row', {
      hasText: OPENED_ITEM_TITLE,
    });
    await expect(openedRow).toBeVisible();
    await expect
      .poll(
        () =>
          inFlightCount('/api/img') >= BACKGROUND_IMAGE_REQUESTS_IN_FLIGHT &&
          inFlightCount('/api/itembody') + inFlightCount('/api/comments') >=
            BACKGROUND_DETAIL_REQUESTS_IN_FLIGHT,
        { timeout: 20_000, intervals: [20] },
      )
      .toBe(true);
    const openedAt = Date.now();
    await openedRow.click();
    await expect(page.getByText('Load comment text.')).toBeVisible({
      timeout: DETAIL_VISIBLE_BUDGET_MS,
    });
    await page
      .locator('.console-panel-toggle', { hasText: 'Description' })
      .click();
    await expect(
      page.getByText('Description line 1 of the fixture body.'),
    ).toBeVisible({ timeout: DETAIL_VISIBLE_BUDGET_MS });
    const elapsedMs = Date.now() - openedAt;
    console.log(`detail visible after ${elapsedMs} ms`);
    expect(elapsedMs).toBeLessThan(DETAIL_VISIBLE_BUDGET_MS);
  } finally {
    await harness.stop();
  }
});
