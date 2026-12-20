import * as fs from 'node:fs';
import * as path from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import {
  CONSOLE_E2E_PJCODE,
  type ConsoleE2eHarness,
  startConsoleE2eHarness,
} from './consoleTestHarness';

type ListItem = {
  number: number;
  title: string;
  url: string;
  projectItemId: string;
  isPr: boolean;
  relatedOpenPullRequestUrls: string[];
};

type StoredItem = {
  tab: string;
  tabLabel: string;
  item: ListItem;
  body: string;
  comments: string[];
  pullRequestUrl: string | null;
  changedFilePath: string | null;
  commitMessage: string | null;
};

const TAB_KEYS = [
  'todo-by-human',
  'prs',
  'failed-preparation',
  'workflow-blocker',
  'queued',
  'stories',
] as const;

const OPENED_ITEMS: {
  tab: string;
  tabLabel: string;
  number: number;
}[] = [
  { tab: 'todo-by-human', tabLabel: 'Todo by human', number: 869 },
  { tab: 'prs', tabLabel: 'Awaiting Owner', number: 867 },
  { tab: 'failed-preparation', tabLabel: 'Failed Preparation', number: 911 },
  { tab: 'workflow-blocker', tabLabel: 'Workflow Blocker', number: 720 },
  { tab: 'queued', tabLabel: 'Queued', number: 930 },
  { tab: 'queued', tabLabel: 'Queued', number: 931 },
];

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const readTabList = (
  harness: ConsoleE2eHarness,
  tab: string,
): Record<string, unknown> => {
  const parsed: unknown = JSON.parse(
    fs.readFileSync(
      path.join(
        harness.consoleDataOutputDir,
        CONSOLE_E2E_PJCODE,
        tab,
        'list.json',
      ),
      'utf8',
    ),
  );
  if (!isRecord(parsed))
    throw new Error(`list.json of ${tab} is not an object`);
  return parsed;
};

const listItemsOf = (list: Record<string, unknown>): ListItem[] => {
  const direct = Array.isArray(list.items) ? list.items : [];
  const nested = Array.isArray(list.stories)
    ? list.stories.flatMap((story) =>
        isRecord(story) && Array.isArray(story.items) ? story.items : [],
      )
    : [];
  return [...direct, ...nested].filter(isRecord) as unknown as ListItem[];
};

const storedItemFor = (
  tab: string,
  tabLabel: string,
  item: ListItem,
): StoredItem => {
  const pullRequestUrl = item.isPr
    ? item.url
    : (item.relatedOpenPullRequestUrls[0] ?? null);
  return {
    tab,
    tabLabel,
    item,
    body: `Stored body text of item ${item.number} that exists only in the device store.`,
    comments: [
      `First stored comment of item ${item.number} alpha.`,
      `Second stored comment of item ${item.number} bravo.`,
      `Third stored comment of item ${item.number} charlie.`,
    ],
    pullRequestUrl,
    changedFilePath:
      pullRequestUrl === null
        ? null
        : `src/offline/storedChangedFile${item.number}.ts`,
    commitMessage:
      pullRequestUrl === null
        ? null
        : `Stored commit message for item ${item.number}`,
  };
};

const writeSyncJson = (
  harness: ConsoleE2eHarness,
  omitDetailOfItemNumber: number | null,
): Record<number, StoredItem> => {
  const lists: Record<string, unknown> = {};
  const storedByNumber: Record<number, StoredItem> = {};
  const details: unknown[] = [];
  const seenProjectItemIds = new Set<string>();
  for (const tab of TAB_KEYS) {
    const list = readTabList(harness, tab);
    lists[tab] = list;
    const tabLabel =
      OPENED_ITEMS.find((opened) => opened.tab === tab)?.tabLabel ?? tab;
    for (const item of listItemsOf(list)) {
      if (seenProjectItemIds.has(item.projectItemId)) continue;
      seenProjectItemIds.add(item.projectItemId);
      const stored = storedItemFor(tab, tabLabel, item);
      storedByNumber[item.number] = stored;
      if (item.number === omitDetailOfItemNumber) continue;
      const comments = stored.comments.map((body, index) => ({
        id: item.number * 10 + index,
        authorLogin: `stored-author-${item.number}`,
        body,
        createdAt: `2026-06-18T0${index + 1}:00:00.000Z`,
        updatedAt: `2026-06-18T0${index + 1}:00:00.000Z`,
      }));
      details.push({
        projectItemId: item.projectItemId,
        revision: 1,
        url: item.url,
        isPr: item.isPr,
        body: stored.body,
        commentCount: comments.length,
        lastCommentId: comments[comments.length - 1].id,
        lastCommentUpdatedAt: comments[comments.length - 1].updatedAt,
        comments,
        commentsComplete: true,
        relatedOpenPullRequestUrls: item.relatedOpenPullRequestUrls,
        ...(stored.pullRequestUrl === null
          ? {}
          : {
              pullRequests: {
                [stored.pullRequestUrl]: {
                  files: {
                    files: [
                      {
                        path: stored.changedFilePath,
                        additions: 3,
                        deletions: 1,
                        status: 'modified',
                      },
                    ],
                  },
                  commits: {
                    commits: [
                      {
                        sha: `abcdef${item.number}`,
                        message: stored.commitMessage,
                        author: 'stored-committer',
                        authoredAt: '2026-06-18T00:30:00.000Z',
                      },
                    ],
                  },
                  status: {
                    status: {
                      isConflicted: false,
                      mergeableStatus: 'MERGEABLE',
                      isPassedAllCiJob: true,
                      isCiStateSuccess: true,
                      isBranchOutOfDate: false,
                      missingRequiredCheckNames: [],
                    },
                  },
                },
              },
            }),
      });
    }
  }
  fs.writeFileSync(
    path.join(harness.consoleDataOutputDir, CONSOLE_E2E_PJCODE, 'sync.json'),
    JSON.stringify({
      schemaVersion: 1,
      pjcode: CONSOLE_E2E_PJCODE,
      syncedAt: '2026-06-18T01:22:09.000Z',
      revision: 1,
      sinceRevision: null,
      lists,
      details,
      detailProjectItemIds: details.map((detail) =>
        isRecord(detail) && typeof detail.projectItemId === 'string'
          ? detail.projectItemId
          : '',
      ),
      completeness: {
        itemCount: details.length,
        commentsCompleteCount: details.length,
      },
    }),
  );
  return storedByNumber;
};

const waitForServiceWorkerControl = (page: Page) =>
  page.waitForFunction(async () => {
    const registration = await navigator.serviceWorker.ready;
    return (
      registration.active !== null &&
      navigator.serviceWorker.controller !== null
    );
  });

const countStoredDetails = (page: Page): Promise<number> =>
  page.evaluate(
    () =>
      new Promise<number>((resolve, reject) => {
        const open = indexedDB.open('tdpm-console-offline', 1);
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const request = db
            .transaction('details', 'readonly')
            .objectStore('details')
            .count();
          request.onsuccess = () => {
            db.close();
            resolve(request.result);
          };
          request.onerror = () => reject(request.error);
        };
      }),
  );

const expandCollapsedPanels = async (page: Page): Promise<void> => {
  const collapsedToggles = page.locator(
    '.console-panel-toggle[aria-expanded="false"]',
  );
  await expect(collapsedToggles.first()).toBeVisible();
  const collapsedCount = await collapsedToggles.count();
  for (let clicked = 0; clicked < collapsedCount; clicked += 1) {
    await collapsedToggles.first().click();
  }
};

const expectDetailFromDeviceStore = async (
  page: Page,
  stored: StoredItem,
): Promise<void> => {
  await expandCollapsedPanels(page);
  await expect(page.getByText(stored.body).first()).toBeVisible();
  for (const comment of stored.comments) {
    await expect(page.getByText(comment).first()).toBeVisible();
  }
  if (stored.changedFilePath !== null && stored.commitMessage !== null) {
    await expect(
      page.getByText(path.basename(stored.changedFilePath)).first(),
    ).toBeVisible();
    await expect(page.getByText(stored.commitMessage).first()).toBeVisible();
  }
  await expect(page.getByText('Not loaded.')).toHaveCount(0);
  await expect(page.getByText(/Loading/)).toHaveCount(0);
  await expect(page.getByText(/Copy from/)).toHaveCount(1);
  await expect(page.getByText(/Stored copy · synced/)).toHaveCount(0);
};

test.describe('console shows every tab item detail from the device store while offline', () => {
  let harness: ConsoleE2eHarness;

  test.beforeEach(async () => {
    harness = await startConsoleE2eHarness();
  });

  test.afterEach(async ({ context }) => {
    await context.setOffline(false);
    await harness.stop();
  });

  test('opens an item of every tab with its body and all comments by menu, by direct URL and after reload', async ({
    page,
    context,
  }) => {
    const storedByNumber = writeSyncJson(harness, null);
    const syncResponse = page.waitForResponse((response) =>
      response.url().includes(`/projects/${CONSOLE_E2E_PJCODE}/sync.json`),
    );
    await page.goto(harness.appRootUrl);
    await syncResponse;
    await waitForServiceWorkerControl(page);
    await expect
      .poll(() => countStoredDetails(page))
      .toBeGreaterThanOrEqual(OPENED_ITEMS.length);

    await context.setOffline(true);

    const openedUrls: { stored: StoredItem; url: string }[] = [];
    for (const opened of OPENED_ITEMS) {
      const stored = storedByNumber[opened.number];
      await page.locator('.console-tab', { hasText: opened.tabLabel }).click();
      await page
        .locator('.console-item-row', { hasText: stored.item.title })
        .click();
      await expectDetailFromDeviceStore(page, stored);
      openedUrls.push({ stored, url: page.url() });
    }

    for (const { stored, url } of openedUrls) {
      await page.goto(url);
      await expectDetailFromDeviceStore(page, stored);
    }

    for (const { stored, url } of openedUrls) {
      await page.goto(url);
      await page.reload();
      await expectDetailFromDeviceStore(page, stored);
    }
  });

  test('opens a story task from the Stories tab with its body and all comments while offline', async ({
    page,
    context,
  }) => {
    const storedByNumber = writeSyncJson(harness, null);
    const nonStoryProjectItemIds = new Set(
      TAB_KEYS.filter((tab) => tab !== 'stories').flatMap((tab) =>
        listItemsOf(readTabList(harness, tab)).map(
          (item) => item.projectItemId,
        ),
      ),
    );
    const storyItem = listItemsOf(readTabList(harness, 'stories')).find(
      (item) => !nonStoryProjectItemIds.has(item.projectItemId),
    );
    expect(storyItem).toBeDefined();
    expect(
      storyItem === undefined
        ? []
        : TAB_KEYS.filter((tab) => tab !== 'stories').flatMap((tab) =>
            listItemsOf(readTabList(harness, tab))
              .filter((item) => item.projectItemId === storyItem.projectItemId)
              .map((item) => item.projectItemId),
          ),
    ).toEqual([]);
    const stored =
      storyItem === undefined ? undefined : storedByNumber[storyItem.number];
    expect(stored).toBeDefined();
    if (stored === undefined)
      throw new Error('The stories-only task has no stored item');
    const syncResponse = page.waitForResponse((response) =>
      response.url().includes(`/projects/${CONSOLE_E2E_PJCODE}/sync.json`),
    );
    await page.goto(harness.appRootUrl);
    await syncResponse;
    await waitForServiceWorkerControl(page);
    await expect
      .poll(() => countStoredDetails(page))
      .toBeGreaterThanOrEqual(OPENED_ITEMS.length);

    await context.setOffline(true);
    await page.locator('.console-tab', { hasText: 'Stories' }).click();
    const storyRow = page.locator('.console-story-list-row').filter({
      has: page.locator('.console-story-name-toggle', {
        hasText: 'Publish product documentation site',
      }),
    });
    await storyRow.getByRole('button', { name: 'Show tasks' }).click();
    await storyRow.getByText(stored.item.title).click();
    await expectDetailFromDeviceStore(page, stored);
  });
});
