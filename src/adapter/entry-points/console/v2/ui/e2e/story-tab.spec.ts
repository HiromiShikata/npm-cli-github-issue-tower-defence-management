import { expect, type Page, test } from '@playwright/test';

const openV2Stories = async (page: Page) => {
  await page.goto('/v2/icon.svg');
  await page.evaluate(() => localStorage.setItem('tdpm-console-version', 'v2'));
  await page.goto('/v2/projects/acme/stories');
};

const seedStoryTab = async (page: Page) => {
  await openV2Stories(page);
  await page.evaluate(async () => {
    const request = indexedDB.open('tdpm-console-v2');
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const transaction = database.transaction(
      ['projects', 'stories', 'projectItems'],
      'readwrite',
    );
    transaction.objectStore('projects').put({
      pjcode: 'acme',
      name: 'Acme project',
      githubProjectUrl: 'https://github.com/example/acme',
    });
    transaction.objectStore('stories').put({
      pjcode: 'acme',
      storyOptionId: 'story-a',
      name: 'Planning',
      color: 'BLUE',
      description: 'Release planning',
      order: 1,
    });
    transaction.objectStore('stories').put({
      pjcode: 'acme',
      storyOptionId: 'story-b',
      name: 'Archived',
      color: 'GRAY',
      description: '',
      order: 2,
    });
    transaction.objectStore('projectItems').put({
      pjcode: 'acme',
      projectItemId: 'item-1',
      kind: 'Issue',
      number: 1,
      title: 'Release checklist',
      status: 'Todo',
      storyOptionId: 'story-a',
      agent: null,
      nextActionDate: null,
      nextActionHour: null,
      updatedAt: new Date('2026-12-24T00:00:00Z').toISOString(),
      isClosed: false,
      assigneeLogins: [],
      dependedIssueUrls: [],
      statusLabelTargetStatus: null,
      hasStatusLabelMismatch: false,
    });
    await new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
    });
    database.close();
  });
  await page.reload();
  await expect(page.getByText('Planning', { exact: true })).toBeVisible();
};

test('walks the stories controls, records a pending status change, redraws within 50 ms, and persists the URL', async ({
  page,
}) => {
  await seedStoryTab(page);
  await expect(page.getByText('Tasks 1 / 1')).toBeVisible();
  await expect(page.getByText('Stories 1 / 2')).toBeVisible();
  await page.getByLabel('ストーリーとタスクを検索').fill('checklist');
  await expect(page.getByText('Release checklist')).toBeVisible();
  await page.getByRole('button', { name: '検索をクリア' }).click();
  await page
    .getByRole('group', { name: 'Status' })
    .getByLabel('Todo')
    .uncheck();
  await page.getByRole('group', { name: 'Status' }).getByLabel('Done').check();
  await expect(page).toHaveURL(/status=Done/);
  await page.getByRole('button', { name: 'Clear' }).click();
  await page.getByLabel('Hide archived').uncheck();
  await page.getByLabel('Hide triggered').check();
  await page.getByLabel('Hide empty').check();
  await page.getByLabel('Depended Issue URL').check();
  await expect(page.getByLabel('Set depended issue URL')).toBeVisible();
  await page.getByLabel('Hide tasks').click();
  await page.getByLabel('Show tasks').click();

  const client = await page.context().newCDPSession(page);
  await client.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  await page.getByLabel('Set status').evaluate(() => {
    const select = document.querySelector<HTMLSelectElement>(
      '[aria-label="Set status"]',
    );
    document.documentElement.dataset.storyTabInputAt = '';
    document.documentElement.dataset.storyTabMutationAt = '';
    select?.addEventListener('input', () => {
      document.documentElement.dataset.storyTabInputAt = String(
        performance.now(),
      );
    });
    const observer = new MutationObserver(() => {
      document.documentElement.dataset.storyTabInputAt !== '' &&
        (() => {
          document.documentElement.dataset.storyTabMutationAt = String(
            performance.now(),
          );
          observer.disconnect();
        })();
    });
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      characterData: true,
    });
  });
  await page.getByLabel('Set status').selectOption({ label: 'In Progress' });
  await expect
    .poll(() =>
      page.evaluate(() => document.documentElement.dataset.storyTabMutationAt),
    )
    .not.toBe('');
  const elapsed = await page.evaluate(
    () =>
      Number(document.documentElement.dataset.storyTabMutationAt) -
      Number(document.documentElement.dataset.storyTabInputAt),
  );
  expect(elapsed).toBeLessThanOrEqual(50);
  const pending = await page.evaluate(async () => {
    const request = indexedDB.open('tdpm-console-v2');
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const rows = await new Promise<unknown[]>((resolve, reject) => {
      const transaction = database.transaction('pendingOperations', 'readonly');
      const request = transaction.objectStore('pendingOperations').getAll();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    database.close();
    return rows;
  });
  expect(pending).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ kind: 'SetStatus', projectItemId: 'item-1' }),
    ]),
  );
  const persistedUrl = page.url();
  await page.reload();
  await expect(page).toHaveURL(persistedUrl);
});
