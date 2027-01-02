import {
  expect,
  type Page,
  type Request as PlaywrightRequest,
  type Route,
  test,
} from '@playwright/test';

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
    localStorage.setItem('tdpm-console-v2-sync', 'on');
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
  const fakeServer = createFakeProjectServer(0);
  await context.route(apiRoutePattern, fakeServer.answer);
  await primeShell(page);
  await page.goto(tabAddress, { waitUntil: 'domcontentloaded', timeout: 3000 });
  await expect
    .poll(() =>
      page.evaluate(
        (seededProjectCode) =>
          new Promise<boolean>((resolve, reject) => {
            const request = indexedDB.open('tdpm-console-v2');
            request.onerror = () => reject(request.error);
            request.onsuccess = () => {
              const database = request.result;
              const getRequest = database
                .transaction('projectItems', 'readonly')
                .objectStore('projectItems')
                .getAll();
              getRequest.onsuccess = () => {
                database.close();
                resolve(
                  getRequest.result.some(
                    (row: { pjcode?: string; title?: string }) =>
                      row.pjcode === seededProjectCode &&
                      row.title === 'Stored task title',
                  ),
                );
              };
              getRequest.onerror = () => reject(getRequest.error);
            };
          }),
        projectCode,
      ),
    )
    .toBe(true);
  await page.reload({ waitUntil: 'domcontentloaded', timeout: 3000 });
  await expect(
    page.getByText('Stored task title', { exact: true }),
  ).toBeVisible({ timeout: 3000 });
  await page.goto(taskAddress, {
    waitUntil: 'domcontentloaded',
    timeout: 3000,
  });
  await expect(
    page.getByRole('heading', { name: 'Stored task title #42', exact: true }),
  ).toBeVisible({ timeout: 3000 });
  await expect(page.getByText('Stored comment', { exact: true })).toBeVisible({
    timeout: 3000,
  });
  await page
    .getByRole('button', { name: '▸ Description', exact: true })
    .click();
  await expect(page.locator('img[alt="Stored image"]')).toBeVisible({
    timeout: 3000,
  });
  await page.goto(settingsAddress, {
    waitUntil: 'domcontentloaded',
    timeout: 3000,
  });
  await expect(
    page.getByRole('heading', { name: 'Project settings', exact: true }),
  ).toBeVisible({ timeout: 3000 });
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

const apiRoutePattern = '**/v2/api/**';
const snapshotPath = `/v2/api/projects/${projectCode}/snapshot`;
const detailPath = `/v2/api/projects/${projectCode}/items/${projectItemId}/detail`;
const statusSequence = ['Awaiting Workspace', 'Blocked', 'Todo by human'];
const latencyCases = [
  { name: 'normal latency', answeredRoundTripMilliseconds: 0 },
  { name: 'a 2 second round trip', answeredRoundTripMilliseconds: 2000 },
];
const fixtureUpdatedAt = '2026-12-25T00:00:00.000Z';

const fixtureProject = {
  pjcode: projectCode,
  name: 'Fictional Project',
  githubProjectUrl: 'https://github.com/example/fictitious',
  assigneeLogin: assigneeLogin,
  statusOptions: [
    { name: 'Awaiting Workspace', color: 'GREEN' },
    { name: 'Blocked', color: 'RED' },
    { name: 'Todo by human', color: 'YELLOW' },
  ],
  agentOptions: [],
};

const fixtureStory = {
  storyOptionId: 'fictional-story',
  name: 'Fictional story',
  color: 'BLUE',
  description: 'Stored story',
  order: 0,
};

const fixtureItem = (status: string) => ({
  projectItemId: projectItemId,
  kind: 'Issue',
  number: 42,
  title: 'Stored task title',
  status,
  storyOptionId: 'fictional-story',
  agent: null,
  nextActionDate: null,
  nextActionHour: null,
  updatedAt: fixtureUpdatedAt,
  isClosed: false,
  assigneeLogins: [assigneeLogin],
  dependedIssueUrls: [],
  statusLabelTargetStatus: null,
  hasStatusLabelMismatch: false,
});

const fixtureDetail = {
  projectItemId: projectItemId,
  url: 'https://github.com/example/fictitious/issues/42',
  title: 'Stored task title',
  body: `Stored body ![Stored image](${storedImageDataUrl})`,
  labels: ['stored-label'],
  state: 'open',
  stateReason: null,
  comments: [
    {
      commentId: 'stored-comment',
      author: assigneeLogin,
      body: 'Stored comment',
      createdAt: fixtureUpdatedAt,
    },
  ],
  crossReferences: [],
  pullRequest: null,
  relatedPullRequests: [],
  updatedAt: fixtureUpdatedAt,
};

type FakeResponse = { status: number; body: unknown };
type FakeRoute = {
  method: string;
  pattern: RegExp;
  respond: (url: URL, request: PlaywrightRequest) => FakeResponse;
};

const delay = (milliseconds: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, milliseconds));

const createFakeProjectServer = (answeredRoundTripMilliseconds: number) => {
  const appliedOperationKeys = new Set<string>();
  const appliedStatuses: string[] = [];
  const servedPaths: string[] = [];
  const latestRevision = () => 1 + appliedStatuses.length;
  const currentStatus = () =>
    appliedStatuses[appliedStatuses.length - 1] ?? 'Todo by human';
  const fakeRoutes: FakeRoute[] = [
    {
      method: 'GET',
      pattern: /\/snapshot$/,
      respond: () => ({
        status: 200,
        body: {
          latestRevision: latestRevision(),
          project: fixtureProject,
          stories: [fixtureStory],
          projectItems: [fixtureItem(currentStatus())],
        },
      }),
    },
    {
      method: 'GET',
      pattern: /\/changes$/,
      respond: (url) => {
        const cursor = Number(url.searchParams.get('cursor'));
        const entries = appliedStatuses
          .map((status, index) => ({
            revision: index + 2,
            change: { kind: 'upsert', projectItem: fixtureItem(status) },
          }))
          .filter((entry) => entry.revision > cursor);
        return {
          status: 200,
          body:
            cursor === latestRevision()
              ? { kind: 'upToDate', latestRevision: latestRevision() }
              : { kind: 'changes', latestRevision: latestRevision(), entries },
        };
      },
    },
    {
      method: 'GET',
      pattern: /\/items\/[^/]+\/detail$/,
      respond: () => ({ status: 200, body: fixtureDetail }),
    },
    {
      method: 'GET',
      pattern: /\/stream$/,
      respond: () => ({ status: 404, body: { error: 'streamUnavailable' } }),
    },
    {
      method: 'POST',
      pattern: /\/operations$/,
      respond: (_url, request) => {
        const key = request.headers()['idempotency-key'] ?? '';
        const operation: { value: { statusName: string } } =
          request.postDataJSON();
        const isFirstDelivery = !appliedOperationKeys.has(key);
        appliedOperationKeys.add(key);
        appliedStatuses.push(
          ...(isFirstDelivery ? [operation.value.statusName] : []),
        );
        return { status: 200, body: { kind: 'applied' } };
      },
    },
  ];
  const answer = async (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());
    servedPaths.push(`${request.method()} ${url.pathname}`);
    const match = fakeRoutes.find(
      (candidate) =>
        candidate.method === request.method() &&
        candidate.pattern.test(url.pathname),
    );
    const response: FakeResponse =
      match === undefined
        ? { status: 404, body: { error: 'unknownPath' } }
        : match.respond(url, request);
    await delay(answeredRoundTripMilliseconds);
    await route.fulfill({
      status: response.status,
      contentType: 'application/json',
      body: JSON.stringify(response.body),
    });
  };
  return { answer, appliedStatuses, servedPaths };
};

test.describe('stalled connection with stored lists and queued operations', () => {
  for (const latencyCase of latencyCases) {
    test(`queues three operations during a stall and delivers each once at ${latencyCase.name}`, async ({
      context,
      page,
    }) => {
      const fakeServer = createFakeProjectServer(
        latencyCase.answeredRoundTripMilliseconds,
      );
      await context.route(apiRoutePattern, fakeServer.answer);
      await primeShell(page);
      await page.goto(tabAddress, {
        waitUntil: 'domcontentloaded',
        timeout: 3000,
      });
      await expect
        .poll(() =>
          page.evaluate(
            (seededProjectCode) =>
              new Promise<boolean>((resolve, reject) => {
                const request = indexedDB.open('tdpm-console-v2');
                request.onerror = () => reject(request.error);
                request.onsuccess = () => {
                  const database = request.result;
                  const getRequest = database
                    .transaction('projectItems', 'readonly')
                    .objectStore('projectItems')
                    .getAll();
                  getRequest.onsuccess = () => {
                    database.close();
                    resolve(
                      getRequest.result.some(
                        (row: { pjcode?: string; title?: string }) =>
                          row.pjcode === seededProjectCode &&
                          row.title === 'Stored task title',
                      ),
                    );
                  };
                  getRequest.onerror = () => reject(getRequest.error);
                };
              }),
            projectCode,
          ),
        )
        .toBe(true);
      await page.reload({ waitUntil: 'domcontentloaded', timeout: 3000 });
      await expect(
        page.getByText('Stored task title', { exact: true }),
      ).toBeVisible();
      await page.goto(taskAddress, {
        waitUntil: 'domcontentloaded',
        timeout: 3000,
      });
      await expect(
        page.getByRole('heading', {
          name: 'Stored task title #42',
          exact: true,
        }),
      ).toBeVisible();
      await expect
        .poll(() => fakeServer.servedPaths)
        .toEqual(
          expect.arrayContaining([`GET ${snapshotPath}`, `GET ${detailPath}`]),
        );

      const stall = () => neverAnswer();
      await context.route(apiRoutePattern, stall);
      await page.goto(taskAddress, {
        waitUntil: 'domcontentloaded',
        timeout: 3000,
      });
      await expect(
        page.getByRole('heading', {
          name: 'Stored task title #42',
          exact: true,
        }),
      ).toBeVisible({ timeout: 3000 });
      for (const statusName of statusSequence) {
        await page
          .getByRole('button', { name: statusName, exact: true })
          .click();
        await expect(
          page.getByText(`Status → ${statusName}`, { exact: true }),
        ).toBeVisible({ timeout: 3000 });
      }
      await expect
        .poll(() => readPendingOperations(page), { timeout: 3000 })
        .toHaveLength(3);
      expect(fakeServer.appliedStatuses).toEqual([]);

      await context.unroute(apiRoutePattern, stall);
      await expect.poll(() => readPendingOperations(page)).toHaveLength(0);
      const changes: {
        entries: Array<{ change: { projectItem: { status: string } } }>;
      } = await page.evaluate(async (seededProjectCode) => {
        const response = await fetch(
          `/v2/api/projects/${seededProjectCode}/changes?cursor=1`,
        );
        return response.json();
      }, projectCode);
      expect(
        changes.entries.map((entry) => entry.change.projectItem.status).sort(),
      ).toEqual([...statusSequence].sort());
    });
  }
});
