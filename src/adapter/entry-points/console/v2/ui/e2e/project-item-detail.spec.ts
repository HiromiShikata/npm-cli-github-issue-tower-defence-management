import { expect, test } from '@playwright/test';

const projectCode = 'fictional-project';
const projectItemId = 'fictional-pull-request';
const detailPath = `/v2/api/projects/${projectCode}/items/${projectItemId}/detail`;
const detailUrl = `/v2/projects/${projectCode}/items/${projectItemId}?k=fictional-token`;

const seedLocalDatabase = async (page: import('@playwright/test').Page) => {
  await page.goto('/v2/icon.svg');
  await page.evaluate(
    ({
      projectCode: seededProjectCode,
      projectItemId: seededProjectItemId,
    }) => {
      localStorage.setItem(
        'tdpm-console-v2-comment-fold-settings',
        JSON.stringify({ oldestCount: 1, latestCount: 1 }),
      );
      localStorage.setItem('tdpm-console-version', 'v2');
      localStorage.setItem('tdpm-console-v2-token', 'fictional-token');
      const request = indexedDB.open('tdpm-console-v2', 2);
      request.onupgradeneeded = () => {
        const database = request.result;
        if (!database.objectStoreNames.contains('projects')) {
          database.createObjectStore('projects', { keyPath: 'pjcode' });
        }
        if (!database.objectStoreNames.contains('projectItems')) {
          database.createObjectStore('projectItems', {
            keyPath: ['pjcode', 'projectItemId'],
          });
        }
        if (!database.objectStoreNames.contains('projectItemDetails')) {
          database.createObjectStore('projectItemDetails', {
            keyPath: 'projectItemId',
          });
        }
        if (!database.objectStoreNames.contains('comments')) {
          database.createObjectStore('comments', {
            keyPath: ['projectItemId', 'commentId'],
          });
        }
        if (!database.objectStoreNames.contains('pendingOperations')) {
          database.createObjectStore('pendingOperations', {
            keyPath: ['pjcode', 'operationId'],
          });
        }
        if (!database.objectStoreNames.contains('stories')) {
          database.createObjectStore('stories', {
            keyPath: ['pjcode', 'storyOptionId'],
          });
        }
        if (!database.objectStoreNames.contains('syncCursors')) {
          database.createObjectStore('syncCursors', { keyPath: 'pjcode' });
        }
        if (!database.objectStoreNames.contains('screenSnapshots')) {
          database.createObjectStore('screenSnapshots', {
            keyPath: 'screenUrl',
          });
        }
        if (
          !database.objectStoreNames.contains('projectPreparationLimitLists')
        ) {
          database.createObjectStore('projectPreparationLimitLists', {
            keyPath: 'id',
          });
        }
      };
      request.onsuccess = () => {
        const database = request.result;
        const transaction = database.transaction(
          ['projects', 'projectItems', 'projectItemDetails', 'comments'],
          'readwrite',
        );
        transaction.objectStore('projects').put({
          pjcode: seededProjectCode,
          name: 'Fictional Project',
          githubProjectUrl: 'https://github.com/example/fictitious',
          statusOptions: [
            { name: 'Awaiting Workspace', color: 'BLUE' },
            { name: 'In Progress', color: 'GREEN' },
            { name: 'In Tmux by human', color: 'GRAY' },
            { name: 'Todo by human', color: 'GRAY' },
          ],
          agentOptions: [],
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
          repositoryNameWithOwner: 'example/fictitious',
          createdAt: '2026-12-24T00:00:00.000Z',
        });
        transaction.objectStore('projectItemDetails').put({
          projectItemId: seededProjectItemId,
          title: 'Fictional pull request',
          body: 'Stored body text',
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
            'Latest fictional comment',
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
        transaction.oncomplete = () => database.close();
      };
    },
    { projectCode, projectItemId },
  );
};

const readPendingOperations = async (page: import('@playwright/test').Page) =>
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

const installSubmitMeasurement = async (
  page: import('@playwright/test').Page,
) => {
  await page.evaluate(() => {
    const measurements: number[] = [];
    (window as Window & { submitMeasurements?: number[] }).submitMeasurements =
      measurements;
    document.addEventListener(
      'click',
      (event) => {
        if (!(event.target instanceof HTMLElement)) return;
        const button = event.target.closest('button');
        if (button === null || button.disabled) return;
        const startedAt = performance.now();
        const observer = new MutationObserver(() => {
          measurements.push(performance.now() - startedAt);
          observer.disconnect();
        });
        observer.observe(document.body, {
          subtree: true,
          childList: true,
          attributes: true,
          characterData: true,
        });
      },
      true,
    );
  });
};

test('renders and submits the stored item detail without interrupting background sync', async ({
  page,
}) => {
  let serverBody = 'Server body must not replace the stored copy';
  await page.route(`**${detailPath}*`, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        projectItemId,
        url: 'https://github.com/example/fictitious/pull/42',
        title: 'Server title',
        body: serverBody,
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
  await seedLocalDatabase(page);
  await page.goto(detailUrl);

  await expect(
    page.getByRole('heading', { name: /Fictional pull request/ }),
  ).toBeVisible();
  await expect(page.getByText('Stored body text')).toBeVisible();
  await expect(page.getByText('fictional-label')).toBeVisible();
  await expect(page.getByText('In Progress')).toBeVisible();
  await expect(page.getByText('src/fictional.ts')).toBeVisible();
  await expect(page.getByText('Fictional commit')).toBeVisible();
  await expect(page.getByText('Oldest fictional comment')).toBeVisible();
  await expect(page.getByText('Latest fictional comment')).toBeVisible();
  await expect(page.getByText('Folded fictional comment')).toBeHidden();
  await page.getByRole('button', { name: /show.*comment/i }).click();
  await expect(page.getByText('Folded fictional comment')).toBeVisible();
  await expect(page.getByRole('button', { name: '+1h' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Close' })).toBeVisible();

  serverBody = 'Changed server body';
  await page.waitForTimeout(100);
  await expect(page.getByText('Stored body text')).toBeVisible();
  await expect(page.getByText('Changed server body')).toBeHidden();

  const client = await page.context().newCDPSession(page);
  await client.send('Emulation.setCPUThrottlingRate', { rate: 4 });

  await installSubmitMeasurement(page);
  await page
    .getByRole('textbox', { name: /comment/i })
    .fill('Fictional submitted comment');
  await page.getByRole('button', { name: 'Comment', exact: true }).click();
  await expect
    .poll(async () =>
      (await readPendingOperations(page)).map((row) => row.kind),
    )
    .toContain('Comment');
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (window as Window & { submitMeasurements?: number[] })
            .submitMeasurements ?? [],
      ),
    )
    .not.toHaveLength(0);
  expect(
    await page.evaluate(() =>
      (
        window as Window & { submitMeasurements?: number[] }
      ).submitMeasurements?.at(-1),
    ),
  ).toBeLessThanOrEqual(50);

  const submitActions = [
    { label: '+1h', kind: 'NextActionHour' },
    { label: '+3h', kind: 'NextActionHour' },
    { label: '+6h', kind: 'NextActionHour' },
    { label: '+1d', kind: 'NextActionDate' },
    { label: '+2d', kind: 'NextActionDate' },
    { label: '+3d', kind: 'NextActionDate' },
    { label: '+5d', kind: 'NextActionDate' },
    { label: '+1w', kind: 'NextActionDate' },
    { label: '+1mo', kind: 'NextActionDate' },
    { label: 'Awaiting Workspace', kind: 'Status' },
    { label: 'In Tmux by human', kind: 'InTmuxByHuman' },
    { label: 'Todo by human', kind: 'Status' },
    { label: 'Close as not planned', kind: 'Close' },
    { label: 'Close', kind: 'Close' },
  ] as const;
  for (const action of submitActions) {
    await page.reload();
    await installSubmitMeasurement(page);
    const button = page.getByRole('button', {
      name: action.label,
      exact: true,
    });
    await expect(button).toBeVisible();
    await button.click();
    await expect
      .poll(async () =>
        (await readPendingOperations(page)).map((row) => row.kind),
      )
      .toContain(action.kind);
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
  }
});
