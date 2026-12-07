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

const LOADING_TEXTS = ['Loading comments...', 'Loading description...'];

const installLoadingTextRecorder = (page: Page) =>
  page.addInitScript((loadingTexts: string[]) => {
    const recorded: {
      loadingTextSeen: boolean;
      clickedAtMs: number | null;
      commentShownAtMs: number | null;
    } = { loadingTextSeen: false, clickedAtMs: null, commentShownAtMs: null };
    Object.assign(window, { loadingTextRecorder: recorded });
    document.addEventListener(
      'click',
      () => {
        if (recorded.clickedAtMs === null) {
          recorded.clickedAtMs = performance.now();
        }
      },
      true,
    );
    const check = () => {
      const text = document.body?.innerText ?? '';
      if (loadingTexts.some((loadingText) => text.includes(loadingText))) {
        recorded.loadingTextSeen = true;
      }
    };
    new MutationObserver(() => {
      if (
        recorded.clickedAtMs !== null &&
        recorded.commentShownAtMs === null &&
        document.querySelector('.console-comment') !== null
      ) {
        recorded.commentShownAtMs = performance.now();
      }
    }).observe(document, { childList: true, subtree: true });
    new MutationObserver(check).observe(document, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
    });
    const onFrame = () => {
      check();
      requestAnimationFrame(onFrame);
    };
    requestAnimationFrame(onFrame);
  }, LOADING_TEXTS);

const stallDetailApiRequests = (page: Page) =>
  page.route('**/api/**', (route) => {
    if (DETAIL_API_PATHS.includes(new URL(route.request().url()).pathname)) {
      return;
    }
    return route.continue();
  });

test('opening an item whose comments are only in the stored copy never shows a loading text while the network stalls', async ({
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

    const freshPage = await page.context().newPage();
    await installLoadingTextRecorder(freshPage);
    await stallDetailApiRequests(freshPage);
    await freshPage.goto(harness.appUrl);
    const rows = freshPage.locator('.console-item-row');
    await expect(rows.first()).toBeVisible();

    await rows.first().click();
    await expect(freshPage.locator('.console-comment').first()).toBeVisible({
      timeout: 2000,
    });
    const recorded = await freshPage.evaluate(
      () =>
        (
          window as unknown as {
            loadingTextRecorder: {
              loadingTextSeen: boolean;
              clickedAtMs: number | null;
              commentShownAtMs: number | null;
            };
          }
        ).loadingTextRecorder,
    );
    expect(recorded.clickedAtMs).not.toBeNull();
    expect(recorded.commentShownAtMs).not.toBeNull();
    const visibleAfterMs =
      (recorded.commentShownAtMs ?? Number.NaN) -
      (recorded.clickedAtMs ?? Number.NaN);
    console.log(
      `stored-copy-comments-visible-after-open-ms: ${visibleAfterMs}`,
    );

    expect(visibleAfterMs).toBeLessThan(COMMENTS_VISIBLE_BUDGET_MS);
    expect(recorded.loadingTextSeen).toBe(false);
  } finally {
    await harness.stop();
  }
});

test('opening an item with no copy anywhere over a stalled network shows the loading comments text after 200 ms', async ({
  browser,
}) => {
  const harness: ConsoleE2eHarness = await startConsoleE2eHarness();
  const context = await browser.newContext({
    ...devices['Pixel 7'],
    serviceWorkers: 'block',
  });
  try {
    const page = await context.newPage();
    await stallDetailApiRequests(page);
    await page.goto(harness.appUrl);
    const rows = page.locator('.console-item-row');
    await expect(rows.first()).toBeVisible();

    await rows.first().click();
    await page.waitForTimeout(COMMENTS_VISIBLE_BUDGET_MS + 100);
    await expect(page.getByText('Loading comments...')).toBeVisible();
    await expect(page.locator('.console-comment')).toHaveCount(0);
  } finally {
    await context.close();
    await harness.stop();
  }
});
