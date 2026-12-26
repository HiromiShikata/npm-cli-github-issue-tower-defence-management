import { expect, type Locator, type Page, test } from '@playwright/test';
import {
  CONSOLE_E2E_STORIES_ONLY_ITEM,
  CONSOLE_E2E_TAB_ITEMS,
  type ConsoleE2eHarness,
  getConsoleE2eOfflineNeverOpenedTaskUrls,
  startConsoleE2eHarness,
} from './consoleTestHarness';

const FIXTURE_BODY = 'Offline detail fixture body.';
const FIXTURE_COMMENT = 'Offline detail fixture comment.';
const OPEN_ITEM_COUNT = Object.values(CONSOLE_E2E_TAB_ITEMS).flat().length + 1;
const DONE_FILLER_COUNT = 12;
const STORED_DONE_FILLER_COUNT = 2;
const ICEBOX_FILLER_COUNT = 2;
const DONE_FILLER_COUNT_FOR_FULL_CUT = 3;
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

const readDetailCacheUrls = (page: Page, endpoint: string): Promise<string[]> =>
  page.evaluate(async (endpoint) => {
    const cache = await caches.open('console-api-v1');
    const keys = await cache.keys();
    return keys
      .filter((request) => new URL(request.url).pathname.endsWith(endpoint))
      .map((request) => new URL(request.url).searchParams.get('url'))
      .filter((url): url is string => url !== null);
  }, endpoint);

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

const openStoriesTasksForStory = async (
  page: Page,
  storyName: string,
): Promise<void> => {
  const storyRow = page.getByRole('listitem').filter({
    has: page.getByRole('button', { name: storyName, exact: true }),
  });
  await storyRow.getByRole('button', { name: 'Show tasks' }).click();
  await expect(
    storyRow.getByRole('button', { name: 'Hide tasks' }),
  ).toHaveCount(1);
};

test('stores and opens every never-opened actionable task detail offline', async ({
  page,
}) => {
  const harness: ConsoleE2eHarness = await startConsoleE2eHarness({
    itemBody: FIXTURE_BODY,
    commentBody: FIXTURE_COMMENT,
    offlineNeverOpenedTaskDetail: { doneFillerCount: DONE_FILLER_COUNT },
  });
  const allowedItemUrls = new Set<string>();
  const holdRequest = (): Promise<never> => new Promise(() => undefined);
  try {
    await page
      .context()
      .route(
        /\/api\/(?:itembody|comments|issuetitle|relatedprs|prfiles|prcommits|pullrequeststatus)(?:\?|$)/,
        async (route) => {
          const itemUrl = new URL(route.request().url()).searchParams.get(
            'url',
          );
          if (itemUrl === null) {
            await route.continue();
            return;
          }
          if (
            !allowedItemUrls.has(itemUrl) &&
            allowedItemUrls.size >= OPEN_ITEM_COUNT + STORED_DONE_FILLER_COUNT
          ) {
            await holdRequest();
            return;
          }
          allowedItemUrls.add(itemUrl);
          const response = await route.fetch();
          await route.fulfill({ response });
        },
      );
    await page.goto(harness.appUrl);
    await waitForServiceWorkerControl(page);
    await expect
      .poll(
        async () => {
          const bodyUrls = await readDetailCacheUrls(page, '/api/itembody');
          const commentUrls = await readDetailCacheUrls(page, '/api/comments');
          return (
            allowedItemUrls.size ===
              OPEN_ITEM_COUNT + STORED_DONE_FILLER_COUNT &&
            [...allowedItemUrls].every(
              (url) => bodyUrls.includes(url) && commentUrls.includes(url),
            )
          );
        },
        { timeout: 30_000 },
      )
      .toBe(true);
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
    await openStoriesTasksForStory(page, 'TDPM Console port');
    for (let index = 1; index <= STORED_DONE_FILLER_COUNT; index += 1) {
      await openAndAssertDetail(
        page,
        page.getByRole('button', {
          name: `Closed detail filler ${index}`,
          exact: true,
        }),
      );
      await page.locator('.console-tab', { hasText: 'Stories' }).click();
      await openStoriesTasksForStory(page, 'TDPM Console port');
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
    await page.context().unrouteAll({ behavior: 'ignoreErrors' });
    await page.context().setOffline(false);
    await harness.stop();
  }
});

test('opens Done and Icebox task details offline after storing every task', async ({
  page,
}) => {
  const harness: ConsoleE2eHarness = await startConsoleE2eHarness({
    itemBody: FIXTURE_BODY,
    commentBody: FIXTURE_COMMENT,
    offlineNeverOpenedTaskDetail: {
      doneFillerCount: DONE_FILLER_COUNT_FOR_FULL_CUT,
      iceboxFillerCount: ICEBOX_FILLER_COUNT,
    },
  });
  try {
    await page.goto(harness.appUrl);
    await waitForServiceWorkerControl(page);
    const taskUrls = getConsoleE2eOfflineNeverOpenedTaskUrls({
      doneFillerCount: DONE_FILLER_COUNT_FOR_FULL_CUT,
      iceboxFillerCount: ICEBOX_FILLER_COUNT,
    });
    await expect
      .poll(
        async () => {
          const bodyUrls = await readDetailCacheUrls(page, '/api/itembody');
          const commentUrls = await readDetailCacheUrls(page, '/api/comments');
          return taskUrls.every(
            (url) => bodyUrls.includes(url) && commentUrls.includes(url),
          );
        },
        { timeout: 30_000 },
      )
      .toBe(true);
    await page.context().setOffline(true);

    await page.locator('.console-tab', { hasText: 'Stories' }).click();
    await openStoriesTasksForStory(page, 'TDPM Console port');
    await openAndAssertDetail(
      page,
      page.locator('.console-story-task-title', {
        hasText: CONSOLE_E2E_STORIES_ONLY_ITEM.title,
      }),
    );

    await page.locator('.console-tab', { hasText: 'Stories' }).click();
    await page.getByRole('switch', { name: 'Hide archived' }).click();
    await page.getByRole('checkbox', { name: 'Done' }).check();
    await openStoriesTasksForStory(page, 'TDPM Console port');
    for (let index = 1; index <= DONE_FILLER_COUNT_FOR_FULL_CUT; index += 1) {
      await openAndAssertDetail(
        page,
        page.getByRole('button', {
          name: `Closed detail filler ${index}`,
          exact: true,
        }),
      );
      await page.locator('.console-tab', { hasText: 'Stories' }).click();
      await openStoriesTasksForStory(page, 'TDPM Console port');
    }

    await page.locator('.console-tab', { hasText: 'Stories' }).click();
    await page.getByRole('button', { name: 'Hide tasks' }).click();
    await page.getByRole('checkbox', { name: 'Done' }).uncheck();
    await page.getByRole('checkbox', { name: 'Icebox' }).check();
    await openStoriesTasksForStory(page, 'TDPM Console port');
    for (let index = 1; index <= ICEBOX_FILLER_COUNT; index += 1) {
      await openAndAssertDetail(
        page,
        page.getByRole('button', {
          name: `Icebox detail filler ${index}`,
          exact: true,
        }),
      );
      await page.locator('.console-tab', { hasText: 'Stories' }).click();
      await openStoriesTasksForStory(page, 'TDPM Console port');
    }
  } finally {
    await page.context().setOffline(false);
    await harness.stop();
  }
});
