import { expect, test } from '@playwright/test';
import { startConsoleE2eHarness } from './consoleTestHarness';

const FIXTURE_ITEM_TITLE =
  'Serve the committed console UI bundle from serveConsole';

test('the active tab list renders from the lists response', async ({
  page,
}) => {
  const harness = await startConsoleE2eHarness();
  try {
    await page.goto(harness.appUrl);
    await page.locator('.console-tab', { hasText: 'Awaiting Owner' }).click();
    await expect(
      page.locator('.console-item-row', { hasText: FIXTURE_ITEM_TITLE }),
    ).toBeVisible({ timeout: 5000 });
  } finally {
    await harness.stop();
  }
});

test('the queued tab list renders from the lists response', async ({
  page,
}) => {
  const harness = await startConsoleE2eHarness();
  const QUEUED_ITEM_TITLE = 'Add telemetry to the TDPM cost dashboard';
  try {
    await page.goto(harness.appUrl.replace('/prs?', '/queued?'));
    await expect(page.getByText(QUEUED_ITEM_TITLE)).toBeVisible({
      timeout: 5000,
    });
  } finally {
    await harness.stop();
  }
});
