import { expect, type Page, test } from '@playwright/test';

const projectCode = 'fictional-project';
const emptyProjectCode = 'fictional-empty-project';
const itemStatuses = [
  { prefix: 'todo', status: 'Todo by human', storyOptionId: 'story-alpha' },
  { prefix: 'awaiting', status: 'Awaiting Owner', storyOptionId: 'story-beta' },
  {
    prefix: 'failed',
    status: 'Failed Preparation',
    storyOptionId: 'story-alpha',
  },
  { prefix: 'blocker', status: 'In Review', storyOptionId: 'story-blocker' },
  {
    prefix: 'queued',
    status: 'Awaiting Workspace',
    storyOptionId: 'story-beta',
  },
] as const;

const waitForLocalDatabase = async (page: Page) => {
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
      request.onblocked = () => resolve(false);
    });
  });
};

const seedDatabase = async (page: Page) => {
  await page.goto('/v2/icon.svg');
  await page.evaluate(() => localStorage.setItem('tdpm-console-version', 'v2'));
  await page.goto(`/v2/projects/${projectCode}`);
  await waitForLocalDatabase(page);
  await page.evaluate(
    ({ projectCode: code, emptyProjectCode, itemStatuses }) => {
      const request = indexedDB.open('tdpm-console-v2');
      const databasePromise = new Promise<IDBDatabase>((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
      });
      return databasePromise.then((database) => {
        return new Promise<void>((resolve, reject) => {
          const transaction = database.transaction(
            ['projects', 'stories', 'projectItems', 'syncCursors'],
            'readwrite',
          );
          transaction.objectStore('projects').put({
            pjcode: code,
            name: 'Fictional Operations Project',
            githubProjectUrl: `https://github.com/fictional-owner/${code}`,
            assigneeLogin: 'human-owner',
            visibleAssigneeLogins: ['human-owner'],
            workflowBlockerStoryName: 'Workflow Blocker Story',
            statusOptions: [
              { name: 'Todo by human', color: 'BLUE' },
              { name: 'Awaiting Owner', color: 'YELLOW' },
              { name: 'Failed Preparation', color: 'RED' },
              { name: 'Awaiting Workspace', color: 'GREEN' },
              { name: 'Todo', color: 'BLUE' },
              { name: 'In Review', color: 'PURPLE' },
            ],
            agentOptions: [{ name: 'agent-a', color: 'PURPLE' }],
          });
          transaction.objectStore('projects').put({
            pjcode: emptyProjectCode,
            name: 'Fictional Empty Operations Project',
            githubProjectUrl: `https://github.com/fictional-owner/${emptyProjectCode}`,
            assigneeLogin: 'human-owner',
            visibleAssigneeLogins: ['human-owner'],
            workflowBlockerStoryName: 'No Matching Workflow Blocker Story',
            statusOptions: [
              { name: 'Todo by human', color: 'BLUE' },
              { name: 'In Review', color: 'PURPLE' },
            ],
            agentOptions: [],
          });
          const stories = [
            ['story-alpha', 'Alpha Delivery Story', 'BLUE', 1],
            ['story-beta', 'Beta Operations Story', 'GREEN', 2],
            ['story-blocker', 'Workflow Blocker Story', 'RED', 3],
          ] as const;
          for (const [storyOptionId, name, color, order] of stories)
            transaction.objectStore('stories').put({
              pjcode: code,
              storyOptionId,
              name,
              color,
              description: `Fictional ${name} description`,
              order,
            });
          transaction.objectStore('stories').put({
            pjcode: emptyProjectCode,
            storyOptionId: 'empty-project-story',
            name: 'Empty Project Story',
            color: 'BLUE',
            description: 'Fictional empty project story description',
            order: 1,
          });
          const baseDate = '2026-12-24T00:00:00.000Z';
          for (const [statusIndex, status] of itemStatuses.entries()) {
            for (let itemIndex = 0; itemIndex < 40; itemIndex += 1) {
              const itemNumber = statusIndex * 40 + itemIndex + 1;
              transaction.objectStore('projectItems').put({
                pjcode: code,
                projectItemId: `item-${status.prefix}-${String(itemIndex).padStart(2, '0')}`,
                kind: itemIndex % 2 === 0 ? 'Issue' : 'PullRequest',
                number: itemNumber,
                title: `Fictional ${status.prefix} review item ${String(itemIndex).padStart(2, '0')} with operational context`,
                status: status.status,
                storyOptionId: status.storyOptionId,
                agent: status.prefix === 'awaiting' ? 'agent-a' : null,
                nextActionDate: null,
                nextActionHour: null,
                updatedAt: baseDate,
                isClosed: false,
                assigneeLogins: ['human-owner'],
                dependedIssueUrls: [],
                statusLabelTargetStatus: null,
                hasStatusLabelMismatch: false,
                repositoryNameWithOwner: `fictional-owner/long-lived-${status.prefix}-repository`,
                createdAt: baseDate,
                executiveSummary: `Fictional summary for ${status.prefix} item ${itemIndex}`,
                boardPosition: itemIndex,
              });
            }
          }
          transaction.objectStore('projectItems').put({
            pjcode: emptyProjectCode,
            projectItemId: 'empty-project-item',
            kind: 'Issue',
            number: 1,
            title: 'Fictional empty project item',
            status: 'In Review',
            storyOptionId: 'empty-project-story',
            agent: null,
            nextActionDate: null,
            nextActionHour: null,
            updatedAt: baseDate,
            isClosed: false,
            assigneeLogins: ['human-owner'],
            dependedIssueUrls: [],
            statusLabelTargetStatus: null,
            hasStatusLabelMismatch: false,
            repositoryNameWithOwner: 'fictional-owner/empty-project-repository',
            createdAt: baseDate,
            executiveSummary: null,
            boardPosition: 1,
          });
          const nonMatchingItems = [
            [
              'other-assignee',
              'Todo by human',
              'story-alpha',
              ['other'],
              false,
              [],
              null,
              false,
            ],
            [
              'closed',
              'Awaiting Owner',
              'story-beta',
              ['human-owner'],
              true,
              [],
              null,
              false,
            ],
            [
              'depended',
              'Todo by human',
              'story-alpha',
              ['human-owner'],
              false,
              ['https://fictional.invalid/dependency'],
              null,
              false,
            ],
            [
              'next-date',
              'Todo by human',
              'story-alpha',
              ['human-owner'],
              false,
              [],
              null,
              false,
            ],
            [
              'next-hour',
              'Todo by human',
              'story-alpha',
              ['human-owner'],
              false,
              [],
              18,
              false,
            ],
            [
              'other-status',
              'Done',
              'story-alpha',
              ['human-owner'],
              false,
              [],
              null,
              false,
            ],
            [
              'label-mismatch',
              'Preparation',
              'story-beta',
              ['human-owner'],
              false,
              [],
              null,
              true,
            ],
          ] as const;
          for (const [
            index,
            [
              id,
              status,
              storyOptionId,
              assigneeLogins,
              isClosed,
              dependedIssueUrls,
              nextActionHour,
              hasStatusLabelMismatch,
            ],
          ] of nonMatchingItems.entries()) {
            transaction.objectStore('projectItems').put({
              pjcode: code,
              projectItemId: `item-nonmatching-${id}`,
              kind: 'Issue',
              number: 900 + index,
              title: `Non-matching ${id} item`,
              status,
              storyOptionId,
              agent: null,
              nextActionDate:
                id === 'next-date' ? '2026-12-25T00:00:00.000Z' : null,
              nextActionHour,
              updatedAt: baseDate,
              isClosed,
              assigneeLogins,
              dependedIssueUrls,
              statusLabelTargetStatus: null,
              hasStatusLabelMismatch,
              repositoryNameWithOwner:
                'fictional-owner/non-matching-repository',
              createdAt: baseDate,
              executiveSummary: null,
              boardPosition: 900,
            });
          }
          transaction.objectStore('syncCursors').put({
            pjcode: code,
            revision: 1,
            lastFullSyncAt: baseDate,
          });
          transaction.oncomplete = () => {
            database.close();
            resolve();
          };
          transaction.onerror = () => reject(transaction.error);
        });
      });
    },
    { projectCode, emptyProjectCode, itemStatuses },
  );
};

const openItemTab = async (page: Page, name: string) => {
  await seedDatabase(page);
  await page.goto(`/v2/projects/${projectCode}`);
  await page.getByRole('link', { name }).click();
  await page.reload();
  await expect(page.locator('.console-group-header')).toHaveCount(1);
};

const openProject = async (page: Page) => {
  await seedDatabase(page);
  await page.goto(`/v2/projects/${projectCode}`);
};

test('matches V1 item tab top spacing at 412px viewport', async ({ page }) => {
  await page.setViewportSize({ width: 412, height: 915 });
  await openItemTab(page, 'Todo by human');

  const gap = await page.evaluate(() => {
    const tabs = document.querySelector('nav[aria-label="Console tabs"]');
    const groupHeader = document.querySelector('.console-group-header');
    if (
      !(tabs instanceof HTMLElement) ||
      !(groupHeader instanceof HTMLElement)
    ) {
      throw new Error('Expected the console tabs and group header');
    }
    return (
      groupHeader.getBoundingClientRect().top -
      tabs.getBoundingClientRect().bottom
    );
  });
  console.log(`412px item tab top gap: ${gap}px`);
  expect(gap).toBeGreaterThanOrEqual(11);
  expect(gap).toBeLessThanOrEqual(13);
});

test('matches V1 item tab top spacing at 1280px viewport', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openItemTab(page, 'Todo by human');

  const gap = await page.evaluate(() => {
    const tabs = document.querySelector('nav[aria-label="Console tabs"]');
    const groupHeader = document.querySelector('.console-group-header');
    if (
      !(tabs instanceof HTMLElement) ||
      !(groupHeader instanceof HTMLElement)
    ) {
      throw new Error('Expected the console tabs and group header');
    }
    return (
      groupHeader.getBoundingClientRect().top -
      tabs.getBoundingClientRect().bottom
    );
  });
  console.log(`1280px item tab top gap: ${gap}px`);
  expect(gap).toBeGreaterThanOrEqual(11);
  expect(gap).toBeLessThanOrEqual(13);
});

const expectVersionSelectorLayout = async (page: Page, width: number) => {
  const layout = await page
    .getByRole('combobox', { name: 'Console version' })
    .evaluate((select) => {
      const container = select.parentElement;
      const headerRow = container?.parentElement?.parentElement;
      if (
        !(select instanceof HTMLElement) ||
        !(container instanceof HTMLElement) ||
        !(headerRow instanceof HTMLElement)
      ) {
        throw new Error('Expected the version selector header row');
      }
      const selectRect = select.getBoundingClientRect();
      const rowRect = headerRow.getBoundingClientRect();
      const selectStyle = getComputedStyle(select);
      const lineBox = document.createElement('span');
      lineBox.textContent = 'V2';
      lineBox.style.fontFamily = selectStyle.fontFamily;
      lineBox.style.fontSize = selectStyle.fontSize;
      lineBox.style.fontWeight = selectStyle.fontWeight;
      lineBox.style.lineHeight = 'normal';
      document.body.append(lineBox);
      const lineBoxHeight = lineBox.offsetHeight;
      lineBox.remove();
      const tabs = document.querySelector('nav[aria-label="Console tabs"]');
      if (!(tabs instanceof HTMLElement)) {
        throw new Error('Expected the console tabs');
      }
      const tabsRect = tabs.getBoundingClientRect();
      return {
        selectTop: selectRect.top,
        selectBottom: selectRect.bottom,
        selectClientHeight: select.clientHeight,
        lineBoxHeight,
        headerTop: rowRect.top,
        headerBottom: rowRect.bottom,
        tabsTop: tabsRect.top,
      };
    });
  console.log(`${width}px version selector layout: ${JSON.stringify(layout)}`);
  expect(layout.selectClientHeight).toBeGreaterThanOrEqual(
    layout.lineBoxHeight - 1,
  );
  expect(layout.selectTop).toBeGreaterThanOrEqual(layout.headerTop - 0.5);
  expect(layout.selectBottom).toBeLessThanOrEqual(layout.tabsTop + 0.5);
  if (width === 412) {
    expect(layout.headerBottom - layout.headerTop).toBeCloseTo(24.1875, 1);
  }
};

test('keeps the version selector fully visible at 412px viewport', async ({
  page,
}) => {
  await page.setViewportSize({ width: 412, height: 915 });
  await openProject(page);
  await expectVersionSelectorLayout(page, 412);
});

test('keeps the version selector fully visible at 1280px viewport', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await openProject(page);
  await expectVersionSelectorLayout(page, 1280);
});
