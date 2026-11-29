import { expect, test } from '@playwright/test';
import { startConsoleE2eHarness } from './consoleTestHarness';

const FIXTURE_ITEM_TITLE =
  'Serve the committed console UI bundle from serveConsole';
const PENDING_TAB_PATHS = [
  'todo-by-human',
  'workflow-blocker',
  'failed-preparation',
  'queued',
];
const AIRPLANE_SNAPSHOT_CACHE_NAME = 'tdpm-airplane-v1';
const AIRPLANE_SNAPSHOT_REQUEST_PATH = '/airplane-snapshot-data';
const AIRPLANE_MODE_STORAGE_KEY = 'tdpm_airplane_mode_on';

const EMPTY_TAB_SNAPSHOT = {
  generatedAt: '2026-08-01T10:00:00Z',
  statusOptions: [],
  agentOptions: [],
  storyOptions: [],
  storyColors: {},
  items: [],
  stories: [],
  defaultNameWithOwner: null,
  fromCache: false,
  storyOrder: [],
  timerEndsAt: null,
  timerTotalSeconds: null,
};

test('the active tab list renders while the other tab lists are still pending', async ({
  page,
}) => {
  const harness = await startConsoleE2eHarness();
  try {
    await page.route('**/projects/**/list.json', async (route) => {
      const url = route.request().url();
      if (PENDING_TAB_PATHS.some((tab) => url.includes(`/${tab}/list.json`))) {
        return;
      }
      await route.continue();
    });
    await page.goto(harness.appUrl);
    await page.locator('.console-tab', { hasText: 'Awaiting Owner' }).click();
    await expect(
      page.locator('.console-item-row', { hasText: FIXTURE_ITEM_TITLE }),
    ).toBeVisible({ timeout: 5000 });
  } finally {
    await harness.stop();
  }
});

test('the queued tab list renders while the other tab lists are still pending', async ({
  page,
}) => {
  const harness = await startConsoleE2eHarness();
  const QUEUED_ITEM_TITLE = 'Add telemetry to the TDPM cost dashboard';
  try {
    await page.route('**/projects/**/list.json', async (route) => {
      const url = route.request().url();
      if (
        ['prs', 'todo-by-human', 'workflow-blocker', 'failed-preparation'].some(
          (tab) => url.includes(`/${tab}/list.json`),
        )
      ) {
        return;
      }
      await route.continue();
    });
    await page.goto(harness.appUrl.replace('/prs?', '/queued?'));
    await expect(page.getByText(QUEUED_ITEM_TITLE)).toBeVisible({
      timeout: 5000,
    });
  } finally {
    await harness.stop();
  }
});

test('an airplane snapshot without an entry for the active tab shows the empty state, not a spinner', async ({
  page,
}) => {
  const harness = await startConsoleE2eHarness();
  try {
    await page.goto(harness.appRootUrl);
    await page.evaluate(
      async ({ cacheName, requestPath, storageKey, emptyTab }) => {
        localStorage.setItem(storageKey, '1');
        const snapshot = {
          capturedAt: '2026-08-01T10:00:00Z',
          failures: [],
          items: {},
          tabs: {
            acme: {
              'todo-by-human': emptyTab,
              'workflow-blocker': emptyTab,
              'failed-preparation': emptyTab,
              queued: emptyTab,
              stories: emptyTab,
            },
          },
        };
        const cache = await caches.open(cacheName);
        await cache.put(
          requestPath,
          new Response(JSON.stringify(snapshot), {
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      },
      {
        cacheName: AIRPLANE_SNAPSHOT_CACHE_NAME,
        requestPath: AIRPLANE_SNAPSHOT_REQUEST_PATH,
        storageKey: AIRPLANE_MODE_STORAGE_KEY,
        emptyTab: EMPTY_TAB_SNAPSHOT,
      },
    );
    await page.goto(harness.appUrl);
    await expect(page.locator('.console-airplane-mode--on')).toBeVisible({
      timeout: 5000,
    });
    await expect(page.getByText('No items')).toBeVisible({ timeout: 5000 });
    await expect(
      page.locator('.console-list-message', { hasText: 'Loading list...' }),
    ).toHaveCount(0);
  } finally {
    await harness.stop();
  }
});
