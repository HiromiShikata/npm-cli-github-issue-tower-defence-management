import { expect, type Page, type Response, test } from '@playwright/test';
import { awaitingOwnerListSettingsStorageKey } from '../src/pages/project-tab/items/adapter/repository/awaitingOwnerListSettings';

const prepareStoredVersion = async (page: Page) => {
  await page.goto('/v2/icon.svg');
  await page.evaluate(() => {
    localStorage.setItem('tdpm-console-version', 'v2');
    localStorage.setItem(
      'tdpm-console-v2-comment-fold-settings',
      JSON.stringify({ oldestCount: 4, latestCount: 7 }),
    );
    localStorage.setItem(
      awaitingOwnerListSettingsStorageKey,
      JSON.stringify({ showExecutiveSummaryAndActionButton: false }),
    );
  });
};

const openProject = async (page: Page) => {
  await page.goto('/v2/projects/acme/todo-by-human');
  await expect(
    page.getByRole('button', { name: 'Open max settings' }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Open max settings' }).click();
  await expect(page).toHaveURL(/\/v2\/projects\/acme\/settings$/);
};

const isProjectsUrl = (url: URL) => url.pathname === '/v2/api/projects';

const holdProjectsRequest = async (page: Page) => {
  let release: (() => void) | undefined;
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(isProjectsUrl, async (route) => {
    expect(route.request().method()).toBe('GET');
    await released;
    await route.continue();
  });
  return () => release?.();
};

const waitForProjectsResponse = (page: Page) =>
  page.waitForResponse((response) => isProjectsUrl(new URL(response.url())));

const maximumPreparingIssuesCountOf = async (
  response: Pick<Response, 'status' | 'json'>,
  pjcode: string,
) => {
  expect(response.status()).toBe(200);
  const body: {
    projects: Array<{
      pjcode: string;
      maximumPreparingIssuesCount: number | null;
    }>;
  } = await response.json();
  const project = body.projects.find((entry) => entry.pjcode === pjcode);
  const count = project?.maximumPreparingIssuesCount;
  expect(count).toEqual(expect.any(Number));
  return String(count);
};

type PreparationLimitSeed = {
  pjcode: string;
  repositoryNameWithOwner?: string;
  maximumPreparingIssuesCount: number | null;
};

const openProjectScreen = async (page: Page) => {
  await page.goto('/v2/projects/acme/todo-by-human');
  await expect(
    page.getByRole('button', { name: 'Open max settings' }),
  ).toBeVisible();
};

const waitForPreparationLimitListStore = async (page: Page) => {
  await page.waitForFunction(async () => {
    const databases = await indexedDB.databases();
    if (!databases.some(({ name }) => name === 'tdpm-console-v2')) return false;
    return new Promise<boolean>((resolve) => {
      const request = indexedDB.open('tdpm-console-v2');
      request.onsuccess = () => {
        const database = request.result;
        const hasPreparationLimitListStore = database.objectStoreNames.contains(
          'projectPreparationLimitLists',
        );
        database.close();
        resolve(hasPreparationLimitListStore);
      };
      request.onerror = () => resolve(false);
      request.onblocked = () => resolve(false);
    });
  });
};

const seedPreparationLimitList = async (
  page: Page,
  projects: PreparationLimitSeed[],
  syncedAt = '2026-12-24T00:00:00.000Z',
) => {
  await waitForPreparationLimitListStore(page);
  await page.evaluate(
    ({ projects: seededProjects, syncedAt: seededAt }) => {
      const request = indexedDB.open('tdpm-console-v2');
      return new Promise<void>((resolve, reject) => {
        request.onerror = () => reject(request.error);
        request.onblocked = () => reject(new Error('Database open blocked'));
        request.onsuccess = () => {
          const database = request.result;
          const transaction = database.transaction(
            'projectPreparationLimitLists',
            'readwrite',
          );
          transaction.objectStore('projectPreparationLimitLists').put({
            id: 'current',
            projects: seededProjects,
            syncedAt: seededAt,
          });
          transaction.oncomplete = () => {
            database.close();
            resolve();
          };
          transaction.onerror = () => reject(transaction.error);
          transaction.onabort = () => reject(transaction.error);
        };
      });
    },
    { projects, syncedAt },
  );
};

const openSeededSettings = async (
  page: Page,
  projects: PreparationLimitSeed[],
  syncedAt?: string,
) => {
  await openProjectScreen(page);
  await seedPreparationLimitList(page, projects, syncedAt);
  await page.getByRole('button', { name: 'Open max settings' }).click();
  await expect(page).toHaveURL(/\/v2\/projects\/acme\/settings$/);
  await expect(
    page.getByRole('dialog', { name: 'Max settings' }),
  ).toBeVisible();
};

const readPendingPreparationOperations = async (page: Page) =>
  page.evaluate(async () => {
    const request = indexedDB.open('tdpm-console-v2');
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const transaction = database.transaction('pendingOperations', 'readonly');
    const getAllRequest = transaction.objectStore('pendingOperations').getAll();
    const rows = await new Promise<unknown[]>((resolve, reject) => {
      getAllRequest.onsuccess = () => resolve(getAllRequest.result);
      getAllRequest.onerror = () => reject(getAllRequest.error);
    });
    database.close();
    return rows;
  });

test('opens, edits, saves, and closes max settings from a project screen', async ({
  page,
}) => {
  await page.setViewportSize({ width: 412, height: 800 });
  await prepareStoredVersion(page);
  await page.goto('/v2/projects/acme/todo-by-human');
  const openSettingsButton = page.getByRole('button', {
    name: 'Open max settings',
  });
  await expect(openSettingsButton).toBeVisible();
  const openSettingsButtonBox = await openSettingsButton.boundingBox();
  const consoleTabsBox = await page
    .getByRole('navigation', { name: 'Console tabs' })
    .boundingBox();
  if (!openSettingsButtonBox || !consoleTabsBox) {
    throw new Error(
      'Could not measure the max settings button and Console tabs',
    );
  }
  expect(openSettingsButtonBox.y).toBeGreaterThanOrEqual(0);
  expect(
    openSettingsButtonBox.y + openSettingsButtonBox.height,
  ).toBeLessThanOrEqual(consoleTabsBox.y);
  await openProject(page);

  const dialog = page.getByRole('dialog', { name: 'Max settings' });
  await expect(dialog).toHaveAttribute('title', 'Max settings');
  await expect(
    dialog.getByRole('switch', {
      name: 'Show executive summary & action button on Awaiting Owner list (all projects)',
    }),
  ).toBeVisible();
  await expect(
    dialog.getByRole('switch', {
      name: 'Show executive summary & action button on Awaiting Owner list (all projects)',
    }),
  ).toHaveAttribute('aria-checked', 'false');
  await expect(dialog.getByRole('heading', { name: 'Comments' })).toBeVisible();
  await expect(dialog.getByRole('spinbutton', { name: 'Oldest' })).toHaveValue(
    '4',
  );
  await expect(dialog.getByRole('spinbutton', { name: 'Latest' })).toHaveValue(
    '7',
  );

  await dialog
    .getByRole('switch', {
      name: 'Show executive summary & action button on Awaiting Owner list (all projects)',
    })
    .click();
  await dialog.getByRole('spinbutton', { name: 'Oldest' }).fill('12');
  await dialog.getByRole('spinbutton', { name: 'Latest' }).fill('0');

  const pendingRequests: string[] = [];
  page.on('request', (request) => {
    if (request.method() !== 'GET') pendingRequests.push(request.method());
  });
  const redrawDuration = page.evaluate(() => {
    return new Promise<number>((resolve) => {
      const saveButton = document.querySelector<HTMLButtonElement>(
        '[aria-label="Save max settings"]',
      );
      if (!saveButton) throw new Error('Save max settings button not found');
      let pressedAt = 0;
      saveButton.addEventListener(
        'click',
        () => {
          pressedAt = performance.now();
        },
        true,
      );
      const observer = new MutationObserver(() => {
        if (!document.querySelector('[role="dialog"]')) {
          requestAnimationFrame(() => {
            observer.disconnect();
            resolve(performance.now() - pressedAt);
          });
        }
      });
      observer.observe(document.body, { childList: true, subtree: true });
    });
  });
  const client = await page.context().newCDPSession(page);
  await client.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  await dialog.getByRole('button', { name: 'Save max settings' }).click();
  await expect(page.getByRole('dialog', { name: 'Max settings' })).toHaveCount(
    0,
  );
  expect(await redrawDuration).toBeLessThanOrEqual(50);
  expect(pendingRequests).toEqual([]);
  await expect(page).toHaveURL(/\/v2\/projects\/acme\/todo-by-human$/);
  await expect
    .poll(() =>
      page.evaluate(() => ({
        commentFold: localStorage.getItem(
          'tdpm-console-v2-comment-fold-settings',
        ),
        visibility: localStorage.getItem(awaitingOwnerListSettingsStorageKey),
      })),
    )
    .toEqual({
      commentFold: JSON.stringify({ oldestCount: 12, latestCount: 0 }),
      visibility: JSON.stringify({ showExecutiveSummaryAndActionButton: true }),
    });

  await page.getByRole('link', { name: 'Awaiting Owner' }).click();
  await expect(page).toHaveURL(/\/v2\/projects\/acme\/prs$/);
  await page.getByRole('button', { name: 'Open max settings' }).click();
  await expect(page).toHaveURL(/\/v2\/projects\/acme\/settings$/);
  await page.getByRole('button', { name: 'Close max settings' }).click();
  await expect(page).toHaveURL(/\/v2\/projects\/acme\/prs$/);
  await page.goBack();
  await expect(page.getByRole('dialog', { name: 'Max settings' })).toHaveCount(
    0,
  );

  await page.getByRole('link', { name: 'Awaiting Owner' }).click();
  await expect(page).toHaveURL(/\/v2\/projects\/acme\/prs$/);
  await page.getByRole('button', { name: 'Open max settings' }).click();
  await expect(page).toHaveURL(/\/v2\/projects\/acme\/settings$/);
  await page.getByRole('button', { name: 'Save max settings' }).click();
  await expect(page).toHaveURL(/\/v2\/projects\/acme\/prs$/);
  await page.goBack();
  await expect(page.getByRole('dialog', { name: 'Max settings' })).toHaveCount(
    0,
  );

  await openProject(page);
  await dialog.getByRole('spinbutton', { name: 'Oldest' }).fill('99');
  await page.keyboard.press('Escape');
  await expect(page).toHaveURL(/\/v2\/projects\/acme\/todo-by-human$/);

  await openProject(page);
  await dialog.getByRole('spinbutton', { name: 'Latest' }).fill('88');
  await page.goBack();
  await expect(page).toHaveURL(/\/v2\/projects\/acme\/todo-by-human$/);

  await openProject(page);
  await dialog.getByRole('button', { name: 'Close max settings' }).click();
  await expect(page).toHaveURL(/\/v2\/projects\/acme\/todo-by-human$/);
});

test('closes direct settings URLs to the project todo-by-human screen', async ({
  page,
}) => {
  await prepareStoredVersion(page);
  await page.goto('/v2/projects/acme/settings');
  await expect(
    page.getByRole('dialog', { name: 'Max settings' }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Close max settings' }).click();
  await expect(page).toHaveURL(/\/v2\/projects\/acme\/todo-by-human$/);
});

test('shows cached project preparation limits in the V1 order and preserves them during sync', async ({
  page,
}) => {
  await prepareStoredVersion(page);
  const releaseProjectsRequest = await holdProjectsRequest(page);
  await openSeededSettings(page, [
    {
      pjcode: 'acme',
      repositoryNameWithOwner: 'acme/tasks',
      maximumPreparingIssuesCount: 5,
    },
    { pjcode: 'umbrella', maximumPreparingIssuesCount: null },
  ]);

  const dialog = page.getByRole('dialog', { name: 'Max settings' });
  const preparationInputs = dialog.getByRole('spinbutton', {
    name: /Maximum preparing issues count for /,
  });
  await expect(preparationInputs).toHaveCount(2);
  await expect(preparationInputs.nth(0)).toHaveValue('5');
  await expect(preparationInputs.nth(0)).toHaveAttribute('type', 'number');
  await expect(preparationInputs.nth(0)).toHaveAttribute('min', '0');
  await expect(preparationInputs.nth(0)).toHaveAttribute('max', '999');
  await expect(preparationInputs.nth(0)).toHaveAttribute('step', '1');
  await expect(preparationInputs.nth(1)).toHaveValue('');
  await expect(
    dialog.getByRole('link', { name: 'Create task in acme' }),
  ).toHaveAttribute('href', 'https://github.com/acme/tasks/issues/new');
  await expect(
    dialog.getByRole('link', { name: 'Create task in acme' }),
  ).toHaveAttribute('target', '_blank');
  await expect(dialog.getByRole('switch')).toBeVisible();
  await expect(dialog.getByRole('heading', { name: 'Comments' })).toBeVisible();
  await expect(
    dialog.getByRole('button', { name: 'Save max settings' }),
  ).toBeVisible();
  await expect(preparationInputs.nth(0)).toHaveValue('5');
  const response = waitForProjectsResponse(page);
  releaseProjectsRequest();
  expect((await response).status()).toBe(200);
});

test('loads project preparation limits after an empty cache sync', async ({
  page,
}) => {
  await prepareStoredVersion(page);
  const releaseProjectsRequest = await holdProjectsRequest(page);
  const response = waitForProjectsResponse(page);
  await openProjectScreen(page);
  await page.getByRole('button', { name: 'Open max settings' }).click();
  const dialog = page.getByRole('dialog', { name: 'Max settings' });
  await expect(dialog.getByText('Loading…')).toBeVisible();
  releaseProjectsRequest();
  const serverCount = await maximumPreparingIssuesCountOf(
    await response,
    'acme',
  );
  await expect(
    dialog.getByRole('spinbutton', {
      name: 'Maximum preparing issues count for acme',
    }),
  ).toHaveValue(serverCount);
});

test('saves only changed preparation limits as queued operations and reopens offline', async ({
  page,
}) => {
  await prepareStoredVersion(page);
  const submittedOperations: Array<{
    method: string;
    body: unknown;
  }> = [];
  await page.route(
    (url) => new URL(url).pathname === '/v2/api/projects/acme/operations',
    async (route) => {
      submittedOperations.push({
        method: route.request().method(),
        body: route.request().postDataJSON(),
      });
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ kind: 'applied' }),
      });
    },
  );
  await openSeededSettings(page, [
    { pjcode: 'acme', maximumPreparingIssuesCount: 5 },
    { pjcode: 'umbrella', maximumPreparingIssuesCount: null },
  ]);
  const dialog = page.getByRole('dialog', { name: 'Max settings' });
  await dialog
    .getByRole('spinbutton', {
      name: 'Maximum preparing issues count for acme',
    })
    .fill('8');
  await page.context().setOffline(true);
  await dialog.getByRole('button', { name: 'Save max settings' }).click();
  await expect(page.getByRole('dialog', { name: 'Max settings' })).toHaveCount(
    0,
  );
  const operations = await readPendingPreparationOperations(page);
  expect(operations).toHaveLength(1);
  expect(operations[0]).toMatchObject({
    pjcode: 'acme',
    kind: 'ProjectMaximumPreparingIssues',
    state: 'Queued',
    projectItemId: null,
    valueJson: JSON.stringify({
      kind: 'ProjectMaximumPreparingIssues',
      maximumPreparingIssuesCount: 8,
    }),
  });
  expect(operations[0]).toMatchObject({
    operationId: expect.stringMatching(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
    ),
  });

  expect(submittedOperations).toEqual([]);

  await page.context().setOffline(false);
  await page.goto('/v2/projects/acme/settings');
  await expect
    .poll(() => submittedOperations)
    .toEqual([
      {
        method: 'POST',
        body: expect.objectContaining({
          kind: 'ProjectMaximumPreparingIssues',
          value: {
            kind: 'ProjectMaximumPreparingIssues',
            maximumPreparingIssuesCount: 8,
          },
        }),
      },
    ]);

  await page.evaluate(async () => {
    const request = indexedDB.open('tdpm-console-v2');
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const transaction = database.transaction(
      'projectPreparationLimitLists',
      'readwrite',
    );
    transaction.objectStore('projectPreparationLimitLists').clear();
    await new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
    database.close();
  });
  const serverCount = await maximumPreparingIssuesCountOf(
    await page.request.get('/v2/api/projects'),
    'acme',
  );
  await page.goto('/v2/projects/acme/settings');
  await expect(
    page.getByRole('spinbutton', {
      name: 'Maximum preparing issues count for acme',
    }),
  ).toHaveValue(serverCount);
});

test('disables save for an invalid preparation limit', async ({ page }) => {
  await prepareStoredVersion(page);
  await openSeededSettings(page, [
    { pjcode: 'acme', maximumPreparingIssuesCount: 5 },
  ]);
  const dialog = page.getByRole('dialog', { name: 'Max settings' });
  const input = dialog.getByRole('spinbutton', {
    name: 'Maximum preparing issues count for acme',
  });
  await input.fill('1000');
  await expect(
    dialog.getByRole('button', { name: 'Save max settings' }),
  ).toBeDisabled();
});

test('reports a failed project preparation limit sync while keeping settings usable', async ({
  page,
}) => {
  await prepareStoredVersion(page);
  const consoleErrors: string[] = [];
  page.on(
    'console',
    (message) =>
      message.type() === 'error' && consoleErrors.push(message.text()),
  );
  await openProjectScreen(page);
  await page.context().clearCookies();
  const response = waitForProjectsResponse(page);
  await page.getByRole('button', { name: 'Open max settings' }).click();
  expect((await response).request().method()).toBe('GET');
  expect((await response).status()).toBe(401);
  await expect(page.getByRole('alert')).toHaveText('Failed to load settings');
  await expect(
    page.getByRole('switch', {
      name: 'Show executive summary & action button on Awaiting Owner list (all projects)',
    }),
  ).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Save max settings' }),
  ).toBeEnabled();
  expect(consoleErrors).not.toEqual([]);
});

test('keeps max settings open when a preparation limit write fails', async ({
  page,
}) => {
  await prepareStoredVersion(page);
  await openSeededSettings(page, [
    { pjcode: 'acme', maximumPreparingIssuesCount: 5 },
  ]);
  await page.evaluate(() => {
    const originalPut = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function put(value, key) {
      const fail = () => {
        throw new DOMException('write unavailable', 'QuotaExceededError');
      };
      return this.name === 'pendingOperations'
        ? fail()
        : originalPut.call(this, value, key);
    };
  });
  const dialog = page.getByRole('dialog', { name: 'Max settings' });
  await dialog
    .getByRole('spinbutton', {
      name: 'Maximum preparing issues count for acme',
    })
    .fill('8');
  await dialog.getByRole('button', { name: 'Save max settings' }).click();
  await expect(dialog).toBeVisible();
  await expect(page.getByRole('alert')).toHaveText('Failed to save settings');
});

test('keeps max settings open and reports a storage failure', async ({
  page,
}) => {
  await prepareStoredVersion(page);
  await page.addInitScript(() => {
    const originalSetItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function setItem(key, value) {
      if (key.startsWith('tdpm-console-v2-')) {
        throw new DOMException('storage is unavailable', 'QuotaExceededError');
      }
      originalSetItem.call(this, key, value);
    };
  });
  await openProject(page);
  await page.getByRole('button', { name: 'Save max settings' }).click();
  await expect(
    page.getByRole('dialog', { name: 'Max settings' }),
  ).toBeVisible();
  await expect(page.getByRole('alert')).toHaveText('Failed to save settings');
});
