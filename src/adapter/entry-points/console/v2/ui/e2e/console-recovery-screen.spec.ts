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
            request.result.createObjectStore('projects', { keyPath: 'pjcode' });
          };
          request.onsuccess = () => {
            const database = request.result;
            const transaction = database.transaction('projects', 'readwrite');
            transaction.objectStore('projects').put({
              pjcode: 'demo',
              name: null,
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
    expect(errors.some((error) => error.includes('Malformed row'))).toBe(true);
  });
});
