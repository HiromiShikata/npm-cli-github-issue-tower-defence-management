import { expect, type Page, test } from '@playwright/test';

const projectCode = 'fictional-project';
const projectItemId = 'fictional-issue';
const assigneeLogin = 'fictional-user';
const projectAddress = `/v2/projects/${projectCode}`;
const tabAddress = `${projectAddress}/todo-by-human`;
const taskAddress = `${projectAddress}/items/${projectItemId}?k=fictional-token`;
const settingsAddress = `${projectAddress}/settings`;

const neverAnswer = () => new Promise<never>(() => undefined);

const primeShell = async (page: Page) => {
  await page.goto('/v2/icon.svg');
  await page.evaluate(() => {
    localStorage.setItem('tdpm-console-version', 'v2');
    localStorage.setItem('tdpm-console-v2-token', 'fictional-token');
  });
  await page.goto('./');
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await page.reload();
  await expect
    .poll(
      () => page.evaluate(() => navigator.serviceWorker.controller !== null),
      {
        timeout: 2000,
      },
    )
    .toBe(true);
};

const storedImageDataUrl =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

const seedStoredData = async (page: Page) => {
  await page.evaluate(
    async ({
      seededProjectCode,
      seededProjectItemId,
      seededAssignee,
      seededImage,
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
              'stories',
            ],
            'readwrite',
          );
          transaction.objectStore('projects').put({
            pjcode: seededProjectCode,
            name: 'Fictional Project',
            githubProjectUrl: 'https://github.com/example/fictitious',
            assigneeLogin: seededAssignee,
            statusOptions: [{ name: 'Awaiting Workspace', color: 'GREEN' }],
            agentOptions: [],
          });
          transaction.objectStore('stories').put({
            pjcode: seededProjectCode,
            storyOptionId: 'fictional-story',
            name: 'Fictional story',
            color: 'BLUE',
            description: 'Stored story',
            order: 0,
          });
          transaction.objectStore('projectItems').put({
            pjcode: seededProjectCode,
            projectItemId: seededProjectItemId,
            kind: 'Issue',
            number: 42,
            title: 'Stored task title',
            status: 'Todo by human',
            storyOptionId: 'fictional-story',
            agent: null,
            nextActionDate: null,
            nextActionHour: null,
            updatedAt: '2026-12-25T00:00:00.000Z',
            isClosed: false,
            assigneeLogins: [seededAssignee],
            dependedIssueUrls: [],
            statusLabelTargetStatus: null,
            hasStatusLabelMismatch: false,
          });
          transaction.objectStore('projectItemDetails').put({
            projectItemId: seededProjectItemId,
            title: 'Stored task title',
            body: `Stored body ![Stored image](${seededImage})`,
            updatedAt: '2026-12-25T00:00:00.000Z',
            url: 'https://github.com/example/fictitious/issues/42',
            labels: ['stored-label'],
            state: 'open',
            stateReason: null,
            crossReferences: [],
            pullRequest: null,
            relatedPullRequests: [],
          });
          transaction.objectStore('comments').put({
            projectItemId: seededProjectItemId,
            commentId: 'stored-comment',
            author: 'stored-author',
            body: 'Stored comment',
            createdAt: '2026-12-24T00:00:00.000Z',
          });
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
      seededAssignee: assigneeLogin,
      seededImage: storedImageDataUrl,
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
        const readRequest = transaction
          .objectStore('pendingOperations')
          .getAll();
        readRequest.onsuccess = () => resolve(readRequest.result);
        readRequest.onerror = () => reject(readRequest.error);
      },
    );
    database.close();
    return rows.filter((row) => row.pjcode === seededProjectCode);
  }, projectCode);

test('opens every V2 address from the shell cache while the network is stalled', async ({
  context,
  page,
}) => {
  await primeShell(page);
  await context.route('**/*', () => neverAnswer());
  await page.goto('/v2/', { waitUntil: 'domcontentloaded', timeout: 2000 });
  await expect(
    page.getByRole('heading', { name: 'TDPM Console V2' }),
  ).toBeVisible({ timeout: 2000 });
  await page.goto(projectAddress, {
    waitUntil: 'domcontentloaded',
    timeout: 2000,
  });
  await expect(page).toHaveURL(new RegExp(`${projectAddress}$`), {
    timeout: 2000,
  });
  await page.goto(tabAddress, { waitUntil: 'domcontentloaded', timeout: 2000 });
  await expect(page).toHaveURL(new RegExp(`${tabAddress}$`), { timeout: 2000 });
  await page.goto(taskAddress, {
    waitUntil: 'domcontentloaded',
    timeout: 2000,
  });
  await expect(page).toHaveURL(
    new RegExp(`${projectAddress}/items/${projectItemId}`),
    { timeout: 2000 },
  );
});

test('shows stored list, detail, comments, image, and settings during a stalled connection', async ({
  context,
  page,
}) => {
  await primeShell(page);
  await seedStoredData(page);
  await context.route('**/*', () => neverAnswer());
  await page.goto(tabAddress, { waitUntil: 'domcontentloaded', timeout: 2000 });
  await expect(
    page.getByText('Stored task title', { exact: true }),
  ).toBeVisible({ timeout: 2000 });
  await page.goto(taskAddress, {
    waitUntil: 'domcontentloaded',
    timeout: 2000,
  });
  await expect(
    page.getByRole('heading', { name: 'Stored task title #42', exact: true }),
  ).toBeVisible({ timeout: 2000 });
  await expect(page.getByText('Stored comment', { exact: true })).toBeVisible({
    timeout: 2000,
  });
  await page
    .getByRole('button', { name: '▸ Description', exact: true })
    .click();
  await expect(page.locator('img[alt="Stored image"]')).toBeVisible({
    timeout: 2000,
  });
  await page.goto(settingsAddress, {
    waitUntil: 'domcontentloaded',
    timeout: 2000,
  });
  await expect(
    page.getByRole('heading', { name: 'Project settings', exact: true }),
  ).toBeVisible({ timeout: 2000 });
});

test('stores and retries one operation with one idempotent application during a stall', async ({
  context,
  page,
}) => {
  await primeShell(page);
  await seedStoredData(page);
  await context.route('**/*', () => neverAnswer());
  const operationHeaders: string[] = [];
  const appliedKeys = new Set<string>();
  let operationAttempts = 0;
  await context.route(
    `**/v2/api/projects/${projectCode}/operations`,
    async (route) => {
      operationAttempts += 1;
      const key = route.request().headers()['idempotency-key'] ?? '';
      operationHeaders.push(key);
      if (operationAttempts === 1) {
        await neverAnswer();
        return;
      }
      appliedKeys.add(key);
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ kind: 'applied' }),
      });
    },
  );
  await page.evaluate(() => localStorage.setItem('tdpm-console-v2-sync', 'on'));
  await page.goto(taskAddress, {
    waitUntil: 'domcontentloaded',
    timeout: 2000,
  });
  await page
    .getByRole('button', { name: 'Awaiting Workspace', exact: true })
    .click();
  await expect
    .poll(() => readPendingOperations(page), { timeout: 2000 })
    .toHaveLength(1);
  await expect
    .poll(() => operationAttempts, { timeout: 20000 })
    .toBeGreaterThan(1);
  expect(operationHeaders).toHaveLength(operationAttempts);
  expect(operationHeaders[0]).toBe(operationHeaders[1]);
  expect(operationHeaders[0]).not.toBe('');
  expect(appliedKeys.size).toBe(1);
  await expect(
    page.getByText('Status → Awaiting Workspace', { exact: true }),
  ).toBeVisible({ timeout: 2000 });
});
