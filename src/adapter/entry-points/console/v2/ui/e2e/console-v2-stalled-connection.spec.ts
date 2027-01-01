import { expect, type Page, test } from '@playwright/test';

const projectCode = 'fictional-project';
const projectItemId = 'fictional-issue';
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

const seedStoredData = async (page: Page) => {
  await page.route(
    `**/v2/api/projects/${projectCode}/snapshot`,
    async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          latestRevision: 1,
          project: {
            pjcode: projectCode,
            name: 'Fictional Project',
            githubProjectUrl: 'https://github.com/example/fictitious',
            statusOptions: [{ name: 'Awaiting Workspace', color: 'GREEN' }],
            agentOptions: [],
          },
          stories: [
            {
              storyOptionId: 'fictional-story',
              name: 'Fictional story',
              color: 'BLUE',
              description: 'Stored story',
              order: 0,
            },
          ],
          projectItems: [
            {
              projectItemId: projectItemId,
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
              assigneeLogins: [],
              dependedIssueUrls: [],
              statusLabelTargetStatus: null,
              hasStatusLabelMismatch: false,
            },
          ],
        }),
      });
    },
  );
  await page.route(
    `**/v2/api/projects/${projectCode}/items/${projectItemId}/detail*`,
    async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          projectItemId,
          url: 'https://github.com/example/fictitious/issues/42',
          title: 'Stored task title',
          body: 'Stored body with ![Stored image](/v2/stored-image.png)',
          labels: ['stored-label'],
          state: 'open',
          stateReason: null,
          crossReferences: [],
          pullRequest: null,
          relatedPullRequests: [],
          updatedAt: '2026-12-25T00:00:00.000Z',
          comments: [
            {
              commentId: 'stored-comment',
              author: 'stored-author',
              body: 'Stored comment',
              createdAt: '2026-12-24T00:00:00.000Z',
            },
          ],
        }),
      });
    },
  );
  await page.route('**/v2/stored-image.png', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1" />',
    });
  });
  await page.route(
    `**/v2/api/projects/${projectCode}/settings`,
    async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          project: {
            pjcode: projectCode,
            name: 'Fictional Project',
            statusOptions: [{ name: 'Awaiting Workspace', color: 'GREEN' }],
            agentOptions: [],
          },
        }),
      });
    },
  );
  await page.goto(tabAddress, { waitUntil: 'domcontentloaded', timeout: 2000 });
  await expect(
    page.getByText('Stored task title', { exact: true }),
  ).toBeVisible({ timeout: 2000 });
  await page.goto(taskAddress, {
    waitUntil: 'domcontentloaded',
    timeout: 2000,
  });
  await expect(
    page.getByRole('heading', { name: 'Fictional issue #42', exact: true }),
  ).toBeVisible({ timeout: 2000 });
  await expect(page.getByText('Stored comment', { exact: true })).toBeVisible({
    timeout: 2000,
  });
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
    page.getByRole('heading', { name: 'Fictional issue #42', exact: true }),
  ).toBeVisible({ timeout: 2000 });
  await expect(page.getByText('Stored comment', { exact: true })).toBeVisible({
    timeout: 2000,
  });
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
  let operationAttempts = 0;
  let successfulApplications = 0;
  await page.route(
    `**/v2/api/projects/${projectCode}/operations`,
    async (route) => {
      operationAttempts += 1;
      operationHeaders.push(route.request().headers()['idempotency-key'] ?? '');
      successfulApplications += Number(operationAttempts > 1);
      await (operationAttempts === 1
        ? neverAnswer()
        : route.fulfill({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({ kind: 'applied' }),
          }));
    },
  );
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
  expect(successfulApplications).toBe(1);
  await expect(
    page.getByText('Status → Awaiting Workspace', { exact: true }),
  ).toBeVisible({ timeout: 2000 });
});
