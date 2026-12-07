import { devices, expect, type Page, test } from '@playwright/test';
import {
  type ConsoleE2eHarness,
  startConsoleE2eHarness,
} from './consoleTestHarness';

const COMMENTS_VISIBLE_BUDGET_MS = 200;
const COMMENTS_COVERAGE_BUDGET_MS = 30_000;
const DETAIL_API_PATHS = [
  '/api/itembody',
  '/api/comments',
  '/api/issuetitle',
  '/api/prfiles',
  '/api/prcommits',
  '/api/pullrequeststatus',
  '/api/relatedprs',
];

test.use({ ...devices['Pixel 7'] });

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

test('reopening an item whose comments are in memory shows them within 200 ms while every detail request stalls', async ({
  browser,
}) => {
  const harness: ConsoleE2eHarness = await startConsoleE2eHarness();
  const context = await browser.newContext({
    ...devices['Pixel 7'],
    serviceWorkers: 'block',
  });
  try {
    const page = await context.newPage();
    await page.goto(harness.appUrl);
    const rows = page.locator('.console-item-row');
    await expect(rows.first()).toBeVisible();
    const detail = page.locator('.console-detail');

    await rows.first().click();
    await expect(detail.locator('.console-comment').first()).toBeVisible();

    await page.locator('.console-tab', { hasText: 'Workflow Blocker' }).click();
    await page.locator('.console-tab', { hasText: 'Awaiting Owner' }).click();
    await expect(rows.first()).toBeVisible();

    await page.route('**/api/**', (route) => {
      if (DETAIL_API_PATHS.includes(new URL(route.request().url()).pathname)) {
        return;
      }
      return route.continue();
    });
    await page.evaluate(() => {
      const observed = { loadingTextSeen: false };
      Object.assign(window, { observedLoadingText: observed });
      new MutationObserver(() => {
        if (document.body.innerText.includes('Loading comments...')) {
          observed.loadingTextSeen = true;
        }
      }).observe(document.body, {
        childList: true,
        subtree: true,
        characterData: true,
      });
    });

    const openedAt = Date.now();
    await rows.first().click();
    await expect(detail.locator('.console-comment').first()).toBeVisible({
      timeout: 2000,
    });
    const visibleAfterMs = Date.now() - openedAt;
    console.log(`comments-visible-after-open-ms: ${visibleAfterMs}`);

    expect(visibleAfterMs).toBeLessThan(COMMENTS_VISIBLE_BUDGET_MS);
    const loadingTextSeen = await page.evaluate(
      () =>
        (
          window as unknown as {
            observedLoadingText: { loadingTextSeen: boolean };
          }
        ).observedLoadingText.loadingTextSeen,
    );
    expect(loadingTextSeen).toBe(false);
    await expect(page.getByText('Loading comments...')).toHaveCount(0);
  } finally {
    await context.close();
    await harness.stop();
  }
});

test('the prefetch stores the comments of every item of the tab in the Cache API within 30 seconds of the first list load', async ({
  page,
}) => {
  const harness: ConsoleE2eHarness = await startConsoleE2eHarness();
  try {
    const loadStartedAt = Date.now();
    await page.goto(harness.appUrl);
    await waitForServiceWorkerControl(page);
    const rows = page.locator('.console-item-row');
    await expect(rows.first()).toBeVisible();
    const itemCount = await rows.count();
    expect(itemCount).toBeGreaterThan(1);

    await expect
      .poll(
        () =>
          page.evaluate(async () => {
            const cache = await caches.open('console-api-v1');
            const keys = await cache.keys();
            return new Set(
              keys
                .filter((request) => request.url.includes('/api/comments'))
                .map((request) => request.url),
            ).size;
          }),
        { timeout: COMMENTS_COVERAGE_BUDGET_MS },
      )
      .toBeGreaterThanOrEqual(itemCount);
    const coveredAfterMs = Date.now() - loadStartedAt;
    console.log(`comments-covered-all-items-ms: ${coveredAfterMs}`);

    expect(coveredAfterMs).toBeLessThan(COMMENTS_COVERAGE_BUDGET_MS);
  } finally {
    await harness.stop();
  }
});
