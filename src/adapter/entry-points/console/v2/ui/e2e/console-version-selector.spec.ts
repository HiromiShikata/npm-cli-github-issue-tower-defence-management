import { expect, type Page, test } from '@playwright/test';

const prepareStoredVersion = async (page: Page, value: 'v1' | 'v2') => {
  await page.goto('/v2/icon.svg');
  await page.evaluate((storedValue) => {
    localStorage.setItem('tdpm-console-version', storedValue);
  }, value);
};

const setStoredVersion = async (page: Page, value: 'v1' | 'v2') => {
  await prepareStoredVersion(page, value);
};

const openTabTolerantly = async (page: Page, url: string) => {
  let committed = false;
  try {
    await page.goto(url, { waitUntil: 'commit' });
    committed = true;
  } catch (error: unknown) {
    if (
      !(error instanceof Error) ||
      !error.message.includes('net::ERR_ABORTED')
    ) {
      throw error;
    }
  }
  if (committed) await page.waitForLoadState('load');
};

const waitForLocalDatabase = async (page: Page) => {
  await page.waitForFunction(async () => {
    const databases = await indexedDB.databases();
    if (!databases.some(({ name }) => name === 'tdpm-console-v2')) return false;
    return new Promise<boolean>((resolve) => {
      const request = indexedDB.open('tdpm-console-v2');
      request.onsuccess = () => {
        const database = request.result;
        const hasPendingOperations =
          database.objectStoreNames.contains('pendingOperations');
        database.close();
        resolve(hasPendingOperations);
      };
      request.onerror = () => resolve(false);
      request.onblocked = () => resolve(false);
    });
  });
};

const makeIndexedDbOpenFailure = async (page: Page) => {
  await page.addInitScript(() => {
    window.indexedDB.open = (() => {
      const request = {
        error: null as DOMException | null,
        onerror: null as ((event: Event) => void) | null,
      };
      setTimeout(() => {
        request.error = new DOMException('blocked', 'UnknownError');
        request.onerror?.(new Event('error'));
      }, 0);
      return request as unknown as IDBOpenDBRequest;
    }) as typeof window.indexedDB.open;
  });
};

test('redirects a V2 tab to V1 when the stored version is v1', async ({
  page,
}) => {
  await setStoredVersion(page, 'v1');
  await openTabTolerantly(page, '/v2/projects/acme/queued');
  await page.waitForURL(/\/projects\/acme\/queued$/);
  await expect(page).toHaveURL(/\/projects\/acme\/queued$/);
});

test('keeps a V2 tab when the stored version is v2', async ({ page }) => {
  await setStoredVersion(page, 'v2');
  await openTabTolerantly(page, '/v2/projects/acme/queued');
  await page.waitForURL(/\/v2\/projects\/acme\/queued$/);
  await expect(page).toHaveURL(/\/v2\/projects\/acme\/queued$/);
});

test('switches from V2 to V1 through the version selector', async ({
  page,
}) => {
  await setStoredVersion(page, 'v2');
  await openTabTolerantly(page, '/v2/projects/acme/queued');
  await page
    .getByRole('combobox', { name: 'Console version' })
    .selectOption('v1');
  await page.waitForURL(/\/projects\/acme\/queued$/);
  await expect(page).toHaveURL(/\/projects\/acme\/queued$/);
  await expect
    .poll(() =>
      page.evaluate(() => localStorage.getItem('tdpm-console-version')),
    )
    .toBe('v1');
});

test('shows the rejected operation count in the header', async ({ page }) => {
  await setStoredVersion(page, 'v2');
  await openTabTolerantly(page, '/v2/projects/acme/queued');
  await waitForLocalDatabase(page);
  await page.evaluate(async () => {
    const databaseRequest = indexedDB.open('tdpm-console-v2');
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      databaseRequest.onsuccess = () => resolve(databaseRequest.result);
      databaseRequest.onerror = () => reject(databaseRequest.error);
    });
    const transaction = database.transaction('pendingOperations', 'readwrite');
    const store = transaction.objectStore('pendingOperations');
    const row = (operationId: string, state: 'Rejected' | 'Queued') => ({
      pjcode: 'acme',
      operationId,
      kind: 'Status',
      projectItemId: `item-${operationId}`,
      valueJson: JSON.stringify({
        kind: 'Status',
        statusName: 'Preparation',
        commentBody: null,
      }),
      state,
      attemptCount: 0,
      rejectionReason: state === 'Rejected' ? 'invalid' : null,
      createdAt: new Date('2026-12-24T00:00:00Z').toISOString(),
    });
    store.put(row('rejected-1', 'Rejected'));
    store.put(row('rejected-2', 'Rejected'));
    store.put(row('queued-1', 'Queued'));
    await new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
    });
    database.close();
  });
  await page.reload();
  await expect(page.getByTestId('rejected-operation-count')).toContainText('2');
});

test('redirects the V2 root to the V1 root when the stored version is v1', async ({
  page,
}) => {
  await setStoredVersion(page, 'v1');
  await page.route(
    (url) => new URL(url).pathname === '/',
    (route) =>
      route.fulfill({
        status: 200,
        contentType: 'text/html',
        body: '<!doctype html><title>V1 root</title>',
      }),
  );
  const navigation = openTabTolerantly(page, '/v2/');
  await expect.poll(() => new URL(page.url()).pathname).toBe('/');
  await navigation;
});

test('keeps the V2 root when the stored version is v2', async ({ page }) => {
  await setStoredVersion(page, 'v2');
  await openTabTolerantly(page, '/v2/');
  await expect.poll(() => new URL(page.url()).pathname).toBe('/v2/');
});

test('redirects a V2 tab to V1 when IndexedDB cannot open', async ({
  page,
}) => {
  await makeIndexedDbOpenFailure(page);
  await prepareStoredVersion(page, 'v1');
  await openTabTolerantly(page, '/v2/projects/acme/queued');
  await expect
    .poll(() => new URL(page.url()).pathname)
    .toBe('/projects/acme/queued');
});

test('shows the rejected count as unavailable, not zero, when the store cannot be read', async ({
  page,
}) => {
  await makeIndexedDbOpenFailure(page);
  await prepareStoredVersion(page, 'v2');
  await openTabTolerantly(page, '/v2/projects/acme/queued');
  const rejectedOperationCount = page.getByTestId('rejected-operation-count');
  await expect(rejectedOperationCount).toHaveText('?');
  await expect(rejectedOperationCount).toHaveAttribute(
    'aria-label',
    'Rejected operations unavailable',
  );
});
