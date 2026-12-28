import { expect, type Page, test } from '@playwright/test';

type SeedProject = {
  pjcode: string;
  name: string;
  githubProjectUrl: string;
  assigneeLogin?: string;
  workflowBlockerStoryName?: string | null;
};

type SeedProjectItem = {
  pjcode: string;
  projectItemId: string;
  kind: 'Issue' | 'PullRequest';
  number: number;
  title: string;
  status: string | null;
  storyOptionId: string | null;
  agent: string | null;
  nextActionDate: string | null;
  nextActionHour: number | null;
  updatedAt: string;
  isClosed: boolean;
  assigneeLogins: string[];
  dependedIssueUrls: string[];
  statusLabelTargetStatus: string | null;
  hasStatusLabelMismatch: boolean;
};

const seedDatabase = async (
  page: Page,
  seed: {
    projects?: SeedProject[];
    stories?: Array<{
      pjcode: string;
      storyOptionId: string;
      name: string;
      color: string;
      description: string;
      order: number;
    }>;
    items?: SeedProjectItem[];
  },
) => {
  await page.evaluate(async (value) => {
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.open('tdpm-console-v2');
      request.onupgradeneeded = () => {
        const database = request.result;
        const stores: Record<string, string | string[]> = {
          projects: 'pjcode',
          stories: ['pjcode', 'storyOptionId'],
          projectItems: ['pjcode', 'projectItemId'],
          projectItemDetails: 'projectItemId',
          comments: ['projectItemId', 'commentId'],
          pendingOperations: ['pjcode', 'operationId'],
          syncCursors: 'pjcode',
          screenSnapshots: 'screenUrl',
          projectPreparationLimitLists: 'id',
        };
        for (const [name, keyPath] of Object.entries(stores)) {
          if (!database.objectStoreNames.contains(name))
            database.createObjectStore(name, { keyPath });
        }
      };
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const database = request.result;
        const transaction = database.transaction(
          ['projects', 'stories', 'projectItems'],
          'readwrite',
        );
        transaction.objectStore('projects').clear();
        transaction.objectStore('stories').clear();
        transaction.objectStore('projectItems').clear();
        for (const project of value.projects ?? [])
          transaction.objectStore('projects').put(project);
        for (const story of value.stories ?? [])
          transaction.objectStore('stories').put(story);
        for (const item of value.items ?? [])
          transaction.objectStore('projectItems').put(item);
        transaction.oncomplete = () => {
          database.close();
          resolve();
        };
        transaction.onerror = () => reject(transaction.error);
      };
    });
  }, seed);
};

const openProject = async (
  page: Page,
  options: {
    generatedAt?: string;
    projects?: SeedProject[];
    stories?: Array<{
      pjcode: string;
      storyOptionId: string;
      name: string;
      color: string;
      description: string;
      order: number;
    }>;
    items?: SeedProjectItem[];
  } = {},
) => {
  await page.goto('/v2/icon.svg');
  await page.evaluate(() => {
    localStorage.setItem('tdpm-console-version', 'v2');
    localStorage.setItem(
      'tdpm-timer-settings',
      JSON.stringify({
        timerMode: true,
        projectMinutes: { acme: 30 },
      }),
    );
    sessionStorage.setItem(
      'consoleProjectTimerStart',
      JSON.stringify({ pjcode: 'acme', startedAtMs: Date.now() }),
    );
    sessionStorage.removeItem('console-snapshot-generated-at-seen');
  });
  await seedDatabase(page, {
    projects: options.projects ?? [
      {
        pjcode: 'acme',
        name: 'Acme project',
        githubProjectUrl: 'https://github.com/example/acme',
        assigneeLogin: 'owner',
      },
    ],
    stories: options.stories,
    items: options.items,
  });
  if (options.generatedAt !== undefined) {
    await page.evaluate((generatedAt) => {
      localStorage.setItem('console-snapshot-generated-at', generatedAt);
    }, options.generatedAt);
  } else {
    await page.evaluate(() =>
      localStorage.removeItem('console-snapshot-generated-at'),
    );
  }
  await page.goto('/v2/projects/acme/queued');
};

const seedPreparationLimitList = async (
  page: Page,
  projects: Array<{
    pjcode: string;
    repositoryNameWithOwner?: string;
    maximumPreparingIssuesCount: number | null;
  }>,
) => {
  await page.evaluate((value) => {
    return new Promise<void>((resolve, reject) => {
      const request = indexedDB.open('tdpm-console-v2');
      request.onerror = () => reject(request.error);
      request.onsuccess = () => {
        const database = request.result;
        const transaction = database.transaction(
          'projectPreparationLimitLists',
          'readwrite',
        );
        transaction.objectStore('projectPreparationLimitLists').put({
          id: 'current',
          projects: value,
          syncedAt: '2026-12-25T00:00:00.000Z',
        });
        transaction.oncomplete = () => {
          database.close();
          resolve();
        };
        transaction.onerror = () => reject(transaction.error);
      };
    });
  }, projects);
};

const readPendingOperations = async (page: Page) =>
  page.evaluate(async () => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('tdpm-console-v2');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const rows = await new Promise<unknown[]>((resolve, reject) => {
      const request = database
        .transaction('pendingOperations')
        .objectStore('pendingOperations')
        .getAll();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    database.close();
    return rows.map((row) =>
      JSON.parse((row as { valueJson: string }).valueJson),
    );
  });

const readPendingOperationRows = async (page: Page) =>
  page.evaluate(async () => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('tdpm-console-v2');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    const rows = await new Promise<unknown[]>((resolve, reject) => {
      const request = database
        .transaction('pendingOperations')
        .objectStore('pendingOperations')
        .getAll();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    database.close();
    return rows.map((row) => ({
      ...(JSON.parse((row as { valueJson: string }).valueJson) as object),
      state: (row as { state: string }).state,
    }));
  });

const clearPendingOperations = async (page: Page) =>
  page.evaluate(async () => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('tdpm-console-v2');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(
        'pendingOperations',
        'readwrite',
      );
      transaction.objectStore('pendingOperations').clear();
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
    });
    database.close();
  });

test.describe('V2 header parity acceptance criteria', () => {
  test('AC1 renders the timer band only while running and shows the expired V1 label', async ({
    page,
  }) => {
    await openProject(page);
    await expect(page.getByTestId('console-project-timer-band')).toContainText(
      /\d{2}:\d{2}/,
    );
    await page.evaluate(() =>
      sessionStorage.removeItem('consoleProjectTimerStart'),
    );
    await page.reload();
    await expect(page.getByTestId('console-project-timer-band')).toHaveCount(0);
    await page.evaluate(() => {
      sessionStorage.setItem(
        'consoleProjectTimerStart',
        JSON.stringify({
          pjcode: 'acme',
          startedAtMs: Date.now() - 31 * 60 * 1000,
        }),
      );
    });
    await page.reload();
    await expect(page.getByTestId('console-project-timer-band')).toContainText(
      'Move to next project',
    );
  });

  test('AC2 opens Timer settings and saves the V1 localStorage contract', async ({
    page,
  }) => {
    await openProject(page);
    await page.getByRole('button', { name: 'Timer', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Timer' });
    await expect(dialog).toBeVisible();
    await dialog.getByLabel('Timer Mode').click();
    await dialog.getByRole('button', { name: 'Save and Close' }).click();
    await expect
      .poll(() =>
        page.evaluate(() => localStorage.getItem('tdpm-timer-settings')),
      )
      .toBeTruthy();
  });

  test('AC2b opens the same tab of the chosen project from the project menu', async ({
    page,
  }) => {
    await openProject(page, {
      projects: [
        {
          pjcode: 'acme',
          name: 'Acme project',
          githubProjectUrl: 'https://github.com/example/acme',
          assigneeLogin: 'owner',
        },
        {
          pjcode: 'beta',
          name: 'Beta project',
          githubProjectUrl: 'https://github.com/example/beta',
          assigneeLogin: 'owner',
        },
      ],
    });
    await page.getByRole('button', { name: 'Select project' }).click();
    await page.getByRole('menuitem', { name: 'beta' }).click();
    await expect(page).toHaveURL(/\/v2\/projects\/beta\/queued$/);
  });

  test('AC3 enqueues one TimerSettings operation and never a Timer operation', async ({
    page,
  }) => {
    await openProject(page);
    await page.getByRole('button', { name: 'Timer', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Timer' });
    await dialog.getByRole('button', { name: 'Save and Close' }).click();
    await expect
      .poll(async () =>
        page.evaluate(async () => {
          const database = await new Promise<IDBDatabase>((resolve, reject) => {
            const request = indexedDB.open('tdpm-console-v2');
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
          });
          const rows = await new Promise<unknown[]>((resolve, reject) => {
            const request = database
              .transaction('pendingOperations')
              .objectStore('pendingOperations')
              .getAll();
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
          });
          database.close();
          return rows.map((row) =>
            JSON.parse((row as { valueJson: string }).valueJson),
          );
        }),
      )
      .toEqual([
        {
          kind: 'TimerSettings',
          timerMode: true,
          projectMinutes: { acme: 30 },
        },
      ]);
  });

  test('AC-501 rejects unsupported header writes with the correct display rules', async ({
    page,
  }) => {
    await page.route(
      (url) => new URL(url).pathname.endsWith('/operations'),
      (route) =>
        route.fulfill({
          status: 501,
          contentType: 'application/json',
          body: JSON.stringify({ kind: 'unsupportedKind' }),
        }),
    );
    await openProject(page);
    await page.getByRole('button', { name: 'Timer', exact: true }).click();
    const timerDialog = page.getByRole('dialog', { name: 'Timer' });
    await timerDialog.getByLabel('Timer Mode').uncheck();
    await timerDialog.getByLabel('Minutes for acme').fill('10');
    await timerDialog.getByRole('button', { name: 'Save and Close' }).click();
    await expect
      .poll(() => readPendingOperationRows(page))
      .toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            kind: 'TimerSettings',
            timerMode: false,
            projectMinutes: { acme: 10 },
            state: 'Rejected',
          }),
        ]),
      );
    await page.getByRole('button', { name: 'Timer', exact: true }).click();
    await expect(
      page.getByRole('dialog', { name: 'Timer' }).getByLabel('Timer Mode'),
    ).not.toBeChecked();
    await expect(
      page
        .getByRole('dialog', { name: 'Timer' })
        .getByLabel('Minutes for acme'),
    ).toHaveValue('10');
    await expect(page.getByTestId('rejected-operation-count')).toContainText(
      '1',
    );
    await page
      .getByRole('dialog', { name: 'Timer' })
      .getByRole('button', { name: 'Cancel' })
      .click();

    await seedPreparationLimitList(page, [
      {
        pjcode: 'acme',
        repositoryNameWithOwner: 'example/acme',
        maximumPreparingIssuesCount: 5,
      },
    ]);
    await page.reload();
    await page.getByRole('button', { name: 'Open max settings' }).click();
    const maxDialog = page.getByRole('dialog', { name: 'Max settings' });
    await maxDialog
      .getByLabel('Maximum preparing issues count for acme')
      .fill('7');
    await maxDialog.getByRole('button', { name: 'Save', exact: true }).click();
    await expect
      .poll(() => readPendingOperationRows(page))
      .toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            kind: 'ProjectMaximumPreparingIssues',
            maximumPreparingIssuesCount: 7,
            state: 'Rejected',
          }),
        ]),
      );
    await page.getByRole('button', { name: 'Open max settings' }).click();
    await expect(
      page
        .getByRole('dialog', { name: 'Max settings' })
        .getByLabel('Maximum preparing issues count for acme'),
    ).toHaveValue('5');
    await expect(page.getByTestId('rejected-operation-count')).toContainText(
      '2',
    );
    await expect
      .poll(async () =>
        (await readPendingOperationRows(page)).filter(
          (operation) => (operation as { state?: string }).state === 'Queued',
        ),
      )
      .toEqual([]);
  });

  test('AC3b saves timer settings without overwriting the project row', async ({
    page,
  }) => {
    const project = {
      pjcode: 'acme',
      name: 'Persisted Acme name',
      githubProjectUrl: 'https://github.com/example/persisted-acme',
    };
    await openProject(page, { projects: [project] });
    await page.getByRole('button', { name: 'Timer', exact: true }).click();
    await page
      .getByRole('dialog', { name: 'Timer' })
      .getByRole('button', {
        name: 'Save and Close',
      })
      .click();
    await expect
      .poll(() =>
        page.evaluate(async () => {
          const database = await new Promise<IDBDatabase>((resolve, reject) => {
            const request = indexedDB.open('tdpm-console-v2');
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
          });
          const row = await new Promise<unknown>((resolve, reject) => {
            const request = database
              .transaction('projects')
              .objectStore('projects')
              .get('acme');
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
          });
          database.close();
          return row;
        }),
      )
      .toMatchObject(project);
  });

  test('AC4 renders seeded snapshot age and preserves the absent V1 state', async ({
    page,
  }) => {
    const generatedAt = '2026-12-25T01:22:09.000Z';
    await openProject(page, { generatedAt });
    const snapshot = page.getByTestId('console-snapshot-age');
    await expect(snapshot).toContainText('snapshot:');
    await expect(snapshot).toHaveAttribute('title', generatedAt);
    await page.goto('/v2/icon.svg');
    await page.evaluate(() => {
      localStorage.removeItem('console-snapshot-generated-at');
      sessionStorage.removeItem('console-snapshot-generated-at-seen');
    });
    await page.goto('/v2/projects/acme/queued');
    await expect(page.getByTestId('console-snapshot-age')).toHaveCount(0);
    await expect
      .poll(() =>
        page.evaluate(() =>
          localStorage.getItem('console-snapshot-generated-at'),
        ),
      )
      .toBeNull();
  });

  test('AC4 keeps the snapshot age unchanged until reload after background sync', async ({
    page,
  }) => {
    const initialGeneratedAt = '2026-12-25T01:22:09.000Z';
    const updatedGeneratedAt = '2026-12-25T02:22:09.000Z';
    await openProject(page, { generatedAt: initialGeneratedAt });
    const snapshot = page.getByTestId('console-snapshot-age');
    await expect(snapshot).toHaveAttribute('title', initialGeneratedAt);

    await page.evaluate((generatedAt) => {
      localStorage.setItem('console-snapshot-generated-at', generatedAt);
      window.dispatchEvent(
        new CustomEvent('console-snapshot-generated-at', {
          detail: generatedAt,
        }),
      );
    }, updatedGeneratedAt);
    await expect(snapshot).toHaveAttribute('title', initialGeneratedAt);

    await page.reload();
    await expect(snapshot).toHaveAttribute('title', updatedGeneratedAt);
  });

  test('AC5 exposes exactly the seeded project list and no invented project', async ({
    page,
  }) => {
    await openProject(page, {
      projects: [
        {
          pjcode: 'acme',
          name: 'Acme project',
          githubProjectUrl: 'https://github.com/example/acme',
        },
        {
          pjcode: 'gamma',
          name: 'Gamma project',
          githubProjectUrl: 'https://github.com/example/gamma',
        },
      ],
    });
    await expect(
      page.getByRole('button', { name: 'Select project' }),
    ).toContainText('acme');
    await page.getByRole('button', { name: 'Select project' }).click();
    await expect(page.getByRole('menu').getByRole('menuitem')).toHaveText([
      'acme',
      'gamma',
    ]);
    await expect(page.getByRole('menu')).not.toContainText('beta');
    await page.goto('/v2/icon.svg');
    await seedDatabase(page, { projects: [] });
    await page.goto('/v2/projects/acme/queued');
    await page.getByRole('button', { name: 'Select project' }).click();
    await expect(page.getByRole('menu').getByRole('menuitem')).toHaveCount(0);
  });

  test('AC6 opens each seeded snapshot project URL in a new tab', async ({
    page,
  }) => {
    const firstUrl = 'https://github.com/example/first-project';
    const secondUrl = 'https://github.com/example/second-project';
    await openProject(page, {
      projects: [{ pjcode: 'acme', name: 'First', githubProjectUrl: firstUrl }],
    });
    const projectLink = page.getByRole('link', { name: 'Open GitHub project' });
    await expect(projectLink).toHaveAttribute('href', firstUrl);
    await expect(projectLink).toHaveAttribute('target', '_blank');
    await page.goto('/v2/icon.svg');
    await seedDatabase(page, {
      projects: [
        { pjcode: 'acme', name: 'Second', githubProjectUrl: secondUrl },
      ],
    });
    await page.goto('/v2/projects/acme/queued');
    await expect(projectLink).toHaveAttribute('href', secondUrl);
    await page.goto('/v2/icon.svg');
    await seedDatabase(page, { projects: [] });
    await page.goto('/v2/projects/acme/queued');
    await expect(projectLink).toHaveCount(0);
  });

  test('AC7 shows tab membership counts and hides inactive zero-count tabs', async ({
    page,
  }) => {
    const baseItem = {
      kind: 'Issue' as const,
      number: 1,
      title: 'item',
      agent: null,
      nextActionDate: null,
      nextActionHour: null,
      updatedAt: '2026-12-25T00:00:00.000Z',
      isClosed: false,
      assigneeLogins: ['owner'],
      dependedIssueUrls: [],
      statusLabelTargetStatus: null,
      hasStatusLabelMismatch: false,
    };
    await openProject(page, {
      projects: [
        {
          pjcode: 'acme',
          name: 'Acme project',
          githubProjectUrl: 'https://github.com/example/acme',
          assigneeLogin: 'owner',
          workflowBlockerStoryName: 'Never matches',
        },
      ],
      stories: [
        {
          pjcode: 'acme',
          storyOptionId: 'story-1',
          name: 'Story one',
          color: 'BLUE',
          description: 'Story',
          order: 1,
        },
      ],
      items: [
        {
          ...baseItem,
          pjcode: 'acme',
          projectItemId: 'todo',
          status: 'Todo',
          storyOptionId: null,
        },
        {
          ...baseItem,
          pjcode: 'acme',
          projectItemId: 'awaiting',
          status: 'Awaiting Owner',
          storyOptionId: null,
        },
        {
          ...baseItem,
          pjcode: 'acme',
          projectItemId: 'failed',
          status: 'Failed Preparation',
          storyOptionId: null,
        },
        {
          ...baseItem,
          pjcode: 'acme',
          projectItemId: 'queued',
          status: 'Preparation',
          storyOptionId: null,
        },
        {
          ...baseItem,
          pjcode: 'acme',
          projectItemId: 'story',
          status: 'Other',
          storyOptionId: 'story-1',
        },
      ],
    });
    const tabs = page.getByRole('navigation', { name: 'Console tabs' });
    await expect(tabs).toContainText('Todo by human');
    await expect(tabs).toContainText('Awaiting Owner');
    await expect(tabs).toContainText('Failed Preparation');
    await expect(tabs).toContainText('Workflow Blocker');
    await expect(tabs).toContainText('Queued');
    await expect(tabs).toContainText('Stories');
    await expect(
      tabs.locator(
        '[data-tab="TodoByHuman"] [data-testid="console-tab-badge"]',
      ),
    ).toHaveText('1');
    await expect(
      tabs.locator(
        '[data-tab="AwaitingOwner"] [data-testid="console-tab-badge"]',
      ),
    ).toHaveText('1');
    await expect(
      tabs.locator(
        '[data-tab="FailedPreparation"] [data-testid="console-tab-badge"]',
      ),
    ).toHaveText('1');
    await expect(
      tabs.locator('[data-tab="Queued"] [data-testid="console-tab-badge"]'),
    ).toHaveText('1');
    await expect(
      tabs.locator('[data-tab="Stories"] [data-testid="console-tab-badge"]'),
    ).toHaveText('1');
    await expect(tabs.locator('[data-tab="WorkflowBlocker"]')).toHaveCount(0);
    await expect(tabs.locator('[data-tab="Queued"]')).toBeVisible();
  });

  test('AC7b hides inactive zero-count tabs when the open project has no held row', async ({
    page,
  }) => {
    await openProject(page, {
      projects: [
        {
          pjcode: 'other',
          name: 'Other project',
          githubProjectUrl: 'https://github.com/example/other',
          assigneeLogin: 'owner',
        },
      ],
    });
    const tabs = page.getByRole('navigation', { name: 'Console tabs' });
    await expect(tabs.locator('[data-tab="Queued"]')).toBeVisible();
    await expect(tabs.locator('[data-tab="AwaitingOwner"]')).toHaveCount(0);
    await expect(tabs.locator('[data-tab="WorkflowBlocker"]')).toHaveCount(0);
  });

  test('AC8 keeps the version selector right-most, visible, and un-clipped at desktop and mobile widths', async ({
    page,
  }) => {
    for (const viewport of [
      { width: 1280, height: 800 },
      { width: 412, height: 850 },
    ]) {
      await page.setViewportSize(viewport);
      await openProject(page);
      const selector = page.getByRole('combobox', { name: 'Console version' });
      await expect(selector).toBeVisible();
      const metrics = await selector.evaluate((element) => {
        const style = window.getComputedStyle(element);
        const rect = element.getBoundingClientRect();
        const topRow = document.querySelector('header')?.firstElementChild;
        if (!topRow) throw new Error('header top row missing');
        const topRowRect = topRow.getBoundingClientRect();
        const fontSize = Number.parseFloat(style.fontSize);
        const computedLineHeight = Number.parseFloat(style.lineHeight);
        const lineBoxHeight = Number.isNaN(computedLineHeight)
          ? fontSize
          : computedLineHeight;
        return {
          scrollWidth: element.scrollWidth,
          clientWidth: element.clientWidth,
          scrollHeight: element.scrollHeight,
          clientHeight: element.clientHeight,
          boundingBoxHeight: rect.height,
          boundingBoxTop: rect.top,
          boundingBoxBottom: rect.bottom,
          topRowTop: topRowRect.top,
          topRowBottom: topRowRect.bottom,
          insideViewport: rect.right <= window.innerWidth,
          lineBoxHeight,
          fontSize,
        };
      });
      expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.clientWidth);
      expect(metrics.scrollHeight).toBeLessThanOrEqual(metrics.clientHeight);
      expect(metrics.boundingBoxTop).toBeGreaterThanOrEqual(metrics.topRowTop);
      expect(metrics.boundingBoxBottom).toBeLessThanOrEqual(
        metrics.topRowBottom,
      );
      expect(metrics.insideViewport).toBe(true);
      expect(metrics.boundingBoxHeight).toBeGreaterThanOrEqual(
        Math.max(metrics.lineBoxHeight, metrics.fontSize),
      );
      await expect(selector.locator('xpath=..')).toHaveJSProperty(
        'nextElementSibling',
        null,
      );
    }
  });

  test('AC9 matches the V1 top and tab row geometry and leaves no gap before content', async ({
    page,
  }) => {
    for (const viewport of [
      { width: 1280, height: 800 },
      { width: 412, height: 850 },
    ]) {
      await page.setViewportSize(viewport);
      await openProject(page);
      const geometry = await page.evaluate(() => {
        const header = document.querySelector('header');
        const topRow = header?.firstElementChild;
        const tabRow = header?.querySelector('nav');
        const contentRow = document.querySelector('main > :first-child');
        if (!header || !topRow || !tabRow || !contentRow)
          throw new Error('header fixture missing');
        const top = topRow.getBoundingClientRect();
        const tabs = tabRow.getBoundingClientRect();
        const content = contentRow.getBoundingClientRect();
        return {
          topHeight: top.height,
          tabHeight: tabs.height,
          gap: content.top - tabs.bottom,
        };
      });
      expect(geometry.topHeight).toBeGreaterThan(30);
      expect(geometry.tabHeight).toBeGreaterThan(40);
      expect(geometry.gap).toBe(0);
    }
  });

  test('AC10 renders max settings at desktop and mobile widths and queues valid values only', async ({
    page,
  }) => {
    for (const viewport of [
      { width: 1280, height: 800 },
      { width: 412, height: 850 },
    ]) {
      await page.setViewportSize(viewport);
      await openProject(page);
      await seedPreparationLimitList(page, [
        {
          pjcode: 'acme',
          repositoryNameWithOwner: 'example/acme',
          maximumPreparingIssuesCount: 5,
        },
      ]);
      await page.reload();
      await clearPendingOperations(page);
      await expect.poll(() => readPendingOperations(page)).toEqual([]);

      const topRow = page
        .locator('header')
        .first()
        .locator(':scope > :first-child');
      const controls = await topRow
        .locator('button')
        .evaluateAll((buttons) =>
          buttons.map((button) => button.getAttribute('aria-label')),
        );
      expect(controls.indexOf('Timer')).toBeLessThan(
        controls.indexOf('Open max settings'),
      );
      await expect(
        page.getByRole('button', { name: 'Open max settings' }),
      ).toBeVisible();

      await page.getByRole('button', { name: 'Open max settings' }).click();
      const dialog = page.getByRole('dialog', { name: 'Max settings' });
      await expect(dialog).toBeVisible();
      await expect(
        dialog.getByLabel('Maximum preparing issues count for acme'),
      ).toHaveValue('5');

      const requests: string[] = [];
      page.on('request', (request) => {
        if (request.method() !== 'GET') requests.push(request.url());
      });
      await dialog
        .getByLabel('Maximum preparing issues count for acme')
        .fill('7');
      await dialog.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(dialog).toHaveCount(0);
      await expect
        .poll(async () => {
          const rows = await readPendingOperations(page);
          expect(rows).toHaveLength(1);
          return rows[0];
        })
        .toMatchObject({
          kind: 'ProjectMaximumPreparingIssues',
          maximumPreparingIssuesCount: 7,
        });
      expect(requests.filter((url) => /apply/i.test(url))).toEqual([]);
    }

    await openProject(page);
    await seedPreparationLimitList(page, [
      {
        pjcode: 'acme',
        repositoryNameWithOwner: 'example/acme',
        maximumPreparingIssuesCount: 5,
      },
    ]);
    await page.reload();
    await clearPendingOperations(page);
    await expect.poll(() => readPendingOperations(page)).toEqual([]);
    await page.getByRole('button', { name: 'Open max settings' }).click();
    const dialog = page.getByRole('dialog', { name: 'Max settings' });
    const input = dialog.getByLabel('Maximum preparing issues count for acme');
    for (const invalidValue of ['-1', '1.5']) {
      await input.fill(invalidValue);
      await dialog.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(dialog).toBeVisible();
      await expect(dialog.getByRole('alert')).toBeVisible();
      await expect.poll(() => readPendingOperations(page)).toEqual([]);
    }
  });

  test('AC11 renders and queues create-task controls only for eligible selected projects', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await openProject(page, {
      stories: [
        {
          pjcode: 'acme',
          storyOptionId: 'story-1',
          name: 'Story one',
          color: 'BLUE',
          description: 'Story',
          order: 1,
        },
      ],
    });
    await seedPreparationLimitList(page, [
      {
        pjcode: 'acme',
        repositoryNameWithOwner: 'example/acme',
        maximumPreparingIssuesCount: null,
      },
    ]);
    await page.reload();
    await clearPendingOperations(page);

    const topRow = page
      .locator('header')
      .first()
      .locator(':scope > :first-child');
    const controls = await topRow
      .locator('button')
      .evaluateAll((buttons) =>
        buttons.map((button) => button.getAttribute('aria-label')),
      );
    expect(controls.indexOf('Create new task')).toBe(
      controls.indexOf('Open max settings') + 1,
    );
    await expect(
      page.getByRole('button', { name: 'Create new task' }),
    ).toBeEnabled();
    await page.getByRole('button', { name: 'Create new task' }).click();
    const dialog = page.getByRole('dialog', { name: 'Create new task' });
    await expect(dialog.getByRole('textbox', { name: /title/i })).toBeVisible();
    await expect(dialog.getByRole('textbox', { name: /body/i })).toBeVisible();
    await expect(dialog.getByRole('combobox', { name: /story/i })).toHaveText(
      'Story one',
    );
    await dialog.getByRole('textbox', { name: /title/i }).fill('New task');
    await dialog.getByRole('textbox', { name: /body/i }).fill('Details');
    await dialog.getByRole('combobox', { name: /story/i }).selectOption({
      label: 'Story one',
    });
    await dialog.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect
      .poll(async () => {
        const rows = await readPendingOperations(page);
        expect(rows).toHaveLength(1);
        return rows[0];
      })
      .toMatchObject({
        kind: 'CreateIssue',
        nameWithOwner: 'example/acme',
        title: 'New task',
        body: 'Details',
        storyName: 'Story one',
      });

    await openProject(page);
    await seedPreparationLimitList(page, [
      { pjcode: 'acme', maximumPreparingIssuesCount: null },
    ]);
    await page.reload();
    await clearPendingOperations(page);
    await expect(
      page.getByRole('button', { name: 'Create new task' }),
    ).toBeDisabled();

    await openProject(page, { stories: [] });
    await seedPreparationLimitList(page, [
      {
        pjcode: 'acme',
        repositoryNameWithOwner: 'example/acme',
        maximumPreparingIssuesCount: null,
      },
    ]);
    await page.reload();
    await clearPendingOperations(page);
    await expect(
      page.getByRole('button', { name: 'Create new task' }),
    ).toBeDisabled();

    await page.goto('/v2/');
    await expect(
      page.getByRole('button', { name: 'Create new task' }),
    ).toHaveCount(0);

    await openProject(page, {
      stories: [
        {
          pjcode: 'acme',
          storyOptionId: 'story-1',
          name: 'Story one',
          color: 'BLUE',
          description: 'Story',
          order: 1,
        },
      ],
    });
    await seedPreparationLimitList(page, [
      {
        pjcode: 'acme',
        repositoryNameWithOwner: 'example/acme',
        maximumPreparingIssuesCount: null,
      },
    ]);
    await page.reload();
    await clearPendingOperations(page);
    await page.getByRole('button', { name: 'Create new task' }).click();
    const emptyTitleDialog = page.getByRole('dialog', {
      name: 'Create new task',
    });
    await emptyTitleDialog
      .getByRole('button', { name: 'Save', exact: true })
      .click();
    await expect(emptyTitleDialog).toBeVisible();
    await expect(emptyTitleDialog.getByRole('alert')).toBeVisible();
    await expect.poll(() => readPendingOperations(page)).toEqual([]);
  });
});
