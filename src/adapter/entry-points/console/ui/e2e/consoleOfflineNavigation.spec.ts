import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { chromium, devices, expect, type Page, test } from '@playwright/test';
import {
  CONSOLE_E2E_PJCODE,
  CONSOLE_E2E_TAB_ITEMS,
  type ConsoleE2eHarness,
  startConsoleE2eHarness,
} from './consoleTestHarness';

const activeTabLabel = (page: Page) =>
  page.locator('.console-tab[data-active="true"] .console-tab-label');

const itemRowByText = (page: Page, text: string) =>
  page.locator('.console-item-row', { hasText: text });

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

const offlineTabCases = [
  { name: 'workflow-blocker', label: 'Workflow Blocker' },
  { name: 'prs', label: 'Awaiting Owner' },
  { name: 'failed-preparation', label: 'Failed Preparation' },
  { name: 'todo-by-human', label: 'Todo by human' },
  { name: 'queued', label: 'Queued' },
] as const;

const assertOfflineTabLists = async (page: Page) => {
  for (const tabCase of offlineTabCases) {
    await page.locator('.console-tab', { hasText: tabCase.label }).click();
    await expect(activeTabLabel(page)).toHaveText(tabCase.label);
    for (const item of CONSOLE_E2E_TAB_ITEMS[tabCase.name]) {
      await expect(itemRowByText(page, item.title)).toBeVisible();
    }
  }
};

const assertOfflineItemDetail = async (page: Page) => {
  const itemTitle = CONSOLE_E2E_TAB_ITEMS.prs[0].title;
  await expect
    .soft(page.locator('.console-detail-title-text'))
    .toContainText(itemTitle);
  await expect
    .soft(page.locator('.console-detail-body'))
    .toContainText('This body is served by the isolated E2E stub.');
  await expect.soft(page.locator('.console-comment')).toHaveCount(1);
  await expect
    .soft(page.locator('.console-comment'))
    .toContainText('Console E2E fixture comment.');
};

test('navigating offline to a previously visited /projects/acme/prs URL renders the cached console UI instead of a blank page (direct-URL deep-link, the exact offline navigation defect fixed by #3213, not a general navigation shortcut)', async ({
  page,
}) => {
  const harness: ConsoleE2eHarness = await startConsoleE2eHarness();
  try {
    await page.goto(harness.appUrl);
    await waitForServiceWorkerControl(page);

    await page.reload();
    await waitForServiceWorkerControl(page);

    await page.goto(harness.appUrl);
    await waitForServiceWorkerControl(page);

    await page.context().setOffline(true);

    await page.goto(harness.appUrl);

    await expect(page.locator('.console-tab')).not.toHaveCount(0);
    await expect(activeTabLabel(page)).toHaveText('Awaiting Owner');
    await expect(
      itemRowByText(
        page,
        'Serve the committed console UI bundle from serveConsole',
      ),
    ).toBeVisible();
  } finally {
    await page.context().setOffline(false);
    await harness.stop();
  }
});

test('the Web App Manifest is linked from index.html and fetchable without credentials with the correct content type', async ({
  page,
}) => {
  const harness: ConsoleE2eHarness = await startConsoleE2eHarness();
  try {
    await page.goto(harness.appUrl);

    const manifestHref = await page.getAttribute(
      'link[rel="manifest"]',
      'href',
    );
    expect(manifestHref).toBe('/manifest.webmanifest');

    const manifestResponse = await page.evaluate(async (href: string) => {
      const response = await fetch(href, { credentials: 'omit' });
      return {
        status: response.status,
        contentType: response.headers.get('content-type'),
        body: await response.json(),
      };
    }, manifestHref ?? '');

    expect(manifestResponse.status).toBe(200);
    expect(manifestResponse.contentType).toBe(
      'application/manifest+json; charset=utf-8',
    );
    expect(manifestResponse.body).toMatchObject({
      name: 'TDPM Console',
      short_name: 'TDPM',
      start_url: '/',
      display: 'standalone',
    });
    expect(manifestResponse.body.icons).toHaveLength(2);
  } finally {
    await harness.stop();
  }
});

test('the console remains operable within the 2-second baseline when the Web App Manifest fetch is blocked', async ({
  page,
}) => {
  const harness: ConsoleE2eHarness = await startConsoleE2eHarness();
  try {
    await page.goto(harness.appUrl);
    await expect(page.locator('.console-tab')).not.toHaveCount(0);

    await page.route('**/manifest.webmanifest', (route) => route.abort());

    const reloadStartedAt = Date.now();
    await page.reload();

    await expect(page.locator('.console-tab')).not.toHaveCount(0);
    await expect(activeTabLabel(page)).toHaveText('Awaiting Owner');
    await expect(page.locator('.console-airplane-mode')).toHaveCount(0);

    const elapsedMilliseconds = Date.now() - reloadStartedAt;
    expect(elapsedMilliseconds).toBeLessThan(2000);

    await page.unroute('**/manifest.webmanifest');
  } finally {
    await harness.stop();
  }
});

test('after one online visit without a reload, navigating offline to /projects/acme/prs renders the console UI with its bundle assets', async ({
  page,
}) => {
  const harness: ConsoleE2eHarness = await startConsoleE2eHarness();
  try {
    await page.goto(harness.appUrl);
    await waitForServiceWorkerControl(page);

    await page.context().setOffline(true);

    const offlinePage = await page.context().newPage();
    await offlinePage.goto(
      `${harness.baseUrl}/projects/${CONSOLE_E2E_PJCODE}/prs`,
    );

    await expect(offlinePage.locator('.console-tab')).not.toHaveCount(0);
    await expect(activeTabLabel(offlinePage)).toHaveText('Awaiting Owner');
    await expect(
      itemRowByText(
        offlinePage,
        'Serve the committed console UI bundle from serveConsole',
      ),
    ).toBeVisible();
  } finally {
    await page.context().setOffline(false);
    await harness.stop();
  }
});

test('after one online visit with the item detail prefetched, navigating offline renders the board and an item never opened before from the local copy', async ({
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

    await page.context().setOffline(true);

    const offlinePage = await page.context().newPage();
    await offlinePage.goto(
      `${harness.baseUrl}/projects/${CONSOLE_E2E_PJCODE}/prs`,
    );

    await expect(activeTabLabel(offlinePage)).toHaveText('Awaiting Owner');
    const neverOpenedRow = itemRowByText(
      offlinePage,
      'Serve the committed console UI bundle from serveConsole',
    );
    await expect(neverOpenedRow).toBeVisible();
    await neverOpenedRow.click();
    await expect(offlinePage.locator('.console-composer-input')).toBeVisible();
  } finally {
    await page.context().setOffline(false);
    await harness.stop();
  }
});

test('after an online visit, offline tab lists and an unopened item detail survive direct navigation, reload, and browser restart', async () => {
  const harness: ConsoleE2eHarness = await startConsoleE2eHarness();
  const userDataDir = fs.mkdtempSync(
    path.join(os.tmpdir(), 'console-offline-navigation-'),
  );
  let firstContext:
    Awaited<ReturnType<typeof chromium.launchPersistentContext>> | undefined;
  let secondContext:
    Awaited<ReturnType<typeof chromium.launchPersistentContext>> | undefined;
  try {
    firstContext = await chromium.launchPersistentContext(userDataDir, {
      ...devices['Desktop Chrome'],
      headless: true,
    });
    const firstPage = firstContext.pages()[0] ?? (await firstContext.newPage());
    await firstPage.goto(harness.appUrl);
    await waitForServiceWorkerControl(firstPage);
    await expect(firstPage.locator('.console-item-row')).not.toHaveCount(0);
    await assertOfflineTabLists(firstPage);
    await expect
      .poll(() =>
        firstPage.evaluate(async () => {
          const cache = await caches.open('console-api-v1');
          const keys = await cache.keys();
          return keys.filter((request) => request.url.includes('/api/comments'))
            .length;
        }),
      )
      .toBeGreaterThan(0);

    const itemKey = CONSOLE_E2E_TAB_ITEMS.prs[0].projectItemId;
    const directDetailUrl = `${harness.appUrl}#item/${encodeURIComponent(itemKey)}`;
    await firstContext.setOffline(true);
    await firstPage.goto(directDetailUrl);
    await assertOfflineTabLists(firstPage);
    await firstPage.goto(directDetailUrl);
    await assertOfflineItemDetail(firstPage);
    await firstPage.reload();
    await assertOfflineItemDetail(firstPage);

    await firstContext.close();
    firstContext = undefined;
    secondContext = await chromium.launchPersistentContext(userDataDir, {
      ...devices['Desktop Chrome'],
      headless: true,
    });
    await secondContext.setOffline(true);
    const secondPage =
      secondContext.pages()[0] ?? (await secondContext.newPage());
    await secondPage.goto(directDetailUrl);
    await assertOfflineTabLists(secondPage);
    await assertOfflineItemDetail(secondPage);
  } finally {
    await secondContext?.close();
    await firstContext?.close();
    await harness.stop();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});
