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

const v1StatusBadge = {
  padding: '0px 6px',
  fontSize: '11.25px',
  lineHeight: 'normal',
  borderRadius: '6px',
  borderColor: 'rgb(56, 139, 253)',
  backgroundColor: 'rgba(56, 139, 253, 0.1)',
  color: 'rgb(56, 139, 253)',
};

const v1AwaitingOwnerGaps = {
  summaryToAction: 0,
  actionToStoryBorder: 0,
};

const v1UndoDismissButton = {
  text: '✕',
  width: 34.203125,
  height: 22,
};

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

const expectRowsInOrder = async (page: Page, expectedPrefix: string) => {
  const ids = await page
    .getByTestId('item-row')
    .evaluateAll((rows) =>
      rows.map((row) =>
        row.closest('[data-item-id]')?.getAttribute('data-item-id'),
      ),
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
  expectedCount = 40,
) => {
  await page.getByRole('link', { name }).click();
  await expect(page.getByTestId('item-row')).toHaveCount(expectedCount);
  if (expectedCount > 0) {
    await expectRowsInOrder(page, prefix);
    await expect(page.getByTestId('story-group')).toContainText(storyName);
  } else {
    await expect(page.getByText('No items')).toBeVisible();
  }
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
  await openTab(
    page,
    'Workflow Blocker',
    'blocker',
    'Workflow Blocker Story',
    40,
  );
  await expectNoOkAndAwaitingWorkspaceButton(page);
  await openTab(page, 'Queued', 'queued', 'Beta Operations Story');
  await expectNoOkAndAwaitingWorkspaceButton(page);
  await page.goto(`/v2/projects/${emptyProjectCode}`);
  await page.getByRole('link', { name: 'Workflow Blocker' }).click();
  await expect(page.getByTestId('item-row')).toHaveCount(0);
  await expect(page.getByText('No items')).toBeVisible();
  await page.goto(`/v2/projects/${projectCode}`);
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
        if (
          document.querySelectorAll('[data-testid="item-row"]').length === 39 &&
          !document.body.textContent?.includes(
            'Fictional awaiting review item 00',
          )
        ) {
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
  await expect(page.getByTestId('item-row')).toHaveCount(39);
  await expect(page.getByText('Fictional awaiting review item 00')).toHaveCount(
    0,
  );
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          new Promise<{
            pending: { kind: string; projectItemId: string };
            value: { statusName: string; commentBody: string | null };
          } | null>((resolve, reject) => {
            const request = indexedDB.open('tdpm-console-v2');
            request.onerror = () => reject(request.error);
            request.onsuccess = () => {
              const database = request.result;
              const transaction = database.transaction(
                'pendingOperations',
                'readonly',
              );
              const getAll = transaction
                .objectStore('pendingOperations')
                .getAll();
              getAll.onsuccess = () => {
                database.close();
                const pending = getAll.result.find(
                  (row: { pjcode: string; projectItemId: string }) =>
                    row.pjcode === 'fictional-project' &&
                    row.projectItemId === 'item-awaiting-00',
                ) as
                  | { kind: string; projectItemId: string; valueJson: string }
                  | undefined;
                resolve(
                  pending
                    ? {
                        pending,
                        value: JSON.parse(pending.valueJson) as {
                          statusName: string;
                          commentBody: string | null;
                        },
                      }
                    : null,
                );
              };
              getAll.onerror = () => reject(getAll.error);
            };
          }),
      ),
    )
    .toMatchObject({
      pending: {
        kind: 'Status',
        projectItemId: 'item-awaiting-00',
      },
      value: {
        statusName: 'Awaiting Workspace',
        commentBody: 'ok',
      },
    });
  await expect(page.getByRole('button', { name: 'Undo' })).toBeVisible();
  const undoElapsed = await page.evaluate(() => {
    const start = performance.now();
    return new Promise<number>((resolve) => {
      const observer = new MutationObserver(() => {
        if (
          document.querySelectorAll('[data-testid="item-row"]').length === 40 &&
          document.body.textContent?.includes(
            'Fictional awaiting review item 00',
          )
        ) {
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
  await expect(
    page.getByText('Fictional awaiting review item 00'),
  ).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(
        (code) =>
          new Promise<Array<{ pjcode: string; projectItemId: string }>>(
            (resolve, reject) => {
              const request = indexedDB.open('tdpm-console-v2');
              request.onerror = () => reject(request.error);
              request.onsuccess = () => {
                const database = request.result;
                const transaction = database.transaction(
                  'pendingOperations',
                  'readonly',
                );
                const getAll = transaction
                  .objectStore('pendingOperations')
                  .getAll();
                getAll.onsuccess = () => {
                  database.close();
                  resolve(
                    (
                      getAll.result as Array<{
                        pjcode: string;
                        projectItemId: string;
                      }>
                    ).filter(
                      (row) =>
                        row.pjcode === code &&
                        row.projectItemId === 'item-awaiting-00',
                    ),
                  );
                };
                getAll.onerror = () => reject(getAll.error);
              };
            },
          ),
        projectCode,
      ),
    )
    .toEqual([]);
});

test('uses current row values after submitting a different row', async ({
  page,
}) => {
  await seedDatabase(page);
  await page.goto(`/v2/projects/${projectCode}`);
  await openTab(page, 'Awaiting Owner', 'awaiting', 'Beta Operations Story');

  await page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const request = indexedDB.open('tdpm-console-v2');
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const database = request.result;
          const transaction = database.transaction('projectItems', 'readwrite');
          const store = transaction.objectStore('projectItems');
          const getRequest = store.get([
            'fictional-project',
            'item-awaiting-01',
          ]);
          getRequest.onerror = () => reject(getRequest.error);
          getRequest.onsuccess = () => {
            const row = getRequest.result;
            row.agent = 'agent-b';
            store.put(row);
          };
          transaction.oncomplete = () => {
            database.close();
            resolve();
          };
          transaction.onerror = () => reject(transaction.error);
        };
      }),
  );

  await page
    .locator('[data-item-id="item-awaiting-00"]')
    .getByRole('button', { name: 'ok & Awaiting Workspace' })
    .click();
  await expect(page.locator('[data-item-id="item-awaiting-00"]')).toHaveCount(
    0,
  );
  await expect(page.locator('[data-item-id="item-awaiting-01"]')).toContainText(
    'agent-b',
  );
});

test('keeps both rows hidden when two ok actions are clicked back to back', async ({
  page,
}) => {
  await seedDatabase(page);
  await page.goto(`/v2/projects/${projectCode}`);
  await openTab(page, 'Awaiting Owner', 'awaiting', 'Beta Operations Story');

  const states = await page.evaluate(() => {
    const observed: string[][] = [];
    const readVisibleIds = () =>
      Array.from(document.querySelectorAll<HTMLElement>('[data-item-id]'))
        .filter((row) => row.querySelector('[data-testid="item-row"]'))
        .map((row) => row.dataset.itemId ?? '');
    const observer = new MutationObserver(() =>
      observed.push(readVisibleIds()),
    );
    observer.observe(document.body, { childList: true, subtree: true });
    const click = (id: string) => {
      const button = document.querySelector<HTMLElement>(
        `[data-item-id="${id}"] button[aria-label="ok & Awaiting Workspace"]`,
      );
      if (!button) throw new Error(`Missing ok button for ${id}`);
      button.click();
    };
    click('item-awaiting-00');
    click('item-awaiting-01');
    return new Promise<string[][]>((resolve) =>
      window.setTimeout(() => {
        observer.disconnect();
        resolve(observed.concat([readVisibleIds()]));
      }, 300),
    );
  });

  for (const visibleIds of states) {
    expect(visibleIds).not.toContain('item-awaiting-00');
    expect(visibleIds).not.toContain('item-awaiting-01');
  }
  await expect(page.locator('[data-item-id="item-awaiting-00"]')).toHaveCount(
    0,
  );
  await expect(page.locator('[data-item-id="item-awaiting-01"]')).toHaveCount(
    0,
  );
  const pendingOperations = await page.evaluate(
    (code) =>
      new Promise<
        Array<{
          projectItemId: string;
          kind: string;
          value: { statusName: string; commentBody: string | null };
        }>
      >((resolve, reject) => {
        const request = indexedDB.open('tdpm-console-v2');
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const database = request.result;
          const transaction = database.transaction(
            'pendingOperations',
            'readonly',
          );
          const getAll = transaction.objectStore('pendingOperations').getAll();
          getAll.onerror = () => reject(getAll.error);
          getAll.onsuccess = () => {
            database.close();
            resolve(
              getAll.result
                .filter((row: { pjcode: string }) => row.pjcode === code)
                .map(
                  (row: {
                    projectItemId: string;
                    kind: string;
                    valueJson: string;
                  }) => ({
                    projectItemId: row.projectItemId,
                    kind: row.kind,
                    value: JSON.parse(row.valueJson) as {
                      statusName: string;
                      commentBody: string | null;
                    },
                  }),
                ),
            );
          };
        };
      }),
    projectCode,
  );
  expect(pendingOperations).toEqual(
    expect.arrayContaining([
      {
        projectItemId: 'item-awaiting-00',
        kind: 'Status',
        value: expect.objectContaining({
          statusName: 'Awaiting Workspace',
          commentBody: 'ok',
        }),
      },
      {
        projectItemId: 'item-awaiting-01',
        kind: 'Status',
        value: expect.objectContaining({
          statusName: 'Awaiting Workspace',
          commentBody: 'ok',
        }),
      },
    ]),
  );
});

test('restores a row and reports a failed save', async ({ page }) => {
  await page.addInitScript(() => {
    const originalTransaction = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function (...args) {
      const storeNames = args[0];
      const mode = args[1];
      const names =
        typeof storeNames === 'string' ? [storeNames] : Array.from(storeNames);
      if (mode === 'readwrite' && names.includes('pendingOperations')) {
        throw new Error('pending operation storage unavailable');
      }
      return originalTransaction.apply(this, args);
    };
  });
  await seedDatabase(page);
  await page.goto(`/v2/projects/${projectCode}`);
  await openTab(page, 'Awaiting Owner', 'awaiting', 'Beta Operations Story');

  await page
    .locator('[data-item-id="item-awaiting-00"]')
    .getByRole('button', { name: 'ok & Awaiting Workspace' })
    .click();

  await expect(page.locator('[data-item-id="item-awaiting-00"]')).toHaveCount(
    1,
  );
  await expect(page.getByRole('alert')).toHaveText(
    'Failed to save: pending operation storage unavailable',
  );
});

test('matches V1 status badge presentation', async ({ page }) => {
  await page.setViewportSize({ width: 412, height: 915 });
  await seedDatabase(page);
  await page.goto(`/v2/projects/${projectCode}`);
  await openTab(page, 'Todo by human', 'todo', 'Alpha Delivery Story');

  const badge = page
    .locator('[data-item-id="item-todo-00"]')
    .locator('.console-item-status-badge');
  await expect(badge).toHaveCount(1);
  await expect(badge).toHaveCSS('padding', v1StatusBadge.padding);
  await expect(badge).toHaveCSS('font-size', v1StatusBadge.fontSize);
  await expect(badge).toHaveCSS('line-height', v1StatusBadge.lineHeight);
  await expect(badge).toHaveCSS('border-radius', v1StatusBadge.borderRadius);
  await expect(badge).toHaveCSS('border-color', v1StatusBadge.borderColor);
  await expect(badge).toHaveCSS(
    'background-color',
    v1StatusBadge.backgroundColor,
  );
  await expect(badge).toHaveCSS('color', v1StatusBadge.color);
});

test('matches V1 Awaiting Owner vertical gaps', async ({ page }) => {
  await page.setViewportSize({ width: 412, height: 915 });
  await seedDatabase(page);
  await page.goto(`/v2/projects/${projectCode}`);
  await openTab(page, 'Awaiting Owner', 'awaiting', 'Beta Operations Story');

  const gaps = await page
    .locator('[data-item-id="item-awaiting-00"]')
    .evaluate((row) => {
      const summary = row.querySelector('.console-item-executive-summary');
      const action = row.querySelector('.console-op-button');
      if (
        !(summary instanceof HTMLElement) ||
        !(action instanceof HTMLElement)
      ) {
        throw new Error('Expected the summary and action button');
      }
      const summaryRect = summary.getBoundingClientRect();
      const actionRect = action.getBoundingClientRect();
      const rowRect = row.getBoundingClientRect();
      const styles = getComputedStyle(row);
      return {
        summaryToAction: actionRect.top - summaryRect.bottom,
        actionToStoryBorder:
          rowRect.bottom -
          actionRect.bottom -
          Number.parseFloat(styles.borderBottomWidth),
      };
    });

  expect(gaps).toEqual(v1AwaitingOwnerGaps);
});

test('matches V1 undo toast dismiss button content and size', async ({
  page,
}) => {
  await page.setViewportSize({ width: 412, height: 915 });
  await seedDatabase(page);
  await page.goto(`/v2/projects/${projectCode}`);
  await openTab(page, 'Awaiting Owner', 'awaiting', 'Beta Operations Story');
  await page
    .locator('[data-item-id="item-awaiting-00"]')
    .getByRole('button', { name: 'ok & Awaiting Workspace' })
    .click();

  const dismissButton = page.locator('.console-undo-toast-dismiss');
  await expect(dismissButton).toHaveCount(1);
  await expect(dismissButton).toHaveText(v1UndoDismissButton.text);
  const dismissButtonRect = await dismissButton.evaluate((button) => {
    const { width, height } = button.getBoundingClientRect();
    return { width, height };
  });
  expect(dismissButtonRect).toEqual({
    width: v1UndoDismissButton.width,
    height: v1UndoDismissButton.height,
  });
  await expect(page.locator('.console-undo-toast')).toHaveJSProperty(
    'offsetHeight',
    52,
  );
});

test('matches V1 item tab font sizes at a 1280px viewport', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await seedDatabase(page);
  await page.goto(`/v2/projects/${projectCode}`);
  await openTab(page, 'Awaiting Owner', 'awaiting', 'Beta Operations Story');

  await expect(
    page.locator(
      '[data-item-id="item-awaiting-00"] .console-item-status-badge',
    ),
  ).toHaveCSS('font-size', '19.5px');
  await expect(page.locator('.console-group-count')).toHaveCSS(
    'font-size',
    '19.5px',
  );

  await page
    .locator('[data-item-id="item-awaiting-00"]')
    .getByRole('button', { name: 'ok & Awaiting Workspace' })
    .click();
  await expect(page.locator('.console-undo-toast-dismiss')).toHaveCSS(
    'font-size',
    '21.125px',
  );
});

test('matches V1 queued item badge presentation at a 1280px viewport', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await seedDatabase(page);
  await page.goto(`/v2/projects/${projectCode}`);
  await openTab(page, 'Queued', 'queued', 'Beta Operations Story');

  const badge = page.locator('.console-queued-item-badge').first();
  await expect(badge).toHaveCSS('font-size', '11px');
  await expect(badge).toHaveCSS('padding', '0px 4px');
});
