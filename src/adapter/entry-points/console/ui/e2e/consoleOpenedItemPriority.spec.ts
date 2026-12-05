import { devices, expect, test } from '@playwright/test';
import { startConsoleE2eHarness } from './consoleTestHarness';

const DETAIL_VISIBLE_BUDGET_MS = 2000;
const MOBILE_LATENCY_MS = 150;
const MOBILE_THROUGHPUT_BYTES_PER_SECOND = 187500;
const OPENED_ITEM_TITLE = 'Priority issue 40';

test.use({ ...devices['Pixel 7'] });

test('shows the opened item description and comments before 76 background summaries finish', async ({
  page,
}) => {
  const harness = await startConsoleE2eHarness({
    openedItemPriorityLoad: {
      itemCount: 76,
      commentDelayMs: 300,
      bodyDelayMs: 300,
      imagesPerItem: 3,
      imageDelayMs: 800,
    },
  });
  try {
    const inFlightComments = new Set<string>();
    page.on('request', (request) => {
      if (new URL(request.url()).pathname === '/api/comments') {
        inFlightComments.add(request.url());
      }
    });
    const forgetComment = (request: { url: () => string }): void => {
      inFlightComments.delete(request.url());
    };
    page.on('requestfinished', forgetComment);
    page.on('requestfailed', forgetComment);
    const cdpSession = await page.context().newCDPSession(page);
    await cdpSession.send('Network.emulateNetworkConditions', {
      offline: false,
      latency: MOBILE_LATENCY_MS,
      downloadThroughput: MOBILE_THROUGHPUT_BYTES_PER_SECOND,
      uploadThroughput: MOBILE_THROUGHPUT_BYTES_PER_SECOND,
    });
    await page.goto(harness.appUrl);
    const rows = page.locator('.console-item-row');
    await expect(rows).toHaveCount(76);
    const openedRow = rows.filter({ hasText: OPENED_ITEM_TITLE });
    await expect(openedRow).toContainText(OPENED_ITEM_TITLE);
    await expect
      .poll(() => inFlightComments.size, { timeout: 20_000, intervals: [20] })
      .toBeGreaterThan(0);

    const openedAt = Date.now();
    await openedRow.click();
    const detail = page.locator('.console-detail');
    await detail
      .locator('.console-panel-toggle', { hasText: 'Description' })
      .click();
    try {
      await expect(
        detail.getByText('Description line 1 of the fixture body.'),
      ).toBeVisible({ timeout: DETAIL_VISIBLE_BUDGET_MS });
      await expect(
        detail.getByText('Console E2E fixture comment 4039.'),
      ).toBeVisible({ timeout: DETAIL_VISIBLE_BUDGET_MS });
    } finally {
      const elapsedMs = Date.now() - openedAt;
      console.log(`opened item detail visible after ${elapsedMs} ms`);
      expect(elapsedMs).toBeLessThan(DETAIL_VISIBLE_BUDGET_MS);
    }

    await expect
      .poll(
        () => rows.filter({ hasText: /Console E2E fixture comment/ }).count(),
        {
          timeout: 120_000,
          intervals: [100],
        },
      )
      .toBe(76);
  } finally {
    await harness.stop();
  }
});
