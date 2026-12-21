import { devices, expect, type Page, test } from '@playwright/test';
import {
  CONSOLE_E2E_PJCODE,
  type ConsoleE2eHarness,
  startConsoleE2eHarness,
} from './consoleTestHarness';

const DETAIL_VISIBLE_BUDGET_MS = 2000;
const FOREGROUND_RENDER_GRACE_MS = 1000;
const SLOW_BACKGROUND_DELAY_MS = 3000;
const OPENED_ROW_TEXT =
  'Serve the committed console UI bundle from serveConsole';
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

const isDetailApiRequest = (url: string): boolean =>
  DETAIL_API_PATHS.includes(new URL(url).pathname);

test('opening an item whose local copy exists shows its comments within 2 seconds while every detail request stalls', async ({
  page,
}) => {
  const harness: ConsoleE2eHarness = await startConsoleE2eHarness();
  try {
    await page.goto(harness.appUrl);
    await waitForServiceWorkerControl(page);
    await expect
      .poll(() =>
        page.evaluate(async () => {
          const cache = await caches.open('console-api-v1');
          const keys = await cache.keys();
          return keys.filter((request) => request.url.includes('/api/comments'))
            .length;
        }),
      )
      .toBeGreaterThan(0);

    const stalledPage = await page.context().newPage();
    await stalledPage.route('**/api/**', (route) => {
      if (isDetailApiRequest(route.request().url())) {
        return;
      }
      return route.continue();
    });
    await stalledPage.goto(
      `${harness.baseUrl}/projects/${CONSOLE_E2E_PJCODE}/prs`,
    );
    const row = stalledPage.locator('.console-item-row', {
      hasText: OPENED_ROW_TEXT,
    });
    await expect(row).toBeVisible();

    const openedAt = Date.now();
    await row.click();
    await expect(stalledPage.locator('.console-comment').first()).toBeVisible({
      timeout: DETAIL_VISIBLE_BUDGET_MS,
    });
    const visibleAfterMs = Date.now() - openedAt;

    expect(visibleAfterMs).toBeLessThan(DETAIL_VISIBLE_BUDGET_MS);
    await expect(stalledPage.locator('.console-comment-loading')).toHaveCount(
      0,
    );
    await expect(stalledPage.locator('.console-pr-body-loading')).toHaveCount(
      0,
    );
  } finally {
    await harness.stop();
  }
});

test('opening an item with no local copy over a stalled network stops showing Loading and retries instead of waiting forever', async ({
  page,
}) => {
  test.setTimeout(120_000);
  const harness: ConsoleE2eHarness = await startConsoleE2eHarness();
  try {
    const detailRequestTimes: number[] = [];
    await page.route('**/api/**', (route) => {
      if (isDetailApiRequest(route.request().url())) {
        detailRequestTimes.push(Date.now());
        return;
      }
      return route.continue();
    });
    await page.goto(harness.appUrl);
    const row = page.locator('.console-item-row', { hasText: OPENED_ROW_TEXT });
    await expect(row).toBeVisible();
    await row.click();

    await expect(page.locator('.console-comment-loading')).toBeVisible();
    await expect(page.locator('.console-comment-loading')).toHaveCount(0, {
      timeout: 40_000,
    });
    await expect(page.locator('.console-comment-notloaded')).toBeVisible();
    await expect
      .poll(() => detailRequestTimes.length, { timeout: 60_000 })
      .toBeGreaterThan(2);
  } finally {
    await harness.stop();
  }
});

test('no background detail request starts while the opened item read is pending', async ({
  page,
}) => {
  const harness: ConsoleE2eHarness = await startConsoleE2eHarness();
  try {
    const openedItemUrlSuffix = '/pull/867';
    await page.route('**/api/**', async (route) => {
      const requestUrl = route.request().url();
      if (!isDetailApiRequest(requestUrl)) {
        await route.continue();
        return;
      }
      const itemUrl = new URL(requestUrl).searchParams.get('url') ?? '';
      if (itemUrl.endsWith(openedItemUrlSuffix)) {
        return;
      }
      await new Promise((resolve) =>
        setTimeout(resolve, SLOW_BACKGROUND_DELAY_MS),
      );
      await route.continue().catch(() => undefined);
    });
    await page.goto(harness.appUrl);
    const row = page.locator('.console-item-row', { hasText: OPENED_ROW_TEXT });
    await expect(row).toBeVisible();

    const clickedAtPageTime = await page.evaluate(() => performance.now());
    await row.click();
    await page.waitForTimeout(5000);

    const detailRequestsStartedAfterClick = await page.evaluate(
      ({ clickedAt, graceMs, detailPaths, openedSuffix }) =>
        performance
          .getEntriesByType('resource')
          .filter((entry) => entry.startTime > clickedAt + graceMs)
          .map((entry) => new URL(entry.name))
          .filter(
            (url) =>
              detailPaths.includes(url.pathname) &&
              !(url.searchParams.get('url') ?? '').endsWith(openedSuffix),
          )
          .map((url) => url.pathname + url.search),
      {
        clickedAt: clickedAtPageTime,
        graceMs: FOREGROUND_RENDER_GRACE_MS,
        detailPaths: DETAIL_API_PATHS,
        openedSuffix: openedItemUrlSuffix,
      },
    );

    expect(detailRequestsStartedAfterClick).toEqual([]);
  } finally {
    await harness.stop();
  }
});
