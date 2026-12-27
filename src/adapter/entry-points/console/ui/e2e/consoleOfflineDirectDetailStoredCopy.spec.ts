import { expect, test } from '@playwright/test';
import {
  CONSOLE_E2E_TAB_ITEMS,
  type ConsoleE2eHarness,
  startConsoleE2eHarness,
} from './consoleTestHarness';

test('an item detail stored locally remains visible on offline direct navigation and reload', async ({
  page,
  context,
}) => {
  const harness: ConsoleE2eHarness = await startConsoleE2eHarness();
  try {
    await page.goto(harness.appUrl);
    await expect(page.locator('.console-item-row')).not.toHaveCount(0);
    await page.waitForFunction(
      async () => {
        const registration = await navigator.serviceWorker.ready;
        return (
          registration.active !== null &&
          navigator.serviceWorker.controller !== null &&
          (await caches.match('/')) !== undefined
        );
      },
      { timeout: 10_000 },
    );

    const itemKey = CONSOLE_E2E_TAB_ITEMS.prs[0].projectItemId;
    const directDetailUrl = `${harness.appUrl}#item/${encodeURIComponent(itemKey)}`;
    await context.setOffline(true);

    await page.goto(directDetailUrl);
    await expect(page.locator('.console-comment').first()).toBeVisible();

    await page.reload();
    await expect(page.locator('.console-comment').first()).toBeVisible();
  } finally {
    await context.setOffline(false);
    await harness.stop();
  }
});
