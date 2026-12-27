import { type BrowserContext, expect, type Page, test } from '@playwright/test';
import {
  type ConsoleE2eHarness,
  startConsoleE2eHarness,
} from './consoleTestHarness';

const SAVED_BOARD_ITEM_TITLE = 'Add telemetry to the TDPM cost dashboard';
const FURTHER_COMMENT_BODY = 'written after reloading while offline';
const ITEM_TITLE =
  'Resolve the shared GitHub token rate-limit exhaustion blocker';

const readPersistedSubmits = (page: Page): Promise<unknown[]> =>
  page.evaluate(
    () =>
      new Promise<unknown[]>((resolve, reject) => {
        const open = indexedDB.open('console-submit-queue', 1);
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const request = db
            .transaction('submits', 'readonly')
            .objectStore('submits')
            .getAll();
          request.onsuccess = () => {
            db.close();
            resolve(request.result);
          };
          request.onerror = () => reject(request.error);
        };
      }),
  );

const waitForServiceWorkerControl = (page: Page) =>
  page.waitForFunction(async () => {
    const registration = await navigator.serviceWorker.ready;
    return (
      registration.active !== null &&
      navigator.serviceWorker.controller !== null
    );
  });

const closeTheSubmitQueueConnectionSoon = `
  const originalOpen = IDBFactory.prototype.open;
  let closedOnce = false;
  IDBFactory.prototype.open = function (...args) {
    const request = originalOpen.apply(this, args);
    request.addEventListener('success', () => {
      const db = request.result;
      if (closedOnce || db.name !== 'console-submit-queue') return;
      closedOnce = true;
      setTimeout(() => { try { db.close(); } catch (e) {} }, 300);
    });
    return request;
  };
`;

test.describe('console offline submit is queued until the server confirms it', () => {
  let harness: ConsoleE2eHarness;

  test.beforeEach(async () => {
    harness = await startConsoleE2eHarness();
  });

  test.afterEach(async ({ page }) => {
    await page.unrouteAll({ behavior: 'wait' });
    harness.restoreNetwork();
    await harness.stop();
  });

  const openItemAndPressOkCloseOffline = async (
    page: Page,
    context: BrowserContext,
  ): Promise<void> => {
    await page.clock.install({ time: Date.now() });
    await page.goto(harness.appRootUrl);
    await waitForServiceWorkerControl(page);
    await page.locator('.console-tab', { hasText: 'Workflow Blocker' }).click();
    await page.locator('.console-item-row', { hasText: ITEM_TITLE }).click();
    await context.setOffline(true);
    harness.cutNetwork();
    await page
      .getByRole('button', { name: 'Confirmed & Close', exact: true })
      .click();
    await expect
      .poll(async () => (await readPersistedSubmits(page)).length)
      .toBeGreaterThan(0);
    await page.clock.runFor(6_000);
  };

  const expectQueuedAndNotSent = async (page: Page): Promise<void> => {
    expect((await readPersistedSubmits(page)).length).toBeGreaterThan(0);
    expect(harness.closeIssueCalls).toHaveLength(0);
    expect(harness.commentCalls).toHaveLength(0);
  };

  const expectNoCommentRequestDropped = (): void => {
    expect(
      harness.droppedRequests.filter(
        (request) =>
          request.method === 'POST' && request.url.includes('/api/comment'),
      ),
    ).toHaveLength(0);
  };

  const reconnect = async (
    page: Page,
    context: BrowserContext,
  ): Promise<void> => {
    harness.restoreNetwork();
    await context.setOffline(false);
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await page.clock.resume();
  };

  const expectSentExactlyOnceAndDrained = async (page: Page): Promise<void> => {
    await expect.poll(() => harness.closeIssueCalls.length).toBe(1);
    await expect
      .poll(async () => (await readPersistedSubmits(page)).length)
      .toBe(0);
    await page.waitForTimeout(3_000);
    expect(harness.closeIssueCalls).toHaveLength(1);
    expect(
      harness.commentCalls.filter((call) => call.body.startsWith('confirmed')),
    ).toHaveLength(1);
  };

  test('keeps a Confirmed & Close press offline queued across a reload while offline and sends it once after reconnecting', async ({
    page,
    context,
  }) => {
    await openItemAndPressOkCloseOffline(page, context);
    await expectQueuedAndNotSent(page);
    expectNoCommentRequestDropped();

    await page.reload();
    await expectQueuedAndNotSent(page);

    await page.locator('.console-tab', { hasText: 'Queued' }).click();
    const savedBoardRow = page.locator('.console-item-row', {
      hasText: SAVED_BOARD_ITEM_TITLE,
    });
    await expect(savedBoardRow).toBeVisible();
    await savedBoardRow.click();
    const queuedBefore = (await readPersistedSubmits(page)).length;
    await page.locator('.console-composer-input').fill(FURTHER_COMMENT_BODY);
    await page.getByRole('button', { name: 'Comment', exact: true }).click();
    await expect
      .poll(async () => (await readPersistedSubmits(page)).length)
      .toBeGreaterThan(queuedBefore);
    expect(harness.commentCalls).toHaveLength(0);

    await reconnect(page, context);
    await expectSentExactlyOnceAndDrained(page);
    expect(
      harness.commentCalls.filter((call) =>
        call.body.includes(FURTHER_COMMENT_BODY),
      ),
    ).toHaveLength(1);
  });

  test('keeps a pagehide submit offline queued across a reload and sends it once after reconnecting', async ({
    page,
    context,
  }) => {
    await page.addInitScript(() => {
      const realFetch = window.fetch.bind(window);
      window.fetch = (input, init) => {
        const requestUrl =
          typeof input === 'string'
            ? input
            : input instanceof URL
              ? input.href
              : input.url;
        if (
          sessionStorage.getItem('held') === null &&
          !navigator.onLine &&
          init?.method === 'POST' &&
          requestUrl.includes('/api/comment')
        ) {
          sessionStorage.setItem('held', '1');
          window.addEventListener('pagehide', () => {
            for (let attempt = 0; attempt < 100; attempt += 1) {
              void realFetch(input, { ...init, signal: null }).catch(
                () => undefined,
              );
            }
          });
          return Promise.reject(new TypeError('Failed to fetch'));
        }
        return realFetch(input, init);
      };
    });

    await openItemAndPressOkCloseOffline(page, context);
    await expectQueuedAndNotSent(page);

    await page.reload();
    await expectQueuedAndNotSent(page);
    await expect
      .poll(
        () =>
          harness.droppedRequests.filter(
            (request) =>
              request.method === 'POST' && request.url.includes('/api/comment'),
          ).length,
      )
      .toBeGreaterThan(0);

    await reconnect(page, context);
    await expectSentExactlyOnceAndDrained(page);
  });

  test('keeps a Confirmed & Close press offline queued through a long offline period and sends it once after reconnecting', async ({
    page,
    context,
  }) => {
    await openItemAndPressOkCloseOffline(page, context);
    await page.clock.runFor(30 * 60 * 1000);
    await expectQueuedAndNotSent(page);
    expectNoCommentRequestDropped();

    await reconnect(page, context);
    await expectSentExactlyOnceAndDrained(page);
  });

  test('keeps a Confirmed & Close press offline queued when the IndexedDB connection was closed by the browser and sends it once after reconnecting', async ({
    page,
    context,
  }) => {
    await page.addInitScript(closeTheSubmitQueueConnectionSoon);
    await openItemAndPressOkCloseOffline(page, context);
    await expectQueuedAndNotSent(page);
    expectNoCommentRequestDropped();

    await reconnect(page, context);
    await expectSentExactlyOnceAndDrained(page);
  });
});
