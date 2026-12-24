import { expect, type Page, test } from '@playwright/test';

const prepareStoredVersion = async (page: Page) => {
  await page.goto('/v2/icon.svg');
  await page.evaluate(() => {
    localStorage.setItem('tdpm-console-version', 'v2');
  });
};

const openTab = async (page: Page, url: string) => {
  await page.goto(url, { waitUntil: 'commit' }).catch((error: unknown) => {
    if (
      !(error instanceof Error) ||
      !error.message.includes('net::ERR_ABORTED')
    )
      throw error;
  });
  await page.waitForLoadState('load');
};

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

const saveRejectedOperation = async (page: Page) => {
  await page.evaluate(async () => {
    const request = indexedDB.open('tdpm-console-v2');
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const transaction = database.transaction('pendingOperations', 'readwrite');
    transaction.objectStore('pendingOperations').put({
      pjcode: 'acme',
      operationId: 'rejected-after-load',
      kind: 'SetStatus',
      projectItemId: 'item-rejected-after-load',
      changeJson: JSON.stringify({ field: 'status', status: 'Preparation' }),
      state: 'Rejected',
      attemptCount: 1,
      rejectionReason: 'invalid',
      createdAt: new Date('2026-12-24T00:00:00Z').toISOString(),
    });
    await new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
    });
    database.close();
  });
};

test('keeps the rejected count pinned until the page reloads', async ({
  page,
}) => {
  await prepareStoredVersion(page);
  await openTab(page, '/v2/projects/acme/queued');
  await waitForLocalDatabase(page);
  const rejectedOperationCount = page.getByTestId('rejected-operation-count');
  await expect(rejectedOperationCount).toHaveText('0');

  await saveRejectedOperation(page);
  await expect.poll(() => rejectedOperationCount.textContent()).toBe('0');

  await page.reload();
  await expect(rejectedOperationCount).toHaveText('1');
});
