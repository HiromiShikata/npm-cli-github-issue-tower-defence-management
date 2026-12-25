import { expect, test } from '@playwright/test';

test('stores a project, requests durable storage, syncs after reconnect, and elects one stream owner', async ({
  context,
}) => {
  let changesRequestCount = 0;
  let streamRequestCount = 0;
  await context.addInitScript(() => {
    localStorage.setItem('tdpm-console-version', 'v2');
    localStorage.setItem('tdpm-console-v2-sync', 'on');
  });
  await context.addInitScript(() => {
    const storage = navigator.storage;
    const persist = storage.persist.bind(storage);
    Object.defineProperty(storage, 'persist', {
      configurable: true,
      value: async () => {
        (
          window as Window & { durableStoragePersistCalls?: number }
        ).durableStoragePersistCalls =
          ((window as Window & { durableStoragePersistCalls?: number })
            .durableStoragePersistCalls ?? 0) + 1;
        return persist();
      },
    });
  });
  await context.route('**/v2/api/projects/demo/snapshot', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        latestRevision: 1,
        project: {
          pjcode: 'demo',
          name: 'Demo project',
          githubProjectUrl: 'https://github.com/example/repository',
        },
        stories: [],
        projectItems: [],
      }),
    });
  });
  await context.route(
    '**/v2/api/projects/demo/changes?cursor=*',
    async (route) => {
      changesRequestCount += 1;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ kind: 'upToDate', latestRevision: 1 }),
      });
    },
  );
  await context.route(
    '**/v2/api/projects/demo/stream?cursor=*',
    async (route) => {
      streamRequestCount += 1;
      await route.fulfill({
        status: 200,
        headers: { 'content-type': 'text/event-stream' },
        body: ': connected\n\n',
      });
    },
  );

  const firstPage = await context.newPage();
  await firstPage.goto('/v2/projects/demo/todo-by-human');
  await firstPage.waitForURL('**/projects/demo/**');
  await expect
    .poll(async () =>
      firstPage.evaluate(async () => {
        const databaseRequest = indexedDB.open('tdpm-console-v2');
        return await new Promise<unknown>((resolve) => {
          databaseRequest.onsuccess = () => {
            const database = databaseRequest.result;
            const transaction = database.transaction('projects', 'readonly');
            const request = transaction.objectStore('projects').get('demo');
            request.onsuccess = () => resolve(request.result);
          };
        });
      }),
    )
    .toMatchObject({ pjcode: 'demo' });
  await expect(
    firstPage.evaluate(
      () =>
        (window as Window & { durableStoragePersistCalls?: number })
          .durableStoragePersistCalls,
    ),
  ).resolves.toBe(1);
  await expect.poll(() => changesRequestCount).toBeGreaterThan(0);

  await context.setOffline(true);
  await context.setOffline(false);
  await expect
    .poll(() => changesRequestCount, { timeout: 10000 })
    .toBeGreaterThan(1);

  const secondPage = await context.newPage();
  await secondPage.goto('/v2/projects/demo/todo-by-human');
  await expect.poll(() => streamRequestCount).toBe(1);
  await secondPage.close();
  await firstPage.close();
});

test('does not start sync when the project sync flag is off', async ({
  context,
}) => {
  let apiRequestCount = 0;
  let streamRequestCount = 0;
  await context.addInitScript(() => {
    localStorage.setItem('tdpm-console-version', 'v2');
    localStorage.setItem('tdpm-console-v2-sync', 'off');
  });
  await context.addInitScript(() => {
    const storage = navigator.storage;
    const persist = storage.persist.bind(storage);
    Object.defineProperty(storage, 'persist', {
      configurable: true,
      value: async () => {
        (
          window as Window & { durableStoragePersistCalls?: number }
        ).durableStoragePersistCalls =
          ((window as Window & { durableStoragePersistCalls?: number })
            .durableStoragePersistCalls ?? 0) + 1;
        return persist();
      },
    });
  });
  await context.route('**/v2/api/**', async (route) => {
    apiRequestCount += 1;
    await route.continue();
  });
  await context.route('**/v2/api/**/stream*', async (route) => {
    streamRequestCount += 1;
    await route.continue();
  });

  const page = await context.newPage();
  await page.goto('/v2/projects/demo/todo-by-human');
  await expect(page).toHaveURL(/\/v2\/projects\/demo\/todo-by-human/);
  await expect(
    page.evaluate(
      () =>
        (window as Window & { durableStoragePersistCalls?: number })
          .durableStoragePersistCalls ?? 0,
    ),
  ).resolves.toBe(0);
  await expect.poll(() => apiRequestCount).toBe(0);
  await expect.poll(() => streamRequestCount).toBe(0);
  await page.close();
});
