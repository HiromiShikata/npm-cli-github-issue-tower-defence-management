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
    await page.addInitScript(() => {
      indexedDB.deleteDatabase('tdpm-console-v2');
      const request = indexedDB.open('tdpm-console-v2', 2);
      request.onupgradeneeded = () => {
        const database = request.result;
        database.createObjectStore('projects', { keyPath: 'pjcode' });
      };
      request.onsuccess = () => {
        const database = request.result;
        const transaction = database.transaction('projects', 'readwrite');
        transaction.objectStore('projects').put({ pjcode: 'demo', name: null });
      };
    });
    await page.goto('/v2/projects/demo/stories');
    await expect(page.getByRole('button', { name: 'Reload' })).toBeVisible();
    await page.keyboard.press('Tab');
    await expect(page.getByRole('button', { name: 'Reload' })).toBeFocused();
    await page.keyboard.press('Enter');
    expect(errors.length).toBeGreaterThan(0);
  });
});
