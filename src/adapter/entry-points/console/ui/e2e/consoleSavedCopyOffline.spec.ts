import { expect, type Page, test } from '@playwright/test';
import {
  CONSOLE_E2E_TAB_ITEMS,
  type ConsoleE2eHarness,
  startConsoleE2eHarness,
} from './consoleTestHarness';

const ITEM_TITLE = CONSOLE_E2E_TAB_ITEMS.prs[0].title;
const ITEM_BODY_ROUTE = '**/api/itembody*';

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

const openItemDetail = async (page: Page, harness: ConsoleE2eHarness) => {
  await page.goto(harness.appUrl);
  await page.locator('.console-item-row', { hasText: ITEM_TITLE }).click();
  await expect(page.locator('.console-detail-body')).toBeVisible();
};

const offlineBar = (page: Page) =>
  page.locator('.console-offline-bar', { hasText: 'Offline' });
const unexpectedSavedCopyText = (page: Page) =>
  page.getByText('Saved copy shown for', { exact: false });
const failedLoadText = (page: Page) =>
  page.getByText('Failed to load', { exact: false });

test('reloading the item detail while offline shows the offline bar and no saved-copy red text', async ({
  page,
}) => {
  const harness = await startConsoleE2eHarness();
  try {
    await openItemDetail(page, harness);
    await waitForServiceWorkerControl(page);
    await page.context().setOffline(true);
    await page.reload();

    await expect(offlineBar(page)).toBeVisible({ timeout: 5_000 });
    await expect(unexpectedSavedCopyText(page)).toHaveCount(0);
    await expect(failedLoadText(page)).toHaveCount(0);
    if (process.env.SAVED_COPY_SHOT_DIR !== undefined) {
      await page.screenshot({
        path: `${process.env.SAVED_COPY_SHOT_DIR}/t1-reload-offline.png`,
      });
    }
  } finally {
    await page.context().setOffline(false);
    await harness.stop();
  }
});

test('going offline on an open item detail shows the offline bar and no red text', async ({
  page,
}) => {
  const harness = await startConsoleE2eHarness();
  try {
    await openItemDetail(page, harness);
    harness.cutNetwork();
    await page.context().setOffline(true);
    await expect(offlineBar(page)).toBeVisible({ timeout: 5_000 });
    await expect(unexpectedSavedCopyText(page)).toHaveCount(0);
    await expect(failedLoadText(page)).toHaveCount(0);
  } finally {
    harness.restoreNetwork();
    await page.context().setOffline(false);
    await harness.stop();
  }
});

test('online with the server reachable, a genuine item fetch failure shows the failed placeholder', async ({
  page,
}) => {
  const harness = await startConsoleE2eHarness();
  try {
    await page.route(ITEM_BODY_ROUTE, (route) =>
      route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: '{"error":"fixture failure"}',
      }),
    );
    await openItemDetail(page, harness);
    const failedPlaceholder = page.locator('.console-detail-body-notloaded');
    await expect(failedPlaceholder).toHaveText('Not loaded. Fetch failed.');
    await expect(failedPlaceholder).toHaveAttribute('title', 'fixture failure');
    await expect(offlineBar(page)).toHaveCount(0);
    if (process.env.SAVED_COPY_SHOT_DIR !== undefined) {
      await page.screenshot({
        path: `${process.env.SAVED_COPY_SHOT_DIR}/t3-genuine-failure.png`,
      });
    }
  } finally {
    await page.unroute(ITEM_BODY_ROUTE);
    await harness.stop();
  }
});

test('coming back online clears the offline bar and the detail loads normally', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const harness = await startConsoleE2eHarness();
  try {
    await openItemDetail(page, harness);
    await waitForServiceWorkerControl(page);
    await page.context().setOffline(true);
    await page.reload();
    await expect(offlineBar(page)).toBeVisible({ timeout: 5_000 });

    await page.context().setOffline(false);
    await expect(page.locator('.console-offline-bar')).toHaveCount(0, {
      timeout: 90_000,
    });
    await expect(page.locator('.console-detail-title-text')).toBeVisible();
    await expect(unexpectedSavedCopyText(page)).toHaveCount(0);
    await expect(failedLoadText(page)).toHaveCount(0);
  } finally {
    await page.context().setOffline(false);
    await harness.stop();
  }
});
