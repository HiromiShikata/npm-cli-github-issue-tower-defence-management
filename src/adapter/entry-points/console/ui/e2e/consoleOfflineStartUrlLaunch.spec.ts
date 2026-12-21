import { expect, test } from '@playwright/test';
import {
  CONSOLE_E2E_PJCODE,
  startConsoleE2eHarness,
} from './consoleTestHarness';

const ITEM_TITLE =
  'Resolve the shared GitHub token rate-limit exhaustion blocker';

test('opening the start URL online shows the last opened project list', async ({
  page,
}) => {
  const harness = await startConsoleE2eHarness();
  try {
    await page.goto(harness.appRootUrl);
    await page.locator('.console-tab', { hasText: 'Workflow Blocker' }).click();
    await expect(
      page.locator('.console-item-row', { hasText: ITEM_TITLE }),
    ).toBeVisible();
    await expect(page.locator('.console-tab-pjname-button')).toContainText(
      CONSOLE_E2E_PJCODE,
    );
  } finally {
    await harness.stop();
  }
});

test('opening the start URL offline shows the last opened project list', async ({
  page,
  context,
}) => {
  const harness = await startConsoleE2eHarness();
  try {
    await page.goto(harness.appRootUrl);
    await page.locator('.console-tab', { hasText: 'Workflow Blocker' }).click();
    await expect(
      page.locator('.console-item-row', { hasText: ITEM_TITLE }),
    ).toBeVisible();
    await context.setOffline(true);
    const offlinePage = await context.newPage();
    await offlinePage.goto(`${harness.baseUrl}/`);

    await expect(
      offlinePage.locator('.console-item-row', { hasText: ITEM_TITLE }),
    ).toBeVisible();
    await expect(
      offlinePage.getByText('Failed to load list', { exact: false }),
    ).toHaveCount(0);
  } finally {
    await context.setOffline(false);
    await harness.stop();
  }
});

test('opening the bare start URL online shows the last opened project list', async ({
  page,
}) => {
  const harness = await startConsoleE2eHarness();
  try {
    await page.goto(harness.appRootUrl);
    await page.locator('.console-tab', { hasText: 'Workflow Blocker' }).click();
    await expect(
      page.locator('.console-item-row', { hasText: ITEM_TITLE }),
    ).toBeVisible();

    const launchedPage = await page.context().newPage();
    await launchedPage.goto(`${harness.baseUrl}/`);

    await expect(
      launchedPage.locator('.console-tab-pjname-button'),
    ).toContainText(CONSOLE_E2E_PJCODE);
    await launchedPage
      .locator('.console-tab', { hasText: 'Workflow Blocker' })
      .click();
    await expect(
      launchedPage.locator('.console-item-row', { hasText: ITEM_TITLE }),
    ).toBeVisible();
    await expect(
      launchedPage.getByText('No project specified', { exact: false }),
    ).toHaveCount(0);
  } finally {
    await harness.stop();
  }
});
