import { expect, type Page, test } from '@playwright/test';
import {
  type ConsoleE2eHarness,
  startConsoleE2eHarness,
} from './consoleTestHarness';

const SKEWED_SERVER_VERSION = '9.9.9-e2e-skew';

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

test('a page whose API responses report a different console version is not reloaded while visible, and reloads once hidden', async ({
  page,
}) => {
  const harness: ConsoleE2eHarness = await startConsoleE2eHarness();
  try {
    await page.route('**/api/**', async (route) => {
      const response = await route.fetch();
      await route.fulfill({
        response,
        headers: {
          ...response.headers(),
          'x-tdpm-console-version': SKEWED_SERVER_VERSION,
        },
      });
    });

    await installControllableVisibility(page);
    await page.goto(harness.appUrl);
    await expect(page.locator('.console-tab')).not.toHaveCount(0);
    await page.evaluate(() => {
      (window as unknown as { __noReloadMarker: number }).__noReloadMarker = 1;
    });

    await page.waitForTimeout(1_000);
    expect(await readNoReloadMarker(page)).toBe(1);

    const reloaded = page.waitForEvent('load', { timeout: 10_000 });
    await setPageVisibility(page, 'hidden');
    await reloaded;
    expect(await readNoReloadMarker(page)).toBeNull();
  } finally {
    await harness.stop();
  }
});
