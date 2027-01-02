import { expect, test } from '@playwright/test';

test.describe('console recovery screen', () => {
  test.use({ viewport: { width: 400, height: 800 } });

  test('recovers to the V1 tab when the V2 bundle is aborted', async ({
    page,
  }) => {
    await page.route('**/v2/assets/index-*.js', (route) => route.abort());
    await page.goto('/v2/projects/demo/stories');
    await expect(page.getByRole('button', { name: 'Open V1' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Reload' })).toBeVisible();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
    ).toBe(true);
    await page.keyboard.press('Tab');
    await expect(page.getByRole('button', { name: 'Open V1' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page).toHaveURL(/\/projects\/demo\/stories$/);
    await expect
      .poll(() =>
        page.evaluate(() => localStorage.getItem('tdpm-console-version')),
      )
      .toBe('v1');
  });

  test('still opens V1 and logs the error when storing the V1 preference throws', async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(message.text());
    });
    await page.addInitScript(() => {
      const originalSetItem = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key: string, value: string) {
        if (key === 'tdpm-console-version') {
          throw new Error('QuotaExceededError');
        }
        originalSetItem.call(this, key, value);
      };
    });
    await page.route('**/v2/assets/index-*.js', (route) => route.abort());
    await page.goto('/v2/projects/demo/stories');
    await page.getByRole('button', { name: 'Open V1' }).click();
    await expect(page).toHaveURL(/\/projects\/demo\/stories$/);
    expect(errors.some((text) => text.includes('QuotaExceededError'))).toBe(
      true,
    );
  });

  test('recovers when malformed cached project data throws while rendering a real screen', async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(message.text());
    });
    await page.addInitScript(async () => {
      localStorage.setItem('tdpm-console-version', 'v2');
      await new Promise<void>((resolve, reject) => {
        const deletion = indexedDB.deleteDatabase('tdpm-console-v2');
        deletion.onerror = () => reject(deletion.error);
        deletion.onsuccess = () => {
          const request = indexedDB.open('tdpm-console-v2', 1);
          request.onerror = () => reject(request.error);
          request.onupgradeneeded = () => {
            const database = request.result;
            database.createObjectStore('projects', { keyPath: 'pjcode' });
            database.createObjectStore('projectItems', {
              keyPath: ['pjcode', 'projectItemId'],
            });
            database.createObjectStore('pendingOperations', {
              keyPath: ['pjcode', 'operationId'],
            });
          };
          request.onsuccess = () => {
            const database = request.result;
            const transaction = database.transaction(
              ['projects', 'projectItems', 'pendingOperations'],
              'readwrite',
            );
            transaction.objectStore('projects').put({
              pjcode: 'demo',
              name: 'Demo project',
              githubProjectUrl: 'https://github.com/example/demo/projects/1',
              assigneeLogin: '',
            });
            const itemStore = transaction.objectStore('projectItems');
            itemStore.put({
              pjcode: 'demo',
              projectItemId: 'item-1',
              kind: 'Issue',
              number: 1,
              title: 'Cached item',
              status: 'Todo',
              storyOptionId: null,
              agent: null,
              nextActionDate: null,
              nextActionHour: null,
              updatedAt: new Date().toISOString(),
              isClosed: false,
              assigneeLogins: [''],
              dependedIssueUrls: [],
              statusLabelTargetStatus: null,
              hasStatusLabelMismatch: false,
            });
            const pendingStore = transaction.objectStore('pendingOperations');
            pendingStore.put({
              pjcode: 'demo',
              operationId: 'operation-1',
              projectItemId: 'item-1',
              kind: 'Agent',
              valueJson: JSON.stringify({ kind: 'Agent', agentOptionId: {} }),
              state: 'Queued',
              attemptCount: 0,
              rejectionReason: null,
              createdAt: new Date().toISOString(),
            });
            transaction.oncomplete = () => {
              database.close();
              resolve();
            };
            transaction.onerror = () => reject(transaction.error);
          };
        };
      });
    });
    await page.goto('/v2/projects/demo/todo-by-human');
    await expect(page.getByRole('button', { name: 'Reload' })).toBeVisible();
    const reload = page.getByRole('button', { name: 'Reload' });
    await reload.focus();
    await expect(reload).toBeFocused();
    await page.keyboard.press('Enter');
    expect(errors.length).toBeGreaterThan(0);
  });
});
