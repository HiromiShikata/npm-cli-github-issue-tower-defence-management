import { expect, test, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import {
  CONSOLE_E2E_TAB_ITEMS,
  startConsoleE2eHarness,
} from './consoleTestHarness';

// Header parity is deferred to the separate header work because V2 does not yet receive the header data; PR 4357 covers the list rows and the gap under the tab row.

const projectCode = 'acme';
const token = 'console-e2e-fixture-token-3f9c1a';
const tabs = [
  {
    label: 'Todo by human',
    segment: 'todo-by-human',
    v1Segment: 'todo-by-human',
  },
  { label: 'Awaiting Owner', segment: 'prs', v1Segment: 'prs' },
  {
    label: 'Failed Preparation',
    segment: 'failed-preparation',
    v1Segment: 'failed-preparation',
  },
  {
    label: 'Workflow Blocker',
    segment: 'workflow-blocker',
    v1Segment: 'workflow-blocker',
  },
  { label: 'Queued', segment: 'queued', v1Segment: 'queued' },
] as const;
const viewports = [
  { width: 412, height: 915 },
  { width: 1280, height: 800 },
] as const;

const waitForV2Database = async (page: Page) => {
  await page.waitForFunction(async () => {
    const databases = await indexedDB.databases();
    if (!databases.some(({ name }) => name === 'tdpm-console-v2')) return false;
    return new Promise<boolean>((resolve) => {
      const request = indexedDB.open('tdpm-console-v2');
      request.onsuccess = () => {
        const database = request.result;
        const ready = database.objectStoreNames.contains('projectItems');
        database.close();
        resolve(ready);
      };
      request.onerror = () => resolve(false);
    });
  });
};

const seedV2FromHarnessSnapshot = async (page: Page, baseUrl: string) => {
  await page.goto(`${baseUrl}/v2/icon.svg`);
  await page.evaluate(() => localStorage.setItem('tdpm-console-version', 'v2'));
  await page.goto(`${baseUrl}/v2/projects/${projectCode}`);
  await waitForV2Database(page);
  const storyNames = [
    ['1491051e', 'TDPM Console port', 'BLUE'],
    ['28415d6c', 'regular / workflow improvement', 'GRAY'],
    ['a3b9c4d2', 'regular / WORKFLOW BLOCKER', 'RED'],
  ] as const;
  const storyIdByName = new Map(storyNames.map(([id, name]) => [name, id]));
  const tabStatuses: Record<string, string> = {
    'todo-by-human': 'Todo by human',
    prs: 'Awaiting Owner',
    'failed-preparation': 'Failed Preparation',
    'workflow-blocker': 'In Review',
    queued: 'Awaiting Workspace',
  };
  const projectItems = Object.entries(CONSOLE_E2E_TAB_ITEMS).flatMap(
    ([tab, items]) =>
      items.map((item) => ({
        pjcode: projectCode,
        projectItemId: item.projectItemId,
        kind: item.isPr ? 'PullRequest' : 'Issue',
        number: item.number,
        title: item.title,
        status: item.status ?? tabStatuses[tab] ?? null,
        storyOptionId: storyIdByName.get(item.story) ?? null,
        agent: item.agent,
        nextActionDate: item.nextActionDate,
        nextActionHour: item.nextActionHour,
        updatedAt: item.createdAt,
        isClosed: item.isClosed,
        assigneeLogins: ['human-owner'],
        dependedIssueUrls: item.dependedIssueUrls,
        statusLabelTargetStatus: null,
        hasStatusLabelMismatch: false,
        repositoryNameWithOwner: item.nameWithOwner,
        createdAt: item.createdAt,
        executiveSummary: item.executiveSummary ?? null,
        boardPosition: item.number,
      })),
  );
  const snapshot = {
    project: {
      name: 'TDPM Console E2E Project',
      githubProjectUrl: 'https://github.com/orgs/HiromiShikata/projects/6',
      assigneeLogin: 'human-owner',
      visibleAssigneeLogins: ['human-owner'],
      workflowBlockerStoryName: 'regular / WORKFLOW BLOCKER',
      statusOptions: [
        { name: 'Todo by human', color: 'PINK' },
        { name: 'Awaiting Workspace', color: 'GREEN' },
        { name: 'Failed Preparation', color: 'RED' },
        { name: 'Awaiting Owner', color: 'YELLOW' },
        { name: 'In Review', color: 'PURPLE' },
      ],
      agentOptions: [
        { name: 'developer', color: 'BLUE' },
        { name: 'chore', color: 'GRAY' },
      ],
    },
    stories: storyNames.map(([storyOptionId, name, color], order) => ({
      storyOptionId,
      name,
      color,
      description: '',
      order: order + 1,
    })),
    projectItems,
  };
  await page.evaluate(
    ({ project, stories, projectItems, projectCode: code }) =>
      new Promise<void>((resolve, reject) => {
        const request = indexedDB.open('tdpm-console-v2');
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const database = request.result;
          const transaction = database.transaction(
            ['projects', 'stories', 'projectItems', 'syncCursors'],
            'readwrite',
          );
          transaction.objectStore('projects').put({ pjcode: code, ...project });
          for (const story of stories)
            transaction.objectStore('stories').put({ pjcode: code, ...story });
          for (const item of projectItems)
            transaction
              .objectStore('projectItems')
              .put({ pjcode: code, ...item });
          transaction.objectStore('syncCursors').put({
            pjcode: code,
            revision: 1,
            lastFullSyncAt: '2026-06-18T01:22:09.000Z',
          });
          transaction.oncomplete = () => {
            database.close();
            resolve();
          };
          transaction.onerror = () => reject(transaction.error);
        };
      }),
    {
      project: snapshot.project,
      stories: snapshot.stories,
      projectItems: snapshot.projectItems,
      projectCode,
    },
  );
};

const readParitySurface = async (page: Page) =>
  page.evaluate(() => {
    const tabs = document.querySelector('nav[aria-label="Console tabs"]');
    const v1Tabs = document.querySelector('.console-tabbar-bottom');
    const tabRow = tabs ?? v1Tabs;
    const groupHeader = document.querySelector('.console-group-header');
    const firstRow = document.querySelector('.console-item-row');
    const firstSub = firstRow?.querySelector('.console-item-sub');
    const firstRepository = firstSub?.querySelector(
      '.console-item-pill:nth-child(2)',
    );
    const opened = firstSub?.querySelector('.console-item-opened');
    const statusIndicators = Array.from(
      document.querySelectorAll('.console-item-row'),
    ).map((row) => {
      const status = row.querySelector('.console-item-icon, svg[role="img"]');
      if (!(status instanceof SVGElement)) {
        return { present: false, color: null };
      }
      const computedStyle = getComputedStyle(status);
      return {
        present: true,
        color: computedStyle.fill,
      };
    });
    return {
      gap:
        tabRow instanceof HTMLElement && groupHeader instanceof HTMLElement
          ? Number(
              (
                groupHeader.getBoundingClientRect().top -
                tabRow.getBoundingClientRect().bottom
              ).toFixed(2),
            )
          : null,
      repositoryText: firstRepository?.textContent?.trim() ?? '',
      openedText: opened?.textContent?.replace(/\s+/g, ' ').trim() ?? '',
      statusIndicators,
      storyText: groupHeader?.textContent?.replace(/\s+/g, ' ').trim() ?? '',
      rowText: firstRow?.textContent?.replace(/\s+/g, ' ').trim() ?? '',
    };
  });

test('V2 item tabs match V1 geometry and visible row text at phone and desktop widths', async ({
  page,
}) => {
  const v2Dist = path.resolve('src/adapter/entry-points/console/v2/ui/dist');
  await page.route('**/v2/**', async (route) => {
    const requestPath = new URL(route.request().url()).pathname;
    if (requestPath.startsWith('/v2/api/')) return route.fallback();
    const relativePath =
      requestPath === '/v2/' || !path.extname(requestPath)
        ? 'index.html'
        : requestPath.slice('/v2/'.length);
    const filePath = path.join(v2Dist, relativePath);
    if (
      !filePath.startsWith(`${v2Dist}${path.sep}`) ||
      !fs.existsSync(filePath)
    )
      return route.fallback();
    const extension = path.extname(filePath);
    const contentType =
      relativePath === 'index.html'
        ? 'text/html'
        : extension === '.js'
          ? 'text/javascript'
          : extension === '.css'
            ? 'text/css'
            : 'image/svg+xml';
    await route.fulfill({ body: fs.readFileSync(filePath), contentType });
  });
  const harness = await startConsoleE2eHarness();
  try {
    for (const viewport of viewports) {
      await page.setViewportSize(viewport);
      for (const tab of tabs) {
        await page.goto(
          `${harness.baseUrl}/projects/${projectCode}/${tab.v1Segment}?k=${token}`,
        );
        await expect(
          page.locator('.console-group-header').first(),
        ).toBeVisible();
        const v1 = await readParitySurface(page);

        await seedV2FromHarnessSnapshot(page, harness.baseUrl);
        await page.goto(
          `${harness.baseUrl}/v2/projects/${projectCode}/${tab.segment}?k=${token}`,
        );
        await expect(
          page.locator('.console-group-header').first(),
        ).toBeVisible();
        const v2 = await readParitySurface(page);
        const context = `${tab.label} at ${viewport.width}px`;

        expect
          .soft(v2.gap, `${context} gap V1=${v1.gap}px V2=${v2.gap}px`)
          .toBe(v1.gap);
        // Queued has a different V1/V2 DOM structure, so its row parity uses documented visible text.
        expect
          .soft(
            v2.repositoryText,
            `${context} repository pill V1=${v1.repositoryText} V2=${v2.repositoryText}`,
          )
          .toBe(v1.repositoryText);
        expect
          .soft(
            v2.openedText,
            `${context} opened time V1=${v1.openedText} V2=${v2.openedText}`,
          )
          .toBe(v1.openedText);
        expect
          .soft(
            v2.statusIndicators,
            `${context} status indicators V1=${JSON.stringify(v1.statusIndicators)} V2=${JSON.stringify(v2.statusIndicators)}`,
          )
          .toEqual(v1.statusIndicators);
        expect
          .soft(
            v2.storyText,
            `${context} story header V1=${v1.storyText} V2=${v2.storyText}`,
          )
          .toBe(v1.storyText);
        expect
          .soft(
            v2.rowText,
            `${context} row text V1=${v1.rowText} V2=${v2.rowText}`,
          )
          .toBe(v1.rowText);
      }
    }
  } finally {
    await harness.stop();
  }
});
