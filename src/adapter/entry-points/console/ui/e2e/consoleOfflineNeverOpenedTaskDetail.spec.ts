import { expect, type Locator, type Page, test } from '@playwright/test';
import {
  CONSOLE_E2E_STORIES_ONLY_ITEM,
  CONSOLE_E2E_TAB_ITEMS,
  type ConsoleE2eHarness,
  startConsoleE2eHarness,
} from './consoleTestHarness';

const FIXTURE_BODY = 'Offline detail fixture body.';
const FIXTURE_COMMENT = 'Offline detail fixture comment.';
const OPEN_ITEM_COUNT = Object.values(CONSOLE_E2E_TAB_ITEMS).flat().length + 1;
const DONE_FILLER_COUNT = 12;
const STORED_DONE_FILLER_COUNT = 2;
const TAB_CASES = [
  { key: 'workflow-blocker', label: 'Workflow Blocker' },
  { key: 'prs', label: 'Awaiting Owner' },
  { key: 'failed-preparation', label: 'Failed Preparation' },
  { key: 'todo-by-human', label: 'Todo by human' },
  { key: 'queued', label: 'Queued' },
] as const;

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

const readDetailCacheCounts = (page: Page): Promise<[number, number]> =>
  page.evaluate(async () => {
    const cache = await caches.open('console-api-v1');
    const keys = await cache.keys();
    return [
      keys.filter((request) =>
        new URL(request.url).pathname.endsWith('/api/itembody'),
      ).length,
      keys.filter((request) =>
        new URL(request.url).pathname.endsWith('/api/comments'),
      ).length,
    ];
  });

const openAndAssertDetail = async (page: Page, row: Locator): Promise<void> => {
  await row.click();
  await expect(page.locator('.console-comment')).toHaveCount(1);
  const description = page
    .locator('.console-detail-body:visible > .console-panel:first-child')
    .getByRole('button', { name: 'Description' });
  await description.click();
  await expect(description).toHaveAttribute('aria-expanded', 'true');
  await expect(
    page.locator(
      '.console-detail-body:visible > .console-panel:first-child .console-markdown',
    ),
  ).toHaveText(FIXTURE_BODY);
  await expect(page.locator('.console-comment-body-expanded')).toHaveText(
    FIXTURE_COMMENT,
  );
};

const openStoriesTasks = async (page: Page): Promise<void> => {
  const showTasksButtons = page.getByRole('button', { name: 'Show tasks' });
  await showTasksButtons.first().click();
  await expect(page.getByRole('button', { name: 'Hide tasks' })).toHaveCount(1);
};

test('stores and opens every never-opened actionable task detail offline', async ({
  page,
}) => {
  const harness: ConsoleE2eHarness = await startConsoleE2eHarness({
    itemBody: FIXTURE_BODY,
    commentBody: FIXTURE_COMMENT,
    offlineNeverOpenedTaskDetail: { doneFillerCount: DONE_FILLER_COUNT },
  });
  let bodyRequestsCompleted = 0;
  let commentRequestsCompleted = 0;
  let documentReady = false;
  const holdRequest = (): Promise<never> => new Promise(() => undefined);
  try {
    page.on('domcontentloaded', () => {
      documentReady = true;
    });
    await page.route('**/api/itembody*', async (route) => {
      if (
        documentReady &&
        bodyRequestsCompleted >= OPEN_ITEM_COUNT + STORED_DONE_FILLER_COUNT
      ) {
        await holdRequest();
      }
      const response = await route.fetch();
      bodyRequestsCompleted += 1;
      await route.fulfill({ response });
    });
    await page.route('**/api/comments*', async (route) => {
      if (
        documentReady &&
        commentRequestsCompleted >=
        OPEN_ITEM_COUNT + STORED_DONE_FILLER_COUNT
      ) {
        await holdRequest();
      }
      const response = await route.fetch();
      commentRequestsCompleted += 1;
      await route.fulfill({ response });
    });
    await page.goto(harness.appUrl);
    await waitForServiceWorkerControl(page);
    await expect
      .poll(() => readDetailCacheCounts(page), { timeout: 30_000 })
      .toEqual([
        OPEN_ITEM_COUNT + STORED_DONE_FILLER_COUNT,
        OPEN_ITEM_COUNT + STORED_DONE_FILLER_COUNT,
      ]);
    await page.context().setOffline(true);

    for (const tabCase of TAB_CASES) {
      await page.locator('.console-tab', { hasText: tabCase.label }).click();
      await expect(
        page.locator('.console-tab[data-active="true"] .console-tab-label'),
      ).toHaveText(tabCase.label);
      for (const item of CONSOLE_E2E_TAB_ITEMS[tabCase.key]) {
        await openAndAssertDetail(
          page,
          page.locator('.console-item-row', { hasText: item.title }),
        );
        await page.locator('.console-tab', { hasText: tabCase.label }).click();
      }
    }

    await page.locator('.console-tab', { hasText: 'Stories' }).click();
    await page.getByRole('switch', { name: 'Hide archived' }).click();
    await page.getByRole('checkbox', { name: 'Done' }).check();
    await openStoriesTasks(page);
    for (let index = 1; index <= STORED_DONE_FILLER_COUNT; index += 1) {
      await openAndAssertDetail(
        page,
        page.getByRole('button', {
          name: `Closed detail filler ${index}`,
          exact: true,
        }),
      );
      await page.locator('.console-tab', { hasText: 'Stories' }).click();
      await openStoriesTasks(page);
    }
    await openAndAssertDetail(
      page,
      page.locator('.console-story-task-title', {
        hasText: CONSOLE_E2E_STORIES_ONLY_ITEM.title,
      }),
    );

    const directDetailUrl = `${harness.appUrl.replace('/prs?', '/stories?')}#item/${encodeURIComponent(CONSOLE_E2E_STORIES_ONLY_ITEM.projectItemId)}`;
    await page.goto(directDetailUrl);
    await waitForServiceWorkerControl(page);
    await expect(page.locator('.console-comment')).toHaveCount(1);
    const directDescription = page
      .locator('.console-detail-body:visible > .console-panel:first-child')
      .getByRole('button', { name: 'Description' });
    await directDescription.click();
    await expect(page.locator('.console-detail-body')).toContainText(
      FIXTURE_BODY,
    );
    await expect(page.locator('.console-comment-body-expanded')).toHaveText(
      FIXTURE_COMMENT,
    );
    await page.reload();
    await waitForServiceWorkerControl(page);
    await expect(page.locator('.console-comment')).toHaveCount(1);
    const reloadedDescription = page
      .locator('.console-detail-body:visible > .console-panel:first-child')
      .getByRole('button', { name: 'Description' });
    await reloadedDescription.click();
    await expect(page.locator('.console-detail-body')).toContainText(
      FIXTURE_BODY,
    );
    await expect(page.locator('.console-comment-body-expanded')).toHaveText(
      FIXTURE_COMMENT,
    );
  } finally {
    await page.context().setOffline(false);
    await harness.stop();
  }
});
