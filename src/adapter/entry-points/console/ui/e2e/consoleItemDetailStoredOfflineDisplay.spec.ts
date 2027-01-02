import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import { writeConsoleItemDetailFiles } from '../../consoleItemDetailWriter';
import {
  CONSOLE_E2E_AWAITING_OWNER_PR_URL,
  CONSOLE_E2E_PJCODE,
  CONSOLE_E2E_TAB_ITEMS,
  CONSOLE_E2E_TOKEN,
  type ConsoleE2eHarness,
  startConsoleE2eHarness,
} from './consoleTestHarness';

/**
 * Proves that a task whose detail the board has delivered to the device is
 * shown with its description and comments, without a loading state, when the
 * network is cut and the task was never opened on this device.
 *
 * The detail files are produced by the real writer (writeConsoleItemDetailFiles)
 * reading the harness server's read endpoints, which serve the fake GitHub.
 * The device receives them through the app's own details sync, and the test
 * waits for that sync to store the record in IndexedDB before cutting the
 * network.
 */

const PROJECT_ITEM_ID = CONSOLE_E2E_TAB_ITEMS.prs[0].projectItemId;
const PR_TITLE = 'Serve the committed console UI bundle from serveConsole';
const STORED_BODY = 'Stored detail description for the never-opened task.';
const STORED_COMMENT = 'Stored detail comment for the never-opened task.';
const UPDATED_COMMENT = 'Comment added just before the task was opened.';
const SYNC_DATABASE_NAME = 'tdpm-console-sync';
const SCREENSHOT_DIR =
  process.env.CONSOLE_DETAIL_SCREENSHOT_DIR ??
  fs.mkdtempSync(path.join(os.tmpdir(), 'console-detail-screenshots-'));
const DETAIL_BODY = '.console-detail-body:visible';

const startHarnessWithStoredDetail = () =>
  startConsoleE2eHarness({
    itemBody: STORED_BODY,
    commentSync: {
      itemUrl: CONSOLE_E2E_AWAITING_OWNER_PR_URL,
      initialComments: [
        {
          id: 1,
          author: 'developer',
          body: STORED_COMMENT,
          createdAt: new Date('2026-06-17T06:12:40.000Z'),
        },
      ],
    },
  });

const startHarnessWithHeldStoredDetail = () =>
  startConsoleE2eHarness({
    holdAllResponses: true,
    itemBody: STORED_BODY,
    commentSync: {
      itemUrl: CONSOLE_E2E_AWAITING_OWNER_PR_URL,
      initialComments: [
        {
          id: 1,
          author: 'developer',
          body: STORED_COMMENT,
          createdAt: new Date('2026-06-17T06:12:40.000Z'),
        },
      ],
    },
  });

const waitForServiceWorkerControl = async (page: Page): Promise<void> => {
  await expect
    .poll(
      () =>
        page.evaluate(async () => {
          const registration = await navigator.serviceWorker.ready;
          return (
            registration.active !== null &&
            navigator.serviceWorker.controller !== null
          );
        }),
      { timeout: 0 },
    )
    .toBe(true);
};

/**
 * Starts the real detail writer (writeConsoleItemDetailFiles) against the harness
 * server's read endpoints, which serve the fake GitHub. The writer keeps running
 * in the background, as it does in the server, and the test waits for the files
 * it writes instead of awaiting the whole pass: in the harness, the fixture list
 * items carry no updatedAt, so the pass never reports that every item is current.
 */
const startRealDetailWriter = (harness: ConsoleE2eHarness): void => {
  writeConsoleItemDetailFiles({
    dataDirectory: harness.consoleDataOutputDir,
    pjcode: CONSOLE_E2E_PJCODE,
    read: async (endpointPath, url) => {
      const query = new URLSearchParams({ url, k: CONSOLE_E2E_TOKEN });
      const response = await fetch(
        `${harness.baseUrl}${endpointPath}?${query.toString()}`,
      );
      return {
        statusCode: response.status,
        body: await response.json().catch(() => null),
      };
    },
  }).catch((error: unknown) => {
    console.log('detail writer stopped', error);
  });
};

const detailFilePath = (harness: ConsoleE2eHarness): string =>
  path.join(
    harness.consoleDataOutputDir,
    CONSOLE_E2E_PJCODE,
    'prs',
    'detail',
    `${PROJECT_ITEM_ID}.json`,
  );

/** Waits until the writer has written the item detail file containing the given text. */
const waitForWrittenDetail = async (
  harness: ConsoleE2eHarness,
  text: string,
): Promise<void> => {
  await expect
    .poll(
      () =>
        fs.existsSync(detailFilePath(harness)) &&
        fs
          .readFileSync(detailFilePath(harness), 'utf8')
          .includes(STORED_BODY) &&
        fs.readFileSync(detailFilePath(harness), 'utf8').includes(text),
      { timeout: 10_000 },
    )
    .toBe(true);
};

/** Waits until the app's details sync has stored the item detail at or after minRevision. */
const waitForSyncedDetail = async (
  page: Page,
  projectItemId: string,
  minRevision: number,
): Promise<void> => {
  await expect
    .poll(
      () =>
        page.evaluate(
          async ({ pjcode, projectItemId, minRevision, databaseName }) => {
            const database = await new Promise<IDBDatabase>(
              (resolve, reject) => {
                const request = indexedDB.open(databaseName);
                request.onsuccess = () => resolve(request.result);
                request.onerror = () => reject(request.error);
              },
            );
            const record = await new Promise<{ revision: number } | undefined>(
              (resolve, reject) => {
                const transaction = database.transaction(
                  'projectDetails',
                  'readonly',
                );
                const request = transaction
                  .objectStore('projectDetails')
                  .get([pjcode, projectItemId]);
                request.onsuccess = () => resolve(request.result);
                request.onerror = () => reject(request.error);
              },
            );
            database.close();
            return record !== undefined && record.revision > minRevision;
          },
          {
            pjcode: CONSOLE_E2E_PJCODE,
            projectItemId,
            minRevision,
            databaseName: SYNC_DATABASE_NAME,
          },
        ),
      { timeout: 10_000 },
    )
    .toBe(true);
};

/** Waits until the device's own stored copy of the item detail contains the text. */
const waitForDeviceStoredDetailText = async (
  page: Page,
  text: string,
): Promise<void> => {
  await expect
    .poll(
      () =>
        page.evaluate(
          async ({ pjcode, projectItemId, databaseName, text }) => {
            const database = await new Promise<IDBDatabase>(
              (resolve, reject) => {
                const request = indexedDB.open(databaseName);
                request.onsuccess = () => resolve(request.result);
                request.onerror = () => reject(request.error);
              },
            );
            const record = await new Promise<{ detail: object } | undefined>(
              (resolve, reject) => {
                const transaction = database.transaction(
                  'projectDetails',
                  'readonly',
                );
                const request = transaction
                  .objectStore('projectDetails')
                  .get([pjcode, projectItemId]);
                request.onsuccess = () => resolve(request.result);
                request.onerror = () => reject(request.error);
              },
            );
            database.close();
            return (
              record !== undefined &&
              JSON.stringify(record.detail).includes(text)
            );
          },
          {
            pjcode: CONSOLE_E2E_PJCODE,
            projectItemId: PROJECT_ITEM_ID,
            databaseName: SYNC_DATABASE_NAME,
            text,
          },
        ),
      { timeout: 10_000 },
    )
    .toBe(true);
};

/** Reads the revision of the item detail the device itself has stored in IndexedDB. */
const readDeviceDetailRevision = (page: Page): Promise<number> =>
  page.evaluate(
    async ({ pjcode, projectItemId, databaseName }) => {
      const database = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open(databaseName);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      const record = await new Promise<{ revision: number } | undefined>(
        (resolve, reject) => {
          const transaction = database.transaction(
            'projectDetails',
            'readonly',
          );
          const request = transaction
            .objectStore('projectDetails')
            .get([pjcode, projectItemId]);
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => reject(request.error);
        },
      );
      database.close();
      return record?.revision ?? -1;
    },
    {
      pjcode: CONSOLE_E2E_PJCODE,
      projectItemId: PROJECT_ITEM_ID,
      databaseName: SYNC_DATABASE_NAME,
    },
  );

/** Asserts the never-opened task detail is shown with its text and no loading state. */
const expectDetailShownWithoutLoading = async (
  page: Page,
  expectedComment: string,
): Promise<void> => {
  const detail = page.locator(DETAIL_BODY);
  await expect(detail).toContainText(expectedComment);
  await expect(detail).not.toContainText('Loading comments...');
  const descriptionToggle = detail
    .getByRole('button', { name: 'Description' })
    .first();
  await expect(descriptionToggle).toHaveAttribute('aria-expanded', 'false');
  await descriptionToggle.click();
  await expect(descriptionToggle).toHaveAttribute('aria-expanded', 'true');
  await expect(detail).toContainText(STORED_BODY);
  await expect(detail).not.toContainText('Loading description...');
};

const installDetailTiming = (page: Page, expectedComment: string) =>
  page.addInitScript(
    ({ expectedComment: comment }) => {
      const timing = {
        startAt: performance.now(),
        shownAt: null as number | null,
      };
      Object.assign(window, { consoleDetailTiming: timing });
      const visibleDetailContainsExpectedComment = (): boolean => {
        for (const detail of document.querySelectorAll(
          '.console-detail-body',
        )) {
          const style = getComputedStyle(detail);
          const box = detail.getBoundingClientRect();
          if (
            style.visibility !== 'hidden' &&
            style.display !== 'none' &&
            box.width > 0 &&
            box.height > 0
          ) {
            const text = detail.textContent ?? '';
            if (
              text.includes(comment) &&
              !text.includes('Loading comments...') &&
              !text.includes('Loading description...')
            ) {
              return true;
            }
          }
        }
        return false;
      };
      const recordShown = (): void => {
        if (timing.shownAt === null && visibleDetailContainsExpectedComment()) {
          timing.shownAt = performance.now();
        }
      };
      document.addEventListener(
        'click',
        (event) => {
          const target = event.target;
          if (
            target instanceof Element &&
            target.closest('.console-item-row')
          ) {
            timing.startAt = performance.now();
          }
        },
        true,
      );
      new MutationObserver(recordShown).observe(document, {
        subtree: true,
        childList: true,
        characterData: true,
      });
      recordShown();
    },
    { expectedComment },
  );

const expectDetailTimingWithin200Ms = async (page: Page): Promise<void> => {
  const timing = await page.evaluate(
    () =>
      (
        window as unknown as Window & {
          consoleDetailTiming: { startAt: number; shownAt: number | null };
        }
      ).consoleDetailTiming,
  );
  expect(timing.shownAt).not.toBeNull();
  expect((timing.shownAt ?? Infinity) - timing.startAt).toBeLessThan(200);
};

test('a never-opened task from the Awaiting Owner tab shows stored description and comments offline', async ({
  page,
  context,
}) => {
  const harness = await startHarnessWithStoredDetail();
  try {
    startRealDetailWriter(harness);
    await waitForWrittenDetail(harness, STORED_COMMENT);
    await page.goto(harness.appUrl);
    await waitForServiceWorkerControl(page);
    await waitForSyncedDetail(page, PROJECT_ITEM_ID, -1);

    await context.setOffline(true);
    await page.locator('.console-tab', { hasText: 'Awaiting Owner' }).click();
    await page.locator('.console-item-row', { hasText: PR_TITLE }).click();

    await expectDetailShownWithoutLoading(page, STORED_COMMENT);
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, '1-awaiting-owner-offline-tab-click.png'),
    });
  } finally {
    await context.setOffline(false);
    await harness.stop();
  }
});

test('a never-opened task opened by direct URL shows stored description and comments offline', async ({
  page,
  context,
}) => {
  const harness = await startHarnessWithStoredDetail();
  try {
    startRealDetailWriter(harness);
    await waitForWrittenDetail(harness, STORED_COMMENT);
    await page.goto(harness.appUrl);
    await waitForServiceWorkerControl(page);
    await waitForSyncedDetail(page, PROJECT_ITEM_ID, -1);

    await context.setOffline(true);
    await page.goto(
      `${harness.appUrl}#item/${encodeURIComponent(PROJECT_ITEM_ID)}`,
    );

    await expectDetailShownWithoutLoading(page, STORED_COMMENT);
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, '2-direct-url-offline.png'),
    });
  } finally {
    await context.setOffline(false);
    await harness.stop();
  }
});

test('a never-opened task detail URL shows stored description and comments offline after reload', async ({
  page,
  context,
}) => {
  const harness = await startHarnessWithStoredDetail();
  try {
    startRealDetailWriter(harness);
    await waitForWrittenDetail(harness, STORED_COMMENT);
    await page.goto(harness.appUrl);
    await waitForServiceWorkerControl(page);
    await waitForSyncedDetail(page, PROJECT_ITEM_ID, -1);

    await context.setOffline(true);
    await page.goto(
      `${harness.appUrl}#item/${encodeURIComponent(PROJECT_ITEM_ID)}`,
    );
    await page.reload();

    await expectDetailShownWithoutLoading(page, STORED_COMMENT);
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, '3-reload-offline.png'),
    });
  } finally {
    await context.setOffline(false);
    await harness.stop();
  }
});

test('a task updated just now shows its newly delivered detail offline when opened from the Awaiting Owner tab', async ({
  page,
  context,
}) => {
  const harness = await startHarnessWithStoredDetail();
  try {
    startRealDetailWriter(harness);
    await waitForWrittenDetail(harness, STORED_COMMENT);
    await page.goto(harness.appUrl);
    await waitForServiceWorkerControl(page);
    await waitForSyncedDetail(page, PROJECT_ITEM_ID, -1);
    const deviceRevisionBeforeUpdate = await readDeviceDetailRevision(page);

    harness.addServerComment(UPDATED_COMMENT);
    startRealDetailWriter(harness);
    await waitForWrittenDetail(harness, UPDATED_COMMENT);
    await waitForDeviceStoredDetailText(page, UPDATED_COMMENT);
    await page.reload();
    await waitForSyncedDetail(
      page,
      PROJECT_ITEM_ID,
      deviceRevisionBeforeUpdate,
    );

    await context.setOffline(true);
    await page.locator('.console-tab', { hasText: 'Awaiting Owner' }).click();
    await page.locator('.console-item-row', { hasText: PR_TITLE }).click();

    await expectDetailShownWithoutLoading(page, UPDATED_COMMENT);
    await page.screenshot({
      path: path.join(SCREENSHOT_DIR, '4-updated-just-now-offline.png'),
    });
  } finally {
    await context.setOffline(false);
    await harness.stop();
  }
});

for (const updated of [false, true]) {
  for (const route of ['list', 'direct URL', 'reload'] as const) {
    test(`${updated ? 'an updated' : 'a never-opened'} task shows stored detail from ${route} while the connection never responds within 200 ms`, async ({
      page,
    }) => {
      const harness = await startHarnessWithHeldStoredDetail();
      try {
        const expectedComment = updated ? UPDATED_COMMENT : STORED_COMMENT;
        await installDetailTiming(page, expectedComment);
        startRealDetailWriter(harness);
        await waitForWrittenDetail(harness, STORED_COMMENT);
        await page.goto(harness.appUrl, { waitUntil: 'commit', timeout: 0 });
        await waitForServiceWorkerControl(page);
        await waitForSyncedDetail(page, PROJECT_ITEM_ID, -1);
        if (updated) {
          harness.addServerComment(UPDATED_COMMENT);
          startRealDetailWriter(harness);
          await waitForWrittenDetail(harness, UPDATED_COMMENT);
          await waitForDeviceStoredDetailText(page, UPDATED_COMMENT);
          await page.reload({ waitUntil: 'commit' });
          await waitForSyncedDetail(page, PROJECT_ITEM_ID, -1);
        }
        harness.setHoldAllResponses(true);
        const itemUrl = `${harness.appUrl}#item/${encodeURIComponent(PROJECT_ITEM_ID)}`;
        const expectedItemUrls = new Set([
          itemUrl,
          itemUrl.replace(`?k=${CONSOLE_E2E_TOKEN}`, ''),
        ]);
        if (route === 'direct URL') {
          await page.evaluate((url) => {
            window.location.href = url;
          }, itemUrl);
        }
        if (route === 'reload') {
          const navigation = page.waitForURL(
            (url) => expectedItemUrls.has(url.href),
            { waitUntil: 'commit' },
          );
          await page.evaluate((url) => {
            window.location.href = url;
          }, itemUrl);
          await navigation;
          await page.reload({ waitUntil: 'commit', timeout: 0 });
        }
        if (route === 'list') {
          await page
            .locator('.console-item-row', { hasText: PR_TITLE })
            .waitFor();
          await page.evaluate((title) => {
            const row = [
              ...document.querySelectorAll('.console-item-row'),
            ].find((candidate) => candidate.textContent?.includes(title));
            row?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
          }, PR_TITLE);
        }
        await expectDetailShownWithoutLoading(page, expectedComment);
        await expectDetailTimingWithin200Ms(page);
      } finally {
        await harness.stop();
      }
    });
  }
}
