import { readFileSync } from 'node:fs';
import { expect, type Locator, type Page, test } from '@playwright/test';

test.use({ serviceWorkers: 'block' });

const projectCode = 'fictional-project';
const projectItemId = 'fictional-pull-request';
const issueItemId = 'fictional-issue';
const detailPath = `/v2/api/projects/${projectCode}/items/${projectItemId}/detail`;
const detailUrl = `/v2/projects/${projectCode}/items/${projectItemId}?k=fictional-token`;
const issueDetailUrl = `/v2/projects/${projectCode}/items/${issueItemId}?k=fictional-token`;

const waitForLocalDatabase = async (page: Page) => {
  await page.waitForFunction(async () => {
    const databases = await indexedDB.databases();
    if (!databases.some(({ name }) => name === 'tdpm-console-v2')) return false;
    return new Promise<boolean>((resolve) => {
      const request = indexedDB.open('tdpm-console-v2');
      request.onsuccess = () => {
        const database = request.result;
        const ready = database.objectStoreNames.contains('pendingOperations');
        database.close();
        resolve(ready);
      };
      request.onerror = () => resolve(false);
    });
  });
};

const seedLocalDatabase = async (
  page: Page,
  seededBody = '**Stored body text**',
  seededLatestComment = 'Latest fictional comment',
  seededIssueOperationsEnabled = true,
) => {
  await page.goto('/v2/icon.svg');
  await page.evaluate(() => {
    localStorage.setItem('tdpm-console-version', 'v2');
    localStorage.setItem('tdpm-console-v2-token', 'fictional-token');
    localStorage.setItem(
      'tdpm-console-v2-comment-fold-settings',
      JSON.stringify({ oldestCount: 1, latestCount: 1 }),
    );
  });
  await page.goto('./');
  await waitForLocalDatabase(page);
  await page.evaluate(
    async ({
      seededProjectCode,
      seededProjectItemId,
      seededBody,
      seededLatestComment,
      seededIssueOperationsEnabled,
    }) => {
      await new Promise<void>((resolve, reject) => {
        const request = indexedDB.open('tdpm-console-v2');
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const database = request.result;
          const transaction = database.transaction(
            [
              'projects',
              'projectItems',
              'projectItemDetails',
              'comments',
              'pendingOperations',
              'stories',
            ],
            'readwrite',
          );
          const pendingOperations =
            transaction.objectStore('pendingOperations');
          const pendingRequest = pendingOperations.getAll();
          pendingRequest.onsuccess = () => {
            for (const row of pendingRequest.result) {
              if (row.pjcode === seededProjectCode) {
                pendingOperations.delete([row.pjcode, row.operationId]);
              }
            }
          };
          transaction.objectStore('projects').put({
            pjcode: seededProjectCode,
            name: 'Fictional Project',
            githubProjectUrl: 'https://github.com/example/fictitious',
            statusOptions: [
              { name: 'Awaiting Workspace', color: 'BLUE' },
              { name: 'In Tmux by human', color: 'GRAY' },
              { name: 'Todo by human', color: 'GRAY' },
            ],
            agentOptions: [{ name: 'fictional-agent', color: 'GRAY' }],
          });
          transaction.objectStore('stories').put({
            pjcode: seededProjectCode,
            storyOptionId: 'fictional-story',
            name: 'Fictional story',
            color: 'BLUE',
            description: 'Fictional story option',
            order: 0,
          });
          transaction.objectStore('projectItems').put({
            pjcode: seededProjectCode,
            projectItemId: seededProjectItemId,
            kind: 'PullRequest',
            number: 42,
            title: 'Fictional pull request',
            status: 'In Progress',
            storyOptionId: null,
            agent: null,
            nextActionDate: null,
            nextActionHour: null,
            updatedAt: '2026-12-25T00:00:00.000Z',
            isClosed: false,
            assigneeLogins: [],
            dependedIssueUrls: [],
            statusLabelTargetStatus: null,
            hasStatusLabelMismatch: false,
          });
          transaction.objectStore('projectItems').put({
            pjcode: seededProjectCode,
            projectItemId: 'fictional-issue',
            kind: 'Issue',
            number: 43,
            title: 'Fictional issue',
            status: 'In Progress',
            storyOptionId: null,
            agent: null,
            nextActionDate: null,
            nextActionHour: null,
            updatedAt: '2026-12-25T00:00:00.000Z',
            isClosed: false,
            assigneeLogins: [],
            dependedIssueUrls: [],
            statusLabelTargetStatus: null,
            hasStatusLabelMismatch: false,
          });
          transaction.objectStore('projectItemDetails').put({
            projectItemId: seededProjectItemId,
            issueOperationsEnabled: seededIssueOperationsEnabled,
            title: 'Fictional pull request',
            body: seededBody,
            updatedAt: '2026-12-25T00:00:00.000Z',
            url: 'https://github.com/example/fictitious/pull/42',
            labels: ['fictional-label'],
            state: 'open',
            stateReason: null,
            crossReferences: [],
            pullRequest: {
              mergeStatus: null,
              files: [
                {
                  path: 'src/fictional.ts',
                  additions: 4,
                  deletions: 1,
                  status: 'modified',
                  patch: '@@ fictional @@',
                  rawUrl: null,
                },
              ],
              commits: [
                {
                  sha: 'fictional-sha',
                  message: 'Fictional commit',
                  author: 'fictional-author',
                  authoredAt: '2026-12-24T12:00:00.000Z',
                },
              ],
            },
            relatedPullRequests: [],
          });
          transaction.objectStore('projectItemDetails').put({
            projectItemId: 'fictional-issue',
            issueOperationsEnabled: seededIssueOperationsEnabled,
            title: 'Fictional issue',
            body: '**Fictional issue body**',
            updatedAt: '2026-12-25T00:00:00.000Z',
            url: 'https://github.com/example/fictitious/issues/43',
            labels: ['fictional-issue-label'],
            state: 'open',
            stateReason: null,
            crossReferences: [],
            pullRequest: null,
            relatedPullRequests: [],
          });
          for (const [commentId, body, createdAt] of [
            [
              'fictional-comment-1',
              'Oldest fictional comment',
              '2026-12-24T01:00:00.000Z',
            ],
            [
              'fictional-comment-2',
              'Folded fictional comment',
              '2026-12-24T02:00:00.000Z',
            ],
            [
              'fictional-comment-3',
              seededLatestComment,
              '2026-12-24T03:00:00.000Z',
            ],
          ]) {
            transaction.objectStore('comments').put({
              projectItemId: seededProjectItemId,
              commentId,
              author: 'fictional-author',
              body,
              createdAt,
            });
          }
          transaction.oncomplete = () => {
            database.close();
            resolve();
          };
          transaction.onerror = () => reject(transaction.error);
        };
      });
    },
    {
      seededProjectCode: projectCode,
      seededProjectItemId: projectItemId,
      seededBody,
      seededLatestComment,
      seededIssueOperationsEnabled,
    },
  );
};

const readPendingOperations = async (page: Page) =>
  page.evaluate(async (seededProjectCode) => {
    const request = indexedDB.open('tdpm-console-v2');
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const transaction = database.transaction('pendingOperations', 'readonly');
    const rows = await new Promise<Record<string, unknown>[]>(
      (resolve, reject) => {
        const getRequest = transaction
          .objectStore('pendingOperations')
          .getAll();
        getRequest.onsuccess = () => resolve(getRequest.result);
        getRequest.onerror = () => reject(getRequest.error);
      },
    );
    database.close();
    return rows.filter((row) => row.pjcode === seededProjectCode);
  }, projectCode);

const installSubmitMeasurement = async (page: Page, reflection: string) => {
  await page.evaluate((expectedReflection) => {
    const measurements: number[] = [];
    (window as Window & { submitMeasurements?: number[] }).submitMeasurements =
      measurements;
    const ownText = (element: Element) =>
      [...element.childNodes]
        .filter((node) => node.nodeType === Node.TEXT_NODE)
        .map((node) => node.textContent ?? '')
        .join('')
        .trim();
    const hasReflection = () =>
      [...document.querySelectorAll('*')].some(
        (element) =>
          (element.children.length === 0 &&
            element.textContent?.trim() === expectedReflection) ||
          ownText(element) === expectedReflection,
      );
    const startMeasurement = (event: Event) => {
      if (!(event.target instanceof HTMLElement)) return;
      const control = event.target.closest('button, select');
      if (
        control === null ||
        (control instanceof HTMLButtonElement && control.disabled)
      )
        return;
      const startedAt = performance.now();
      const observer = new MutationObserver(() => {
        if (!hasReflection()) return;
        measurements.push(performance.now() - startedAt);
        observer.disconnect();
      });
      observer.observe(document.body, {
        subtree: true,
        childList: true,
        attributes: true,
        characterData: true,
      });
    };
    document.addEventListener('click', startMeasurement, true);
    document.addEventListener('change', startMeasurement, true);
  }, reflection);
};

const assertSubmit = async (
  page: Page,
  label: string,
  kind: string,
  reflection: string,
) => {
  const before = await readPendingOperations(page);
  await installSubmitMeasurement(page, reflection);
  const button = page.getByRole('button', { name: label, exact: true });
  await expect(button).toBeVisible({ timeout: 3000 });
  await button.click();
  await expect(page.getByText(reflection, { exact: true })).toBeVisible();
  await expect
    .poll(() => readPendingOperations(page), { timeout: 3000 })
    .toHaveLength(before.length + 1);
  const after = await readPendingOperations(page);
  const previousIds = new Set(before.map((row) => row.operationId));
  const newRows = after.filter((row) => !previousIds.has(row.operationId));
  expect(newRows).toHaveLength(1);
  expect(newRows[0]?.kind).toBe(kind);
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as Window & { submitMeasurements?: number[] })
            .submitMeasurements ?? [],
      ),
    )
    .not.toHaveLength(0);
  const measurements = await page.evaluate(
    () =>
      (window as Window & { submitMeasurements?: number[] })
        .submitMeasurements ?? [],
  );
  expect(measurements.at(-1)).toBeLessThanOrEqual(50);
};

const assertSelectSubmit = async (
  page: Page,
  label: string,
  optionLabel: string,
  kind: string,
  reflection: string,
) => {
  const before = await readPendingOperations(page);
  await installSubmitMeasurement(page, reflection);
  const combobox = page.getByRole('combobox', { name: label, exact: true });
  await expect(combobox).toBeVisible({ timeout: 3000 });
  await combobox.selectOption({ label: optionLabel });
  await expect(page.getByText(reflection, { exact: true })).toBeVisible();
  await expect
    .poll(() => readPendingOperations(page), { timeout: 3000 })
    .toHaveLength(before.length + 1);
  const after = await readPendingOperations(page);
  const previousIds = new Set(before.map((row) => row.operationId));
  const newRows = after.filter((row) => !previousIds.has(row.operationId));
  expect(newRows).toHaveLength(1);
  expect(newRows[0]?.kind).toBe(kind);
  const measurements = await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as Window & { submitMeasurements?: number[] })
            .submitMeasurements ?? [],
      ),
    )
    .not.toHaveLength(0)
    .then(() =>
      page.evaluate(
        () =>
          (window as Window & { submitMeasurements?: number[] })
            .submitMeasurements ?? [],
      ),
    );
  expect(measurements.at(-1)).toBeLessThanOrEqual(50);
};

const assertMultiSubmit = async (
  page: Page,
  label: string,
  kinds: string[],
  reflection: string,
) => {
  const before = await readPendingOperations(page);
  await installSubmitMeasurement(page, reflection);
  const button = page.getByRole('button', { name: label, exact: true });
  await expect(button).toBeVisible({ timeout: 3000 });
  await button.click();
  await expect(page.getByText(reflection, { exact: true })).toBeVisible();
  await expect
    .poll(() => readPendingOperations(page), { timeout: 3000 })
    .toHaveLength(before.length + kinds.length);
  const after = await readPendingOperations(page);
  const previousIds = new Set(before.map((row) => row.operationId));
  const newKinds = after
    .filter((row) => !previousIds.has(row.operationId))
    .map((row) => row.kind)
    .sort();
  expect(newKinds).toEqual([...kinds].sort());
  const measurements = await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as Window & { submitMeasurements?: number[] })
            .submitMeasurements ?? [],
      ),
    )
    .not.toHaveLength(0)
    .then(() =>
      page.evaluate(
        () =>
          (window as Window & { submitMeasurements?: number[] })
            .submitMeasurements ?? [],
      ),
    );
  expect(measurements.at(-1)).toBeLessThanOrEqual(50);
};

test.beforeEach(async ({ page }) => {
  await page.route(`**${detailPath}*`, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        projectItemId,
        issueOperationsEnabled: true,
        url: 'https://github.com/example/fictitious/pull/42',
        title: 'Server title',
        body: 'Changed server body',
        labels: ['server-label'],
        state: 'open',
        stateReason: null,
        crossReferences: [],
        pullRequest: null,
        relatedPullRequests: [],
        updatedAt: '2026-12-25T01:00:00.000Z',
        comments: [],
      }),
    });
  });
  await page.route(
    `**/v2/api/projects/${projectCode}/items/${issueItemId}/detail*`,
    async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          projectItemId: issueItemId,
          issueOperationsEnabled: true,
          url: 'https://github.com/example/fictitious/issues/43',
          title: 'Fictional issue',
          body: '**Fictional issue body**',
          labels: ['fictional-issue-label'],
          state: 'open',
          stateReason: null,
          crossReferences: [],
          pullRequest: null,
          relatedPullRequests: [],
          updatedAt: '2026-12-25T01:00:00.000Z',
          comments: [],
        }),
      });
    },
  );
});

test('displays stored detail and ignores background updates', async ({
  page,
}) => {
  await seedLocalDatabase(page);
  await page.goto(detailUrl);
  await expect(
    page.getByRole('heading', {
      name: 'Fictional pull request Edit title PR #42',
      exact: true,
    }),
  ).toBeVisible();
  const descriptionPanel = page.getByRole('button', {
    name: '▸ Description',
    exact: true,
  });
  await expect(descriptionPanel).toHaveAttribute('aria-expanded', 'false');
  await descriptionPanel.click();
  await expect(
    page.locator('strong', { hasText: 'Stored body text' }),
  ).toBeVisible();
  await expect(
    page.getByText('**Stored body text**', { exact: true }),
  ).toBeHidden();
  await expect(page.getByText('fictional-label')).toBeVisible();
  await expect(page.getByText('In Progress')).toBeVisible();
  await expect(page.getByText('src/fictional.ts')).toBeVisible();
  await expect(page.getByText('Fictional commit')).toBeVisible();
  await expect(page.getByText('Oldest fictional comment')).toBeVisible();
  await expect(page.getByText('Latest fictional comment')).toBeVisible();
  await expect(page.locator('.console-comment-author')).toHaveCount(3);
  await expect(page.locator('.console-comment-time')).toHaveCount(3);
  await expect(page.getByText('Folded fictional comment')).toBeHidden();
  await page
    .getByRole('button', { name: 'Show all 3 comments', exact: true })
    .click();
  await expect(page.getByText('Folded fictional comment')).toBeVisible();
  await expect(
    page.getByRole('button', { name: '+1h', exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Close', exact: true }),
  ).toBeVisible();
  await page.waitForTimeout(100);
  await expect(
    page.locator('strong', { hasText: 'Stored body text' }),
  ).toBeVisible();
  await expect(page.getByText('Changed server body')).toBeHidden();

  await seedLocalDatabase(page);
  await page.goto(issueDetailUrl);
  await expect(
    page.getByRole('heading', {
      name: 'Fictional issue Edit title #43',
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Unnecessary', exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole('button', { name: 'Approve & Merge', exact: true }),
  ).toHaveCount(0);
  await expect(
    page.getByRole('button', { name: '+1w', exact: true }),
  ).toBeVisible();
});

test('submits snooze and status actions', async ({ page }) => {
  const client = await page.context().newCDPSession(page);
  await client.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  const submitActions = [
    {
      label: '+1h',
      kind: 'NextActionHour',
      reflection: 'Next Action Hour +1h',
    },
    {
      label: '+3h',
      kind: 'NextActionHour',
      reflection: 'Next Action Hour +3h',
    },
    {
      label: '+6h',
      kind: 'NextActionHour',
      reflection: 'Next Action Hour +6h',
    },
    {
      label: '+1d',
      kind: 'NextActionDate',
      reflection: 'Next Action Date +1d',
    },
    {
      label: '+2d',
      kind: 'NextActionDate',
      reflection: 'Next Action Date +2d',
    },
    {
      label: '+3d',
      kind: 'NextActionDate',
      reflection: 'Next Action Date +3d',
    },
    {
      label: '+5d',
      kind: 'NextActionDate',
      reflection: 'Next Action Date +5d',
    },
    {
      label: '+1w',
      kind: 'NextActionDate',
      reflection: 'Next Action Date +1w',
    },
    {
      label: '+1mo',
      kind: 'NextActionDate',
      reflection: 'Next Action Date +1mo',
    },
    {
      label: 'Awaiting Workspace',
      kind: 'Status',
      reflection: 'Status → Awaiting Workspace',
    },
    {
      label: 'In Tmux by human',
      kind: 'InTmuxByHuman',
      reflection: 'Added to In Tmux by human',
    },
    {
      label: 'Todo by human',
      kind: 'Status',
      reflection: 'Status → Todo by human',
    },
  ] as const;
  for (const action of submitActions) {
    await seedLocalDatabase(page);
    await page.goto(detailUrl);
    await expect(
      page.getByRole('button', { name: action.label, exact: true }),
    ).toBeVisible();
    await assertSubmit(page, action.label, action.kind, action.reflection);
  }
});

test('submits pull request and operation menu actions', async ({ page }) => {
  const client = await page.context().newCDPSession(page);
  await client.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  const reviewActions = [
    { label: 'Unnecessary', kind: 'Review', reflection: 'Marked unnecessary' },
    {
      label: 'Totally wrong',
      kind: 'Review',
      reflection: 'Marked totally wrong',
    },
    {
      label: 'Approve & Merge',
      kind: 'Review',
      reflection: 'Approved & Merged',
    },
  ] as const;
  for (const action of reviewActions) {
    await seedLocalDatabase(page);
    await page.goto(detailUrl);
    await expect(
      page.getByRole('button', { name: action.label, exact: true }),
    ).toBeVisible();
    await assertSubmit(page, action.label, action.kind, action.reflection);
  }
  await seedLocalDatabase(page);
  await page.goto(detailUrl);
  await expect(
    page.getByRole('button', { name: 'Reject', exact: true }),
  ).toBeDisabled();
  await page.getByRole('button', { name: '⚙', exact: true }).click();
  await assertSelectSubmit(
    page,
    'Set story',
    'Fictional story',
    'Story',
    'Story → Fictional story',
  );
  await seedLocalDatabase(page);
  await page.goto(detailUrl);
  await page.getByRole('button', { name: '⚙', exact: true }).click();
  await assertSelectSubmit(
    page,
    'Set agent',
    'fictional-agent',
    'Agent',
    'Agent → fictional-agent',
  );
  await seedLocalDatabase(page);
  await page.goto(detailUrl);
  await page.getByRole('button', { name: '⚠', exact: true }).click();
  await assertSubmit(
    page,
    'Delete All Comments',
    'DeleteAllComments',
    'Deleted all comments',
  );
  await seedLocalDatabase(page);
  await page.goto(detailUrl);
  const reactivationTriggerButton = page.getByRole('button', {
    name: 'Reactivation Trigger',
    exact: true,
  });
  await expect(reactivationTriggerButton).toBeVisible({ timeout: 3000 });
  await reactivationTriggerButton.click();
  const dependedIssueUrl = 'https://github.com/example/fictitious/issues/99';
  const dependedIssueUrlField = page.getByLabel('Depended Issue URL', {
    exact: true,
  });
  await expect(dependedIssueUrlField).toBeVisible({ timeout: 3000 });
  await dependedIssueUrlField.fill(dependedIssueUrl);
  const nextActionDateField = page.getByLabel('Next Action Date', {
    exact: true,
  });
  await expect(nextActionDateField).toBeVisible({ timeout: 3000 });
  await nextActionDateField.fill('2026-12-30');
  await assertMultiSubmit(
    page,
    'Save',
    ['DependedIssue', 'NextActionDate'],
    `Reactivation Trigger saved: depended issue ${dependedIssueUrl}, 2026-12-30 (no hour)`,
  );
  const reactivationOperations = await readPendingOperations(page);
  const dependedIssueOperation = reactivationOperations.find(
    (operation) => operation.kind === 'DependedIssue',
  );
  const nextActionDateOperation = reactivationOperations.find(
    (operation) => operation.kind === 'NextActionDate',
  );
  expect(JSON.parse(String(dependedIssueOperation?.valueJson))).toEqual({
    kind: 'DependedIssue',
    dependedIssueUrls: [dependedIssueUrl],
    replaceExisting: true,
  });
  expect(JSON.parse(String(nextActionDateOperation?.valueJson))).toEqual({
    kind: 'NextActionDate',
    nextActionDate: '2026-12-30',
  });
});

test('submits composer actions', async ({ page }) => {
  const client = await page.context().newCDPSession(page);
  await client.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  await seedLocalDatabase(page);
  await page.goto(detailUrl);
  await page
    .getByPlaceholder('Leave a comment…', { exact: true })
    .fill('Comment with status');
  await assertSubmit(
    page,
    'Comment & Awaiting Workspace',
    'Status',
    'Comment with status',
  );
  await seedLocalDatabase(page);
  await page.goto(detailUrl);
  await page
    .getByPlaceholder('Leave a comment…', { exact: true })
    .fill('Comment with close');
  await assertMultiSubmit(
    page,
    'Comment & Close',
    ['Comment', 'Close'],
    'Comment with close',
  );
  await seedLocalDatabase(page);
  await page.goto(detailUrl);
  await assertMultiSubmit(
    page,
    'Confirmed & Close',
    ['Comment', 'Close'],
    'confirmed → Closed',
  );
  await seedLocalDatabase(page);
  await page.goto(detailUrl);
  await expect(
    page.getByPlaceholder('Leave a comment…', { exact: true }),
  ).toBeVisible();
  await page
    .getByPlaceholder('Leave a comment…', { exact: true })
    .fill('Fictional submitted comment');
  await assertSubmit(page, 'Comment', 'Comment', 'Fictional submitted comment');
});

test('loads server detail when no stored detail or comments exist', async ({
  page,
}) => {
  await seedLocalDatabase(page);
  await page.evaluate(async (seededProjectItemId) => {
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.open('tdpm-console-v2');
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const database = request.result;
        const transaction = database.transaction(
          ['projectItemDetails', 'comments'],
          'readwrite',
        );
        transaction
          .objectStore('projectItemDetails')
          .delete(seededProjectItemId);
        const comments = transaction.objectStore('comments');
        const getRequest = comments.getAll();
        getRequest.onsuccess = () => {
          for (const row of getRequest.result) {
            if (row.projectItemId === seededProjectItemId) {
              comments.delete([row.projectItemId, row.commentId]);
            }
          }
        };
        transaction.oncomplete = () => {
          database.close();
          resolve();
        };
        transaction.onerror = () => reject(transaction.error);
      };
    });
  }, projectItemId);
  await page.goto(detailUrl);
  await expect
    .poll(() =>
      page.evaluate(
        (seededProjectItemId) =>
          new Promise<boolean>((resolve, reject) => {
            const request = indexedDB.open('tdpm-console-v2');
            request.onerror = () => reject(request.error);
            request.onsuccess = () => {
              const database = request.result;
              const getRequest = database
                .transaction('projectItemDetails', 'readonly')
                .objectStore('projectItemDetails')
                .get(seededProjectItemId);
              getRequest.onsuccess = () => {
                database.close();
                resolve(getRequest.result !== undefined);
              };
              getRequest.onerror = () => reject(getRequest.error);
            };
          }),
        projectItemId,
      ),
    )
    .toBe(true);
  await page.reload();
  await expect(
    page.getByRole('heading', { name: 'Server title', exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText('Changed server body', { exact: true }),
  ).toBeVisible();
});

test('comment text unnecessary records Comment instead of Review', async ({
  page,
}) => {
  await seedLocalDatabase(page);
  await page.goto(detailUrl);
  const before = await readPendingOperations(page);
  await page
    .getByPlaceholder('Leave a comment…', { exact: true })
    .fill('unnecessary');
  await page.getByRole('button', { name: 'Comment', exact: true }).click();
  await expect
    .poll(() => readPendingOperations(page), { timeout: 3000 })
    .toHaveLength(before.length + 1);
  const after = await readPendingOperations(page);
  const previousIds = new Set(before.map((row) => row.operationId));
  const newRows = after.filter((row) => !previousIds.has(row.operationId));
  expect(newRows).toHaveLength(1);
  expect(newRows[0]?.kind).toBe('Comment');
  expect(newRows[0]?.kind).not.toBe('Review');
});

test('comment text totally wrong records Comment instead of Review', async ({
  page,
}) => {
  await seedLocalDatabase(page);
  await page.goto(detailUrl);
  const before = await readPendingOperations(page);
  await page
    .getByPlaceholder('Leave a comment…', { exact: true })
    .fill('totally wrong');
  await page.getByRole('button', { name: 'Comment', exact: true }).click();
  await expect
    .poll(() => readPendingOperations(page), { timeout: 3000 })
    .toHaveLength(before.length + 1);
  const after = await readPendingOperations(page);
  const previousIds = new Set(before.map((row) => row.operationId));
  const newRows = after.filter((row) => !previousIds.has(row.operationId));
  expect(newRows).toHaveLength(1);
  expect(newRows[0]?.kind).toBe('Comment');
  expect(newRows[0]?.kind).not.toBe('Review');
});

const serverDetailAfterEdit = (overrides: Record<string, unknown>) => ({
  projectItemId,
  url: 'https://github.com/example/fictitious/pull/42',
  title: 'Server title',
  body: 'Server body',
  labels: ['server-label'],
  state: 'open',
  stateReason: null,
  crossReferences: [],
  pullRequest: null,
  relatedPullRequests: [],
  updatedAt: '2026-12-25T01:00:00.000Z',
  comments: [],
  issueOperationsEnabled: true,
  ...overrides,
});

test('edits title within 50 ms under CPU throttling', async ({ page }) => {
  const client = await page.context().newCDPSession(page);
  await client.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  await page.route(`**${detailPath}*`, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(
        serverDetailAfterEdit({ title: 'Edited fictional title' }),
      ),
    });
  });
  await seedLocalDatabase(page);
  await page.goto(detailUrl);
  await page.getByRole('button', { name: 'Edit title', exact: true }).click();
  await page
    .getByRole('textbox', { name: 'Edit title', exact: true })
    .fill('Edited fictional title');
  await assertSubmit(page, 'Save', 'IssueRename', 'Edited fictional title');
});

test('title editor takes the title row at 1280 px as V1 does', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.route(`**${detailPath}*`, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(
        serverDetailAfterEdit({ title: 'Fictional pull request' }),
      ),
    });
  });
  await seedLocalDatabase(page);
  await page.goto(detailUrl);
  await page.getByRole('button', { name: 'Edit title', exact: true }).click();
  const input = page.getByRole('textbox', { name: 'Edit title', exact: true });
  const inputBox = await input.boundingBox();
  const headerBox = await page.locator('.console-detail-header').boundingBox();
  expect(inputBox).not.toBeNull();
  expect(headerBox).not.toBeNull();
  expect(inputBox?.width ?? 0).toBeGreaterThanOrEqual(
    (headerBox?.width ?? 0) * 0.5,
  );
});

const installCheckboxMeasurement = async (page: Page) => {
  await page.evaluate(() => {
    const measurements: number[] = [];
    (window as Window & { submitMeasurements?: number[] }).submitMeasurements =
      measurements;
    document.addEventListener(
      'click',
      (event) => {
        if (
          !(event.target instanceof HTMLInputElement) ||
          event.target.type !== 'checkbox'
        )
          return;
        const checkbox = event.target;
        const expectedChecked = checkbox.checked;
        const startedAt = performance.now();
        const waitForReflection = () => {
          if (checkbox.checked !== expectedChecked) {
            requestAnimationFrame(waitForReflection);
            return;
          }
          measurements.push(performance.now() - startedAt);
        };
        requestAnimationFrame(waitForReflection);
      },
      true,
    );
  });
};

const readSubmitMeasurements = (page: Page) =>
  page.evaluate(
    () =>
      (window as Window & { submitMeasurements?: number[] })
        .submitMeasurements ?? [],
  );

const assertCheckboxSubmit = async (
  page: Page,
  checkbox: Locator,
  kind: string,
  expectedValue: Record<string, string>,
) => {
  const before = await readPendingOperations(page);
  await installCheckboxMeasurement(page);
  await checkbox.click();
  await expect(checkbox).toBeChecked();
  await expect
    .poll(() => readPendingOperations(page), { timeout: 3000 })
    .toHaveLength(before.length + 1);
  const after = await readPendingOperations(page);
  const previousIds = new Set(before.map((row) => row.operationId));
  const newRows = after.filter((row) => !previousIds.has(row.operationId));
  expect(newRows).toHaveLength(1);
  expect(newRows[0]?.kind).toBe(kind);
  expect(JSON.parse(String(newRows[0]?.valueJson))).toEqual({
    kind,
    ...expectedValue,
  });
  await expect.poll(() => readSubmitMeasurements(page)).not.toHaveLength(0);
  const measurements = await readSubmitMeasurements(page);
  expect(measurements.at(-1)).toBeLessThanOrEqual(50);
};

const expandDescription = async (page: Page) => {
  const toggle = page.getByRole('button', { name: 'Description' });
  if ((await toggle.getAttribute('aria-expanded')) === 'false')
    await toggle.click();
};

const checkboxBody = '- [ ] Fictional task\n- [ ] Second fictional task';

test('toggles a body checkbox within 50 ms under CPU throttling', async ({
  page,
}) => {
  const client = await page.context().newCDPSession(page);
  await client.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  await page.route(`**${detailPath}*`, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(serverDetailAfterEdit({ body: checkboxBody })),
    });
  });
  await seedLocalDatabase(page, checkboxBody);
  await page.goto(detailUrl);
  await expandDescription(page);
  await assertCheckboxSubmit(
    page,
    page.getByRole('checkbox').nth(1),
    'IssueBodyUpdate',
    {
      previousBody: checkboxBody,
      body: '- [ ] Fictional task\n- [x] Second fictional task',
    },
  );
});

test('toggles a comment checkbox within 50 ms under CPU throttling', async ({
  page,
}) => {
  const client = await page.context().newCDPSession(page);
  await client.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  await page.route(`**${detailPath}*`, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(
        serverDetailAfterEdit({
          comments: [
            {
              commentId: 'fictional-comment-3',
              projectItemId,
              author: 'fictional-author',
              body: '* [ ] Fictional comment task',
              createdAt: '2026-12-24T03:00:00.000Z',
            },
          ],
        }),
      ),
    });
  });
  await seedLocalDatabase(page, undefined, '* [ ] Fictional comment task');
  await page.goto(detailUrl);
  await assertCheckboxSubmit(
    page,
    page.getByRole('checkbox').last(),
    'IssueCommentBodyUpdate',
    {
      commentId: 'fictional-comment-3',
      previousBody: '* [ ] Fictional comment task',
      body: '* [x] Fictional comment task',
    },
  );
});

const checkedBody = '- [ ] Fictional task\n- [x] Second fictional task';

const routeOperations = async (
  page: Page,
  replyFor: (kind: string) => { status: number; body: unknown },
) => {
  const sent: Array<{ kind: string; value: unknown }> = [];
  await page.route(
    `**/v2/api/projects/${projectCode}/operations`,
    async (route) => {
      const request = route.request().postDataJSON() as {
        kind: string;
        value: unknown;
      };
      sent.push({ kind: request.kind, value: request.value });
      const reply = replyFor(request.kind);
      await route.fulfill({
        status: reply.status,
        contentType: 'application/json',
        body: JSON.stringify(reply.body),
      });
    },
  );
  return sent;
};

const routeServerDetail = (page: Page, body: string) =>
  page.route(`**${detailPath}*`, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(serverDetailAfterEdit({ body })),
    });
  });

const enableProjectSync = (page: Page) =>
  page.evaluate(() => localStorage.setItem('tdpm-console-v2-sync', 'on'));

const renameItem = async (page: Page, newTitle: string) => {
  await page.getByRole('button', { name: 'Edit title', exact: true }).click();
  await page
    .getByRole('textbox', { name: 'Edit title', exact: true })
    .fill(newTitle);
  await page.keyboard.press('Enter');
};

test('sends a checkbox toggle and a title change, and clears them when the server applies them', async ({
  page,
}) => {
  const sent = await routeOperations(page, () => ({
    status: 200,
    body: { kind: 'applied' },
  }));
  await routeServerDetail(page, checkboxBody);
  await seedLocalDatabase(page, checkboxBody);
  await enableProjectSync(page);
  await page.goto(detailUrl);
  await expandDescription(page);
  await page.getByRole('checkbox').nth(1).click();
  await renameItem(page, 'Renamed fictional item');
  await expect
    .poll(() => readPendingOperations(page), { timeout: 5000 })
    .toHaveLength(0);
  await expect
    .poll(() => sent.map(({ kind }) => kind).sort(), { timeout: 5000 })
    .toEqual(['IssueBodyUpdate', 'IssueRename']);
  expect(sent.find(({ kind }) => kind === 'IssueBodyUpdate')?.value).toEqual({
    kind: 'IssueBodyUpdate',
    previousBody: checkboxBody,
    body: checkedBody,
  });
  await expect(page.getByTestId('rejected-operation-count')).toHaveCount(0);
});

test('shows a rejected checkbox toggle as failed, returns it to the server value, and lets the title change go on', async ({
  page,
}) => {
  const sent = await routeOperations(page, (kind) =>
    kind === 'IssueBodyUpdate'
      ? {
          status: 501,
          body: { kind: 'unsupportedKind', operationKind: 'IssueBodyUpdate' },
        }
      : { status: 200, body: { kind: 'applied' } },
  );
  await routeServerDetail(page, checkboxBody);
  await seedLocalDatabase(page, checkboxBody);
  await enableProjectSync(page);
  await page.goto(detailUrl);
  await expandDescription(page);
  await page.getByRole('checkbox').nth(1).click();
  await expect
    .poll(
      async () => (await readPendingOperations(page)).map(({ state }) => state),
      { timeout: 5000 },
    )
    .toEqual(['Rejected']);
  await renameItem(page, 'Renamed fictional item');
  await expect(page.getByRole('checkbox').nth(1)).not.toBeChecked();
  await page.reload();
  await expect(page.getByTestId('rejected-operation-count')).toHaveText('1');
  const rows = await readPendingOperations(page);
  expect(rows.map(({ kind, state }) => ({ kind, state }))).toEqual([
    { kind: 'IssueBodyUpdate', state: 'Rejected' },
  ]);
  expect(sent.map(({ kind }) => kind).sort()).toEqual([
    'IssueBodyUpdate',
    'IssueRename',
  ]);
});

test('stores a checkbox toggle made offline and sends it when the connection returns', async ({
  page,
  context,
}) => {
  let offline = false;
  const sent: string[] = [];
  await page.route(
    `**/v2/api/projects/${projectCode}/operations`,
    async (route) => {
      if (offline) {
        await route.abort('internetdisconnected');
        return;
      }
      sent.push(route.request().postDataJSON().kind as string);
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ kind: 'applied' }),
      });
    },
  );
  await routeServerDetail(page, checkboxBody);
  await seedLocalDatabase(page, checkboxBody);
  await enableProjectSync(page);
  await page.goto(detailUrl);
  await expandDescription(page);
  offline = true;
  await context.setOffline(true);
  await page.getByRole('checkbox').nth(1).click();
  await expect(page.getByRole('checkbox').nth(1)).toBeChecked();
  await expect
    .poll(
      async () =>
        (await readPendingOperations(page)).map(({ kind, state }) => ({
          kind,
          state,
        })),
      { timeout: 5000 },
    )
    .toEqual([{ kind: 'IssueBodyUpdate', state: 'Queued' }]);
  offline = false;
  await context.setOffline(false);
  await expect
    .poll(() => readPendingOperations(page), { timeout: 15000 })
    .toHaveLength(0);
  expect(sent).toEqual(['IssueBodyUpdate']);
});

test('stores an offline rename and sends it exactly once after reconnecting', async ({
  page,
  context,
}) => {
  let offline = false;
  const sent: string[] = [];
  await page.route(
    `**/v2/api/projects/${projectCode}/operations`,
    async (route) => {
      if (offline) {
        await route.abort('internetdisconnected');
        return;
      }
      sent.push(route.request().postDataJSON().kind as string);
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ kind: 'applied' }),
      });
    },
  );
  await routeServerDetail(page, checkboxBody);
  await seedLocalDatabase(page, checkboxBody, 'Latest fictional comment', true);
  await enableProjectSync(page);
  await page.goto(detailUrl);
  offline = true;
  await context.setOffline(true);
  await renameItem(page, 'Renamed offline item');
  await expect(
    page.getByText('Renamed offline item', { exact: true }),
  ).toBeVisible();
  await expect
    .poll(
      async () =>
        (await readPendingOperations(page)).map(({ kind, state }) => ({
          kind,
          state,
        })),
      { timeout: 5000 },
    )
    .toEqual([{ kind: 'IssueRename', state: 'Queued' }]);
  offline = false;
  await context.setOffline(false);
  await expect
    .poll(() => readPendingOperations(page), { timeout: 15000 })
    .toHaveLength(0);
  expect(sent).toEqual(['IssueRename']);
});

const changedFilePatch = [
  '@@ -1,2 +1,2 @@',
  ' fictional context',
  '-fictional removed',
  '+fictional added',
].join('\n');

const routeDetailWithChangedFile = async (page: Page) => {
  await page.route(`**${detailPath}*`, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        projectItemId,
        issueOperationsEnabled: true,
        url: 'https://github.com/example/fictitious/pull/42',
        title: 'Server title',
        body: 'Changed server body',
        labels: ['server-label'],
        state: 'open',
        stateReason: null,
        crossReferences: [],
        pullRequest: {
          mergeStatus: null,
          files: [
            {
              path: 'src/fictional.ts',
              additions: 1,
              deletions: 1,
              status: 'modified',
              rawUrl: null,
              patch: changedFilePatch,
            },
          ],
          commits: [],
        },
        relatedPullRequests: [],
        updatedAt: '2026-12-25T01:00:00.000Z',
        comments: [],
      }),
    });
  });
};

const deleteStoredDetail = async (page: Page) => {
  await page.evaluate(async (seededProjectItemId) => {
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.open('tdpm-console-v2');
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const database = request.result;
        const transaction = database.transaction(
          ['projectItemDetails', 'comments'],
          'readwrite',
        );
        transaction
          .objectStore('projectItemDetails')
          .delete(seededProjectItemId);
        const comments = transaction.objectStore('comments');
        const getRequest = comments.getAll();
        getRequest.onsuccess = () => {
          for (const row of getRequest.result) {
            if (row.projectItemId === seededProjectItemId) {
              comments.delete([row.projectItemId, row.commentId]);
            }
          }
        };
        transaction.oncomplete = () => {
          database.close();
          resolve();
        };
        transaction.onerror = () => reject(transaction.error);
      };
    });
  }, projectItemId);
};

const openDetailWithChangedFile = async (page: Page) => {
  await seedLocalDatabase(page);
  await page.evaluate(() => localStorage.setItem('tdpm-console-v2-sync', 'on'));
  await deleteStoredDetail(page);
  await routeDetailWithChangedFile(page);
  await page.goto(detailUrl);
  await expect
    .poll(() =>
      page.evaluate(
        (seededProjectItemId) =>
          new Promise<boolean>((resolve, reject) => {
            const request = indexedDB.open('tdpm-console-v2');
            request.onerror = () => reject(request.error);
            request.onsuccess = () => {
              const database = request.result;
              const getRequest = database
                .transaction('projectItemDetails', 'readonly')
                .objectStore('projectItemDetails')
                .get(seededProjectItemId);
              getRequest.onsuccess = () => {
                database.close();
                resolve(getRequest.result !== undefined);
              };
              getRequest.onerror = () => reject(getRequest.error);
            };
          }),
        projectItemId,
      ),
    )
    .toBe(true);
  await page.reload();
};

const submitFictionalLineComment = async (page: Page) => {
  await page
    .locator('details.console-file-row')
    .first()
    .locator('summary')
    .click();
  await page
    .getByRole('button', { name: 'Comment on line 2 (RIGHT)', exact: true })
    .click();
  await page
    .getByLabel('Review comment', { exact: true })
    .fill('fictional review');
  await page
    .locator('form')
    .getByRole('button', { name: 'Comment', exact: true })
    .click();
};

const openChangedFile = async (page: Page) => {
  await page
    .locator('details.console-file-row')
    .first()
    .locator('summary')
    .click();
};

test('sends a line review comment and clears it when the server applies it (operation flag ON)', async ({
  page,
}) => {
  await openDetailWithChangedFile(page);
  const sentBodies: unknown[] = [];
  await page.route(
    `**/v2/api/projects/${projectCode}/operations`,
    async (route) => {
      sentBodies.push(route.request().postDataJSON());
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ kind: 'applied' }),
      });
    },
  );
  await submitFictionalLineComment(page);
  await expect
    .poll(() => sentBodies.length, { timeout: 20000 })
    .toBeGreaterThan(0);
  expect(sentBodies[0]).toMatchObject({
    value: {
      kind: 'ReviewComment',
      path: 'src/fictional.ts',
      line: 2,
      side: 'RIGHT',
      body: 'fictional review',
    },
  });
  await expect
    .poll(
      async () =>
        (await readPendingOperations(page)).filter(
          (row) => row.kind === 'ReviewComment',
        ),
      { timeout: 20000 },
    )
    .toHaveLength(0);
  await page.reload();
  await openChangedFile(page);
  await expect(page.getByText('fictional review', { exact: true })).toHaveCount(
    0,
  );
});

test('shows a line review comment as rejected when the server does not apply it (operation flag OFF)', async ({
  page,
}) => {
  await openDetailWithChangedFile(page);
  await page.route(
    `**/v2/api/projects/${projectCode}/operations`,
    async (route) => {
      await route.fulfill({
        status: 501,
        contentType: 'application/json',
        body: JSON.stringify({
          kind: 'unsupportedKind',
          operationKind: 'ReviewComment',
        }),
      });
    },
  );
  await submitFictionalLineComment(page);
  await expect
    .poll(
      async () =>
        (await readPendingOperations(page))
          .filter((row) => row.kind === 'ReviewComment')
          .map((row) => row.state),
      { timeout: 20000 },
    )
    .toEqual(['Rejected']);
  await page.reload();
  await expect(page.getByTestId('rejected-operation-count')).toHaveText('1');
  await openChangedFile(page);
  await expect(page.getByText('fictional review', { exact: true })).toHaveCount(
    0,
  );
});

test('renders a Mermaid diagram with visible labels and no script', async ({
  page,
}) => {
  const mermaidBody = [
    '```mermaid',
    'flowchart LR',
    '  A["Start label"] --> B["Finish label"]',
    '  click B href "https://example.invalid/x"',
    '```',
    '',
    '<img src="https://example.com/fictional.png" onerror="window.projectItemPayloadRan = true">',
    '<script>window.projectItemPayloadRan = true</script>',
  ].join('\n');
  await page.route('**/mermaid-frame.html', async (route) => {
    await route.fulfill({
      contentType: 'text/html',
      body: readFileSync('../../ui-dist/mermaid-frame.html'),
    });
  });
  await page.route('**/assets/mermaid-frame.js*', async (route) => {
    await route.fulfill({
      contentType: 'application/javascript',
      headers: { 'Access-Control-Allow-Origin': '*' },
      body: readFileSync('../../ui-dist/assets/mermaid-frame.js'),
    });
  });
  await seedLocalDatabase(page, mermaidBody);
  await page.goto(detailUrl);
  await page
    .getByRole('button', { name: '▸ Description', exact: true })
    .click();
  const mermaidFrame = page.frameLocator('iframe.console-mermaid-frame');
  await expect(
    mermaidFrame.getByText('Start label', { exact: true }),
  ).toBeVisible();
  await expect(
    mermaidFrame.getByText('Finish label', { exact: true }),
  ).toBeVisible();
  await expect(page.locator('iframe.console-mermaid-frame')).toHaveAttribute(
    'sandbox',
    'allow-scripts',
  );
  await expect(page.locator('.console-mermaid-diagram svg')).toHaveCount(0);
  const inlineSvgWidth = await mermaidFrame
    .locator('svg')
    .evaluate((svg) => svg.getBoundingClientRect().width);
  const finishLabel = mermaidFrame.getByText('Finish label', { exact: true });
  await page.locator('.console-mermaid-diagram').evaluate((diagram) => {
    diagram.scrollIntoView({ block: 'center' });
  });
  const finishLabelBox = await finishLabel.boundingBox();
  expect(finishLabelBox).not.toBeNull();
  if (finishLabelBox === null) throw new Error('Mermaid label has no bounds');
  const hitElement = await page.evaluate(
    ({ x, y }) => {
      const element = document.elementFromPoint(x, y);
      return element
        ? {
            tagName: element.tagName,
            className: element.getAttribute('class'),
            insideDiagram: element.closest('.console-mermaid-diagram') !== null,
          }
        : null;
    },
    {
      x: finishLabelBox.x + finishLabelBox.width / 2,
      y: finishLabelBox.y + finishLabelBox.height / 2,
    },
  );
  expect(hitElement).not.toBeNull();
  expect(hitElement).toMatchObject({ insideDiagram: true });
  expect(hitElement?.tagName).not.toBe('IFRAME');
  await page.getByRole('button', { name: 'Enlarge diagram' }).click();
  const enlargedFrame = page.frameLocator('iframe.console-mermaid-frame');
  await expect
    .poll(() =>
      enlargedFrame
        .locator('svg')
        .evaluate((svg) => svg.getBoundingClientRect().width),
    )
    .toBeGreaterThan(inlineSvgWidth);
  const enlargedSvgWidthAt100 = await enlargedFrame
    .locator('svg')
    .evaluate((svg) => svg.getBoundingClientRect().width);
  await page.getByRole('button', { name: 'Zoom in' }).click();
  await expect
    .poll(() =>
      enlargedFrame
        .locator('svg')
        .evaluate((svg) => svg.getBoundingClientRect().width),
    )
    .toBeGreaterThan(enlargedSvgWidthAt100);
  expect(
    await page.evaluate(
      () =>
        (window as unknown as { projectItemPayloadRan?: boolean })
          .projectItemPayloadRan,
    ),
  ).toBeUndefined();
});

const diffCommentBody = [
  'Fictional paragraph before the diff.',
  '',
  '```diff',
  '-3. Fictional removed line of text for the narrow width check',
  '+あいうえおかきくけこさしすせそたちつてと',
  ' Fictional unchanged line of text in the same block',
  '```',
  '',
  'Fictional paragraph after the diff.',
].join('\n');

const indentedDiffBody = [
  '- Fictional list item before the diff.',
  '',
  '  ```diff',
  '  -3. Fictional removed line of text for the narrow width check',
  '  +あいうえおかきくけこさしすせそたちつてと',
  '  ```',
  '',
  '- Fictional list item after the diff.',
].join('\n');

const plainFenceBody = [
  'Fictional paragraph before the fence.',
  '',
  '```text',
  '  ```diff',
  '  +あいうえおかきくけこさしすせそたちつてと',
  '```',
  '',
  'Fictional paragraph after the fence.',
].join('\n');

const putCommentRecord = async (page: Page, record: Record<string, string>) => {
  await page.evaluate(async (commentRecord) => {
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.open('tdpm-console-v2');
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const database = request.result;
        const transaction = database.transaction(['comments'], 'readwrite');
        transaction.objectStore('comments').put(commentRecord);
        transaction.oncomplete = () => {
          database.close();
          resolve();
        };
        transaction.onerror = () => reject(transaction.error);
      };
    });
  }, record);
};

const putItemBody = async (page: Page, body: string) => {
  await page.evaluate(
    async ({ itemId, itemBody }) => {
      await new Promise<void>((resolve, reject) => {
        const request = indexedDB.open('tdpm-console-v2');
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const database = request.result;
          const transaction = database.transaction(
            ['projectItemDetails'],
            'readwrite',
          );
          const store = transaction.objectStore('projectItemDetails');
          const read = store.get(itemId);
          read.onsuccess = () => {
            store.put({
              ...read.result,
              projectItemId: itemId,
              body: itemBody,
            });
          };
          transaction.oncomplete = () => {
            database.close();
            resolve();
          };
          transaction.onerror = () => reject(transaction.error);
        };
      });
    },
    { itemId: projectItemId, itemBody: body },
  );
};

const measureAt400 = (root: Element, afterText: string) => {
  const style = getComputedStyle(root);
  const contentRight =
    root.getBoundingClientRect().right - parseFloat(style.paddingRight);
  const rangeOf = (text: string): Range => {
    const walker = root.ownerDocument.createTreeWalker(
      root,
      NodeFilter.SHOW_TEXT,
    );
    let node = walker.nextNode();
    while (node !== null && !(node.textContent ?? '').includes(text)) {
      node = walker.nextNode();
    }
    const range = root.ownerDocument.createRange();
    range.selectNodeContents(node as Text);
    return range;
  };
  const pre = root.querySelector('pre.console-markdown-diff-block');
  const added = root.querySelector('.console-markdown-diff-line-added');
  const removed = root.querySelector('.console-markdown-diff-line-removed');
  return {
    diffBlockCount: root.querySelectorAll('pre.console-markdown-diff-block')
      .length,
    contentWidth:
      root.clientWidth -
      parseFloat(style.paddingLeft) -
      parseFloat(style.paddingRight),
    blockWidth: pre === null ? 0 : pre.getBoundingClientRect().width,
    blockClientWidth: pre === null ? 0 : (pre as HTMLElement).clientWidth,
    longLineTextWidth: rangeOf(
      'あいうえおかきくけこさしすせそたちつてと',
    ).getBoundingClientRect().width,
    addedLineWidth: added === null ? 0 : added.getBoundingClientRect().width,
    removedLineWidth:
      removed === null ? 0 : removed.getBoundingClientRect().width,
    addedBackground:
      added === null ? 'none' : getComputedStyle(added).backgroundColor,
    removedBackground:
      removed === null ? 'none' : getComputedStyle(removed).backgroundColor,
    afterTextRight: rangeOf(afterText).getBoundingClientRect().right,
    contentRight,
    documentScrollWidth: root.ownerDocument.documentElement.scrollWidth,
  };
};

const commentCases = [
  {
    name: 'the latest comment',
    body: diffCommentBody,
    seededCommentId: 'fictional-comment-3',
    createdAt: '2026-12-24T03:00:00.000Z',
    selector: 'article.console-comment-latest',
    afterText: 'Fictional paragraph after the diff.',
  },
  {
    name: 'a non-latest comment',
    body: diffCommentBody,
    seededCommentId: 'fictional-comment-1',
    createdAt: '2026-12-24T01:00:00.000Z',
    selector:
      'article.console-comment:not(.console-comment-latest):not(.hidden)',
    afterText: 'Fictional paragraph after the diff.',
  },
  {
    name: 'a diff fence indented inside a list item',
    body: indentedDiffBody,
    seededCommentId: 'fictional-comment-3',
    createdAt: '2026-12-24T03:00:00.000Z',
    selector: 'article.console-comment-latest',
    afterText: 'Fictional list item after the diff.',
  },
];

for (const commentCase of commentCases) {
  test(`shows a diff block in ${commentCase.name} across the card width at 400 px`, async ({
    page,
  }) => {
    await page.setViewportSize({ width: 400, height: 800 });
    await seedLocalDatabase(page);
    await putCommentRecord(page, {
      projectItemId,
      commentId: commentCase.seededCommentId,
      author: 'fictional-author',
      body: commentCase.body,
      createdAt: commentCase.createdAt,
    });
    await page.goto(detailUrl);
    const article = page.locator(commentCase.selector);
    await expect(article).toContainText(commentCase.afterText);
    const measured = await article.evaluate(
      measureAt400,
      commentCase.afterText,
    );
    expect(measured.diffBlockCount).toBe(1);
    expect
      .soft(measured.blockWidth, 'diff block spans the card content width')
      .toBeGreaterThanOrEqual(measured.contentWidth - 1);
    expect
      .soft(
        measured.longLineTextWidth,
        'a 20 full-width character line fits without scroll',
      )
      .toBeLessThanOrEqual(measured.blockClientWidth - 24);
    expect
      .soft(measured.addedLineWidth, 'added colour covers the block width')
      .toBeGreaterThanOrEqual(measured.blockWidth - 25);
    expect
      .soft(measured.addedBackground, 'added line is green')
      .toBe('rgba(46, 160, 67, 0.18)');
    expect
      .soft(measured.removedBackground, 'removed line is red')
      .toBe('rgba(248, 81, 73, 0.18)');
    expect
      .soft(
        measured.afterTextRight,
        'text after the block stays inside the card',
      )
      .toBeLessThanOrEqual(measured.contentRight);
    expect
      .soft(measured.documentScrollWidth, 'page does not overflow at 400 px')
      .toBeLessThanOrEqual(400);
  });
}

test('keeps a comment without a diff block in its layout at 400 px', async ({
  page,
}) => {
  await page.setViewportSize({ width: 400, height: 800 });
  await seedLocalDatabase(page);
  await putCommentRecord(page, {
    projectItemId,
    commentId: 'fictional-comment-3',
    author: 'fictional-author',
    body: plainFenceBody,
    createdAt: '2026-12-24T03:00:00.000Z',
  });
  await page.goto(detailUrl);
  const article = page.locator('article.console-comment-latest');
  await expect(article).toContainText('Fictional paragraph after the fence.');
  const measured = await article.evaluate((root) => {
    const paragraph = root.querySelector('p') as HTMLElement;
    return {
      diffBlockCount: root.querySelectorAll('pre.console-markdown-diff-block')
        .length,
      paragraphFlexShrink: getComputedStyle(paragraph).flexShrink,
      paragraphFlexBasis: getComputedStyle(paragraph).flexBasis,
      paragraphWhiteSpace: getComputedStyle(paragraph).whiteSpace,
    };
  });
  expect(measured.diffBlockCount).toBe(0);
  expect(measured.paragraphFlexShrink).toBe('1');
  expect(measured.paragraphFlexBasis).not.toBe('100%');
  expect(measured.paragraphWhiteSpace).toBe('normal');
});

test('shows a diff block in the description across the card width at 400 px', async ({
  page,
}) => {
  await page.setViewportSize({ width: 400, height: 800 });
  await seedLocalDatabase(page);
  await putItemBody(page, diffCommentBody);
  await page.goto(detailUrl);
  await page
    .locator('button.console-panel-toggle', { hasText: 'Description' })
    .click();
  const description = page
    .locator('.console-markdown', {
      hasText: 'Fictional paragraph after the diff.',
    })
    .first();
  await expect(description).toContainText(
    'Fictional paragraph after the diff.',
  );
  const measured = await description.evaluate(
    measureAt400,
    'Fictional paragraph after the diff.',
  );
  expect(measured.diffBlockCount).toBe(1);
  expect
    .soft(measured.blockWidth, 'description diff block spans its content width')
    .toBeGreaterThanOrEqual(measured.contentWidth - 1);
  expect
    .soft(
      measured.longLineTextWidth,
      'description: 20 full-width characters fit without scroll',
    )
    .toBeLessThanOrEqual(measured.blockClientWidth - 24);
  expect
    .soft(measured.addedBackground, 'description: added line is green')
    .toBe('rgba(46, 160, 67, 0.18)');
  expect
    .soft(measured.removedBackground, 'description: removed line is red')
    .toBe('rgba(248, 81, 73, 0.18)');
  expect
    .soft(
      measured.documentScrollWidth,
      'description: page does not overflow at 400 px',
    )
    .toBeLessThanOrEqual(400);
});

test('returns a rejected title change to the server value while operations are enabled', async ({
  page,
}) => {
  const sent = await routeOperations(page, (kind) => ({
    status: 501,
    body: { kind: 'unsupportedKind', operationKind: kind },
  }));
  await routeServerDetail(page, checkboxBody);
  await seedLocalDatabase(page, checkboxBody);
  await enableProjectSync(page);
  await page.goto(detailUrl);
  await expect(
    page.getByRole('button', { name: 'Edit title', exact: true }),
  ).toBeVisible();
  await expandDescription(page);
  await expect(page.getByRole('checkbox').first()).toBeEnabled();
  await renameItem(page, 'Renamed fictional item');
  await expect
    .poll(
      async () => (await readPendingOperations(page)).map(({ state }) => state),
      { timeout: 5000 },
    )
    .toEqual(['Rejected']);
  await page.reload();
  await expect(page.getByTestId('rejected-operation-count')).toHaveText('1');
  await expect(
    page.getByText('Renamed fictional item', { exact: true }),
  ).toHaveCount(0);
  expect(sent.map(({ kind }) => kind)).toEqual(['IssueRename']);
});

const writeFlagBody = '- [ ] Fictional task\n- [ ] Second fictional task';
const writeFlagComment = '* [ ] Fictional comment task';

const serverDetailForWriteFlag = (
  issueOperationsEnabled: boolean,
  body = writeFlagBody,
  commentBody = writeFlagComment,
) =>
  serverDetailAfterEdit({
    body,
    issueOperationsEnabled,
    comments: [
      {
        commentId: 'fictional-comment-3',
        projectItemId,
        author: 'fictional-author',
        body: commentBody,
        createdAt: '2026-12-24T03:00:00.000Z',
      },
    ],
  });

test('shows the title editor and the body and comment checkboxes, and submits a body toggle, when the write flag is on', async ({
  page,
}) => {
  await page.route(`**${detailPath}*`, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(serverDetailForWriteFlag(true)),
    });
  });
  await seedLocalDatabase(page, writeFlagBody, writeFlagComment, true);
  await page.goto(detailUrl);
  await expect(page.locator('h1.console-detail-title')).toContainText(
    'Fictional pull request',
  );
  await expandDescription(page);
  await expect(
    page.getByRole('button', { name: 'Edit title', exact: true }),
  ).toBeVisible();
  await expect(
    page
      .locator('.console-detail-body > .console-panel')
      .first()
      .locator('.console-markdown')
      .getByRole('checkbox'),
  ).toHaveCount(2);
  await expect(
    page.locator('article.console-comment').getByRole('checkbox'),
  ).toHaveCount(1);
  await assertCheckboxSubmit(
    page,
    page.locator('.console-markdown').getByRole('checkbox').nth(1),
    'IssueBodyUpdate',
    {
      body: '- [ ] Fictional task\n- [x] Second fictional task',
    },
  );
});

test('shows disabled body and comment checkboxes with their server state, and sends nothing, when the write flag is off', async ({
  page,
}) => {
  await page.route(`**${detailPath}*`, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(
        serverDetailForWriteFlag(
          false,
          '- [ ] Fictional task\n- [x] Completed fictional task',
          '* [x] Completed fictional comment task',
        ),
      ),
    });
  });
  await seedLocalDatabase(
    page,
    '- [ ] Fictional task\n- [x] Completed fictional task',
    '* [x] Completed fictional comment task',
    false,
  );
  await page.goto(detailUrl);
  await expect(page.locator('h1.console-detail-title')).toContainText(
    'Fictional pull request',
  );
  await expandDescription(page);
  await expect(
    page.getByRole('button', { name: 'Edit title', exact: true }),
  ).toHaveCount(0);
  const bodyCheckboxes = page
    .locator('.console-detail-body > .console-panel')
    .first()
    .locator('.console-markdown')
    .getByRole('checkbox');
  const commentCheckboxes = page
    .locator('article.console-comment')
    .getByRole('checkbox');
  await expect(bodyCheckboxes).toHaveCount(2);
  await expect(commentCheckboxes).toHaveCount(1);
  await expect(bodyCheckboxes.nth(0)).toBeDisabled();
  await expect(bodyCheckboxes.nth(1)).toBeDisabled();
  await expect(commentCheckboxes).toBeDisabled();
  await expect(bodyCheckboxes.nth(0)).not.toBeChecked();
  await expect(bodyCheckboxes.nth(1)).toBeChecked();
  await expect(commentCheckboxes).toBeChecked();
  await bodyCheckboxes.nth(0).click({ force: true });
  await commentCheckboxes.click({ force: true });
  await expect.poll(() => readPendingOperations(page)).toHaveLength(0);
});
