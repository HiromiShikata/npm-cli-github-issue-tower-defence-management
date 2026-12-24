import { expect, test } from '@playwright/test';

const seedDatabase = async (page: import('@playwright/test').Page) => {
  await page.goto('/v2/');
  await page.evaluate(() => {
    const request = indexedDB.open('tdpm-console-v2');
    request.onupgradeneeded = () => {
      const database = request.result;
      for (const name of [
        'projects',
        'stories',
        'projectItems',
        'syncCursors',
        'pendingOperations',
        'screenSnapshots',
      ]) {
        if (!database.objectStoreNames.contains(name))
          database.createObjectStore(name);
      }
    };
  });
  await page.evaluate(async () => {
    const request = indexedDB.open('tdpm-console-v2');
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const transaction = database.transaction(
      ['projects', 'stories', 'projectItems', 'syncCursors'],
      'readwrite',
    );
    transaction
      .objectStore('projects')
      .put(
        {
          pjcode: 'demo',
          name: 'Demo',
          githubProjectUrl: 'https://github.com/example/demo',
          assigneeLogin: 'owner',
          visibleAssigneeLogins: ['owner'],
          statusOptions: [{ name: 'Awaiting Workspace', color: 'GREEN' }],
          agentOptions: [{ name: 'agent-a', color: 'BLUE' }],
        },
        'demo',
      );
    transaction
      .objectStore('stories')
      .put(
        {
          pjcode: 'demo',
          storyOptionId: 'story-a',
          name: 'Alpha',
          color: 'BLUE',
          description: '',
          order: 1,
        },
        'story-a',
      );
    for (let index = 0; index < 200; index += 1) {
      transaction
        .objectStore('projectItems')
        .put(
          {
            pjcode: 'demo',
            projectItemId: `item-${index}`,
            kind: index % 2 === 0 ? 'Issue' : 'PullRequest',
            number: index + 1,
            title: `Realistic work item title ${index} for an offline queue`,
            status: 'Awaiting Owner',
            storyOptionId: 'story-a',
            agent: 'agent-a',
            nextActionDate: null,
            nextActionHour: null,
            updatedAt: '2026-12-24T00:00:00.000Z',
            isClosed: false,
            assigneeLogins: ['owner'],
            dependedIssueUrls: [],
            statusLabelTargetStatus: null,
            hasStatusLabelMismatch: false,
            repositoryNameWithOwner: 'example/demo',
            createdAt: '2026-12-24T00:00:00.000Z',
            boardPosition: index,
          },
          `demo:item-${index}`,
        );
    }
    transaction
      .objectStore('syncCursors')
      .put(
        {
          pjcode: 'demo',
          revision: 1,
          lastFullSyncAt: '2026-12-24T00:00:00.000Z',
        },
        'demo',
      );
    await new Promise<void>((resolve, reject) => {
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
    });
    database.close();
  });
};

test('lists project items offline and redraws ok and undo within 50ms', async ({
  page,
}) => {
  await seedDatabase(page);
  await page.goto('/v2/projects/demo/prs');
  await expect(page.getByTestId('item-row')).toHaveCount(200);
  await expect(page.getByTestId('story-group')).toContainText('Alpha');
  await page.getByTestId('item-row').first().click();
  await expect(page).toHaveURL(/\/v2\/projects\/demo\/items\/item-0$/);
  await page.goBack();
  await page
    .getByRole('button', { name: 'ok & Awaiting Workspace' })
    .first()
    .click();
  const okElapsed = await page.evaluate(() => {
    const start = performance.now();
    return new Promise<number>((resolve) => {
      const observer = new MutationObserver(() => {
        if (!document.querySelector('[data-item-id="item-0"]')) {
          observer.disconnect();
          resolve(performance.now() - start);
        }
      });
      observer.observe(document.body, { childList: true, subtree: true });
    });
  });
  expect(okElapsed).toBeLessThanOrEqual(50);
  await page.getByRole('button', { name: 'Undo' }).click();
  const undoElapsed = await page.evaluate(() => {
    const start = performance.now();
    return new Promise<number>((resolve) => {
      const observer = new MutationObserver(() => {
        if (document.querySelector('[data-item-id="item-0"]')) {
          observer.disconnect();
          resolve(performance.now() - start);
        }
      });
      observer.observe(document.body, { childList: true, subtree: true });
    });
  });
  expect(undoElapsed).toBeLessThanOrEqual(50);
  await page.evaluate(() => {
    const request = indexedDB.open('tdpm-console-v2');
    request.onsuccess = () => request.result.close();
  });
  await expect(page.getByTestId('item-row')).toHaveCount(200);
});
