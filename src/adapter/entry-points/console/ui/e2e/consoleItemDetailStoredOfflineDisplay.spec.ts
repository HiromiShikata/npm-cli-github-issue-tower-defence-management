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
const waitForSyncedDetail = (
  page: Page,
  projectItemId: string,
  minRevision: number,
) =>
  page.waitForFunction(
    async ({ pjcode, projectItemId, minRevision, databaseName }) => {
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
      return record !== undefined && record.revision > minRevision;
    },
    {
      pjcode: CONSOLE_E2E_PJCODE,
      projectItemId,
      minRevision,
      databaseName: SYNC_DATABASE_NAME,
    },
    { timeout: 10_000 },
  );

/** Waits until the device's own stored copy of the item detail contains the text. */
const waitForDeviceStoredDetailText = (page: Page, text: string) =>
  page.waitForFunction(
    async ({ pjcode, projectItemId, databaseName, text }) => {
      const database = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open(databaseName);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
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
        record !== undefined && JSON.stringify(record.detail).includes(text)
      );
    },
    {
      pjcode: CONSOLE_E2E_PJCODE,
      projectItemId: PROJECT_ITEM_ID,
      databaseName: SYNC_DATABASE_NAME,
      text,
    },
    { timeout: 10_000 },
  );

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
      const harness = await startHarnessWithStoredDetail();
      try {
        await page.addInitScript(() => {
          Object.assign(window, {
            consoleDetailProgramStartedAt: performance.now(),
          });
        });
        startRealDetailWriter(harness);
        await waitForWrittenDetail(harness, STORED_COMMENT);
        await page
          .goto(harness.appUrl, { waitUntil: 'commit' })
          .catch(() => undefined);
        await expect(page.locator('.console-tab').first()).toBeVisible({
          timeout: 10_000,
        });
        await waitForSyncedDetail(page, PROJECT_ITEM_ID, -1);
        if (updated) {
          harness.addServerComment(UPDATED_COMMENT);
          startRealDetailWriter(harness);
          await waitForWrittenDetail(harness, UPDATED_COMMENT);
          await waitForDeviceStoredDetailText(page, UPDATED_COMMENT);
          await page.reload();
          await waitForSyncedDetail(page, PROJECT_ITEM_ID, -1);
        }
        harness.setHoldAllResponses(true);
        const itemUrl = `${harness.appUrl}#item/${encodeURIComponent(PROJECT_ITEM_ID)}`;
        if (route === 'direct URL') {
          await page
            .goto(itemUrl, { waitUntil: 'domcontentloaded' })
            .catch(() => undefined);
        }
        if (route === 'reload') {
          await page
            .goto(itemUrl, { waitUntil: 'domcontentloaded' })
            .catch(() => undefined);
          await page.reload({ waitUntil: 'domcontentloaded' }).catch(() => undefined);
        }
        const startedAt =
          route === 'list'
            ? await page.evaluate(() => performance.now())
            : await page.evaluate(
                () =>
                  (
                    window as Window & {
                      consoleDetailProgramStartedAt?: number;
                    }
                  ).consoleDetailProgramStartedAt ?? performance.now(),
              );
        if (route === 'list') {
          await page
            .locator('.console-tab', { hasText: 'Awaiting Owner' })
            .click({ noWaitAfter: true });
          await page
            .locator('.console-item-row', { hasText: PR_TITLE })
            .click({ noWaitAfter: true });
        }
        await expectDetailShownWithoutLoading(
          page,
          updated ? UPDATED_COMMENT : STORED_COMMENT,
        );
        expect((await page.evaluate(() => performance.now())) - startedAt).toBeLessThan(200);
      } finally {
        await harness.stop();
      }
    });
  }
}
