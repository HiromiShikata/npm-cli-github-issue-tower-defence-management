import { expect, type Page, test } from '@playwright/test';
import {
  type ConsoleE2eHarness,
  startConsoleE2eHarness,
} from './consoleTestHarness';

const SKEWED_SERVER_VERSION = '9.9.9-e2e-skew';
const ITEM_TITLE =
  'Resolve the shared GitHub token rate-limit exhaustion blocker';
const UNSENT_COMMENT = 'comment typed before the version reload';

const routeApiWithSkewedVersion = (page: Page) =>
  page.route('**/api/**', async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      headers: {
        ...response.headers(),
        'x-tdpm-console-version': SKEWED_SERVER_VERSION,
      },
    });
  });

const readNoReloadMarker = (page: Page): Promise<number | null> =>
  page.evaluate(
    () =>
      (window as unknown as { __noReloadMarker?: number }).__noReloadMarker ??
      null,
  );

const installControllableVisibility = (page: Page) =>
  page.addInitScript(() => {
    let state: DocumentVisibilityState = 'visible';
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => state,
    });
    (
      window as unknown as { __setPageVisibility: (next: string) => void }
    ).__setPageVisibility = (next: string) => {
      state = next as DocumentVisibilityState;
      document.dispatchEvent(new Event('visibilitychange'));
    };
  });

const setPageVisibility = (page: Page, state: 'visible' | 'hidden') =>
  page.evaluate((nextState) => {
    setTimeout(() => {
      (
        window as unknown as { __setPageVisibility: (next: string) => void }
      ).__setPageVisibility(nextState);
    }, 0);
  }, state);

const tabByLabel = (page: Page, label: string) =>
  page.locator('.console-tab', { hasText: label });

const itemRowByText = (page: Page, text: string) =>
  page.locator('.console-item-row', { hasText: text });

const openFixtureItem = async (page: Page, harness: ConsoleE2eHarness) => {
  await page.goto(harness.appRootUrl);
  await page.locator('.console-tab', { hasText: 'Workflow Blocker' }).click();
  await page.locator('.console-item-row', { hasText: ITEM_TITLE }).click();
};

test('a page whose API responses report a different console version is not reloaded while visible, and reloads once hidden', async ({
  page,
}) => {
  const harness: ConsoleE2eHarness = await startConsoleE2eHarness();
  try {
    await routeApiWithSkewedVersion(page);
    await installControllableVisibility(page);
    await page.goto(harness.appUrl);
    await expect(page.locator('.console-tab')).not.toHaveCount(0);
    await tabByLabel(page, 'Awaiting Owner').click();
    await itemRowByText(
      page,
      'Serve the committed console UI bundle from serveConsole',
    ).click();
    const commentInput = page.locator('.console-composer-input');
    await expect(commentInput).toBeVisible();
    await commentInput.fill('draft that must survive the hidden-page reload');
    await page.evaluate(() => {
      (window as unknown as { __noReloadMarker: number }).__noReloadMarker = 1;
    });

    await page.waitForLoadState('networkidle');
    expect(await readNoReloadMarker(page)).toBe(1);

    const reloaded = page.waitForEvent('load', { timeout: 10_000 });
    await setPageVisibility(page, 'hidden');
    await reloaded;
    expect(await readNoReloadMarker(page)).toBeNull();
    await page.waitForLoadState('networkidle');
    await tabByLabel(page, 'Awaiting Owner').click();
    await itemRowByText(
      page,
      'Serve the committed console UI bundle from serveConsole',
    ).click();
    await expect(page.locator('.console-composer-input')).toHaveValue(
      'draft that must survive the hidden-page reload',
    );
  } finally {
    await page.unrouteAll({ behavior: 'wait' });
    await harness.stop();
  }
});

test('a comment typed in the item composer is shown again in that composer after a version reload', async ({
  page,
}) => {
  const harness: ConsoleE2eHarness = await startConsoleE2eHarness();
  try {
    await routeApiWithSkewedVersion(page);
    await installControllableVisibility(page);
    await openFixtureItem(page, harness);
    await page.locator('.console-composer-input').fill(UNSENT_COMMENT);

    const reloaded = page.waitForEvent('load', { timeout: 10_000 });
    await setPageVisibility(page, 'hidden');
    await reloaded;

    await openFixtureItem(page, harness);
    await expect(page.locator('.console-composer-input')).toHaveValue(
      UNSENT_COMMENT,
    );
  } finally {
    await page.unrouteAll({ behavior: 'wait' });
    await harness.stop();
  }
});
