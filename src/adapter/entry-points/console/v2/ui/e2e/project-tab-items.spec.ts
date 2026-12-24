import { expect, type Page, test } from '@playwright/test';

const projectCode = 'fictional-project';
const itemStatuses = [
  { prefix: 'todo', status: 'Todo by human', storyOptionId: 'story-alpha' },
  { prefix: 'awaiting', status: 'Awaiting Owner', storyOptionId: 'story-beta' },
  {
    prefix: 'failed',
    status: 'Failed Preparation',
    storyOptionId: 'story-alpha',
  },
  { prefix: 'blocker', status: 'Todo', storyOptionId: 'story-blocker' },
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
    ({ projectCode: code, itemStatuses }) => {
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
            ],
            agentOptions: [{ name: 'agent-a', color: 'PURPLE' }],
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
    { projectCode, itemStatuses },
  );
};

const expectRowsInOrder = async (page: Page, expectedPrefix: string) => {
  const ids = await page
    .locator('[data-item-id]')
    .evaluateAll((elements) =>
      elements.map((element) => element.getAttribute('data-item-id')),
    );
  expect(ids).toEqual(
    Array.from(
      { length: 40 },
      (_, itemIndex) =>
        `item-${expectedPrefix}-${String(itemIndex).padStart(2, '0')}`,
    ),
  );
};

const openTab = async (
  page: Page,
  name: string,
  prefix: string,
  storyName: string,
) => {
  await page.getByRole('link', { name }).click();
  await expect(page.getByTestId('item-row')).toHaveCount(40);
  await expectRowsInOrder(page, prefix);
  await expect(page.getByTestId('story-group')).toContainText(storyName);
};

const expectNoOkAndAwaitingWorkspaceButton = async (page: Page) => {
  await expect(
    page.getByRole('button', { name: 'ok & Awaiting Workspace' }),
  ).toHaveCount(0);
};

test('lists all item tabs, pins the drawn screen, and redraws ok and undo within 50ms', async ({
  page,
}) => {
  await seedDatabase(page);
  await page.goto(`/v2/projects/${projectCode}`);
  await openTab(page, 'Todo by human', 'todo', 'Alpha Delivery Story');
  await expectNoOkAndAwaitingWorkspaceButton(page);
  await openTab(page, 'Awaiting Owner', 'awaiting', 'Beta Operations Story');
  await expect(
    page.getByRole('button', { name: 'ok & Awaiting Workspace' }),
  ).toHaveCount(40);
  await openTab(page, 'Failed Preparation', 'failed', 'Alpha Delivery Story');
  await expectNoOkAndAwaitingWorkspaceButton(page);
  await openTab(page, 'Workflow Blocker', 'blocker', 'Workflow Blocker Story');
  await expectNoOkAndAwaitingWorkspaceButton(page);
  await openTab(page, 'Queued', 'queued', 'Beta Operations Story');
  await expectNoOkAndAwaitingWorkspaceButton(page);
  await page.getByRole('link', { name: 'Todo by human' }).click();
  await expect(page.getByTestId('item-row')).toHaveCount(40);
  await page
    .locator('[data-item-id="item-todo-00"]')
    .getByTestId('item-row')
    .click();
  await expect(page).toHaveURL(
    new RegExp(`/v2/projects/${projectCode}/items/item-todo-00$`),
  );
  await page.goBack();
  await expect(page.getByTestId('item-row')).toHaveCount(40);

  await page.evaluate(() => {
    const request = indexedDB.open('tdpm-console-v2');
    request.onsuccess = () => {
      const database = request.result;
      const transaction = database.transaction('projectItems', 'readwrite');
      const store = transaction.objectStore('projectItems');
      const key = ['fictional-project', 'item-todo-00'];
      const getRequest = store.get(key);
      getRequest.onsuccess = () => {
        const row = getRequest.result;
        row.title = 'Changed after the screen was drawn';
        store.put(row);
      };
      transaction.oncomplete = () => database.close();
    };
  });
  await page.waitForTimeout(100);
  await expect(page.locator('[data-item-id="item-todo-00"]')).toContainText(
    'Fictional todo review item 00',
  );

  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  await page.getByRole('link', { name: 'Awaiting Owner' }).click();
  await expect(page.getByTestId('item-row')).toHaveCount(40);
  const okElapsed = await page.evaluate(() => {
    const clickElement = (selector: string) => {
      const element = document.querySelector(selector);
      if (!(element instanceof HTMLElement)) {
        throw new Error(`Expected an HTMLElement for selector: ${selector}`);
      }
      element.click();
    };
    const start = performance.now();
    return new Promise<number>((resolve) => {
      const observer = new MutationObserver(() => {
        if (!document.querySelector('[data-item-id="item-awaiting-00"]')) {
          observer.disconnect();
          resolve(performance.now() - start);
        }
      });
      observer.observe(document.body, { childList: true, subtree: true });
      clickElement(
        '[data-item-id="item-awaiting-00"] button[aria-label="ok & Awaiting Workspace"]',
      );
    });
  });
  expect(okElapsed).toBeLessThanOrEqual(50);
  await expect(page.getByRole('button', { name: 'Undo' })).toBeVisible();
  const undoElapsed = await page.evaluate(() => {
    const start = performance.now();
    return new Promise<number>((resolve) => {
      const observer = new MutationObserver(() => {
        if (document.querySelector('[data-item-id="item-awaiting-00"]')) {
          observer.disconnect();
          resolve(performance.now() - start);
        }
      });
      observer.observe(document.body, { childList: true, subtree: true });
      const undoButton = Array.from(document.querySelectorAll('button')).find(
        (button) => button.textContent?.trim() === 'Undo',
      );
      if (!(undoButton instanceof HTMLElement)) {
        throw new Error('Expected the Undo button');
      }
      undoButton.click();
    });
  });
  expect(undoElapsed).toBeLessThanOrEqual(50);
  await expect(page.getByTestId('item-row')).toHaveCount(40);
});
